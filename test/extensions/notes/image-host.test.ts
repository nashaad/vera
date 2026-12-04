import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { ImageResults } from "../../../extensions/notes/image-results.ts";
import { Database } from "bun:sqlite";

test("file-backed image upload deduplicates and rolls back", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-host-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const first = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
    const second = await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
    const run = async (bytes: Buffer, doc?: string, baseRev?: number) => {
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: 1, images: [{ path: "a.png", name: "a.png", size: bytes.length }], ...(doc ? { doc, baseRev } : {}) };
        const { uploadId } = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId, path: "a.png", data: bytes.toString("base64") });
        return await host.upload({ uploadId, text: "x" }, "person") as { note: { id: string }; result?: { rev: number } };
    };
    try {
        const created = await run(first);
        const id = created.note.id;
        const item = host.lookup({ doc: id, path: "a.png" }) as { id: string };
        expect(item.id).toMatch(/^img_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
        expect(readFileSync(join(root, "images", item.id))).toEqual(first);
        expect((await run(first, id, 1)).result?.rev).toBe(1);
        expect((await run(second, id, 1)).result?.rev).toBe(1);
        expect((await run(first, id, 1)).result?.rev).toBe(1);
        expect((host.lookup({ doc: id, path: "a.png" }) as { id: string }).id).toBe(item.id);
        const before = readdirSync(join(root, "images")).sort();
        const third = await sharp({ create: { width: 1, height: 1, channels: 3, background: "green" } }).png().toBuffer();
        await expect(run(third, id, 999)).rejects.toThrow();
        expect(readdirSync(join(root, "images")).sort()).toEqual(before);
        expect(store.read(id)?.headRev).toBe(1);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: 1, images: [{ path: "a.png", name: "a.png", size: third.length }] };
        const { uploadId } = host.start({ manifest }) as { uploadId: string };
        await expect(host.image({ uploadId, path: "a.png", data: "bad!" })).rejects.toThrow();
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
        await expect(host.upload({ manifest, text: "x", staged: [{ path: "a.png", file: "../0" }] }, "person")).rejects.toThrow();
        const tampered = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId: tampered.uploadId, path: "a.png", data: third.toString("base64") });
        const stagingRoot = join(root, "image-staging");
        const dir = join(stagingRoot, readdirSync(stagingRoot)[0]!);
        writeFileSync(join(dir, readdirSync(dir)[0]!), Buffer.alloc(third.length));
        await expect(host.upload({ uploadId: tampered.uploadId, text: "x" }, "person")).rejects.toThrow("changed");
        expect(readdirSync(stagingRoot)).toEqual([]);
        expect(readdirSync(join(root, "images")).sort()).toEqual(before);
        store.delete(id, 0);
        expect(host.purge()).toBe(1);
        expect(readdirSync(join(root, "images"))).toEqual([]);
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("image item quota rolls back the upload and removes its files", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-host-quota-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const database = new Database(join(root, "notes.db"), { readonly: true });
    try {
        const items = Array.from({ length: 500 }, (_, index) => ({
            id: `img_seed_${index}`, hash: index.toString(16).padStart(64, "0"), mime: "image/png", size: 1,
        }));
        const note = store.createWithImages({ title: "Crow", text: "![old](old.png)", author: "user" },
            [{ path: "old.png", item: items[0]!.id }], "crow.md", items);
        const state = () => ({
            note: store.read(note.id),
            revisions: database.query("SELECT * FROM revisions ORDER BY rev").all(),
            items: database.query("SELECT * FROM image_items ORDER BY id").all(),
            links: database.query("SELECT * FROM links ORDER BY path").all(),
        });
        const before = state();
        expect(before.items).toHaveLength(500);
        const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
        const text = "![new](new.png)";
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: Buffer.byteLength(text), doc: note.id, baseRev: note.headRev,
            images: [{ path: "new.png", name: "new.png", size: bytes.length }] };
        const { uploadId } = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId, path: "new.png", data: bytes.toString("base64") });
        await expect(host.upload({ uploadId, text }, "person")).rejects.toThrow("note exceeds the 500 image item limit");
        expect(state()).toEqual(before);
        expect(readdirSync(join(root, "images"))).toEqual([]);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
    } finally { database.close(); host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("simultaneous uploads to one note deduplicate the same bytes", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-concurrent-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
        const note = store.create({ title: "Crow", text: "x", author: "user" });
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: 1, doc: note.id, baseRev: 1, images: [{ path: "a.png", name: "a.png", size: bytes.length }] };
        const a = host.start({ manifest }) as { uploadId: string };
        const b = host.start({ manifest }) as { uploadId: string };
        await Promise.all([a, b].map(({ uploadId }) => host.image({ uploadId, path: "a.png", data: bytes.toString("base64") })));
        await Promise.all([a, b].map(({ uploadId }) => host.upload({ uploadId, text: "x" }, "person")));
        expect(readdirSync(join(root, "images"))).toHaveLength(1);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
    } finally { host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("result packing failure rolls back note and image", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-pack-failure-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const results = new ImageResults(root);
    results.pack = () => { throw new Error("result packing failed"); };
    const host = new ImageHost(store, root, results);
    try {
        const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
        const note = store.create({ title: "Crow", text: "x", author: "user" });
        const current = "z".repeat(1_000_000);
        store.save({ id: note.id, baseRev: 1, text: current, author: "user" });
        const text = "x";
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: text.length, doc: note.id, baseRev: 2, images: [{ path: "a.png", name: "a.png", size: bytes.length }] };
        const { uploadId } = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId, path: "a.png", data: bytes.toString("base64") });
        await expect(host.upload({ uploadId, text }, "person")).rejects.toThrow("result packing failed");
        expect(store.read(note.id)?.text).toBe(current);
        expect(store.read(note.id)?.headRev).toBe(2);
        expect(readdirSync(join(root, "images"))).toEqual([]);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("open conflicts refuse staged uploads and store writes until resolved", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-conflict-upload-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const database = new Database(join(root, "notes.db"), { readonly: true });
    try {
        const red = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
        const blue = await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
        const base = "Start\nLaunch Friday\nEnd\n![old](old.png)\n";
        const initial = { name: "crow.md", sourcePath: "crow.md", textSize: Buffer.byteLength(base), images: [{ path: "old.png", name: "old.png", size: red.length }] };
        const first = host.start({ manifest: initial }) as { uploadId: string };
        await host.image({ uploadId: first.uploadId, path: "old.png", data: red.toString("base64") });
        const { note } = await host.upload({ uploadId: first.uploadId, text: base }, "person") as { note: { id: string } };
        const head = base.replace("Friday", "Monday");
        store.save({ id: note.id, baseRev: 1, text: head, author: "head" });
        const text = "![new](new.png)";
        const manifest = { name: "new.md", sourcePath: "new.md", textSize: Buffer.byteLength(text), doc: note.id, baseRev: 2, images: [{ path: "new.png", name: "new.png", size: blue.length }] };
        const staged = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId: staged.uploadId, path: "new.png", data: blue.toString("base64") });
        const late = store.save({ id: note.id, baseRev: 1, text: base.replace("Friday", "Tuesday"), author: "late" });
        expect(late.rev).toBe(2);
        expect(late.conflicts).toHaveLength(1);
        const state = () => ({
            note: store.read(note.id), source: store.sourcePath(note.id),
            revisions: database.query("SELECT * FROM revisions ORDER BY rev").all(),
            items: database.query("SELECT * FROM image_items ORDER BY id").all(),
            links: database.query("SELECT * FROM links ORDER BY path").all(),
            files: readdirSync(join(root, "images")).sort().map((name) => [name, readFileSync(join(root, "images", name)).toString("base64")]),
        });
        const before = state();
        const message = "Resolve open conflicts before uploading into this note.";
        expect(() => host.start({ manifest })).toThrow(message);
        expect(() => store.saveWithImages({ id: note.id, baseRev: 2, text, author: "person" }, [{ path: "new.png", item: "img_new" }], "new.md", [{ id: "img_new", hash: "new", mime: "image/png", size: blue.length }])).toThrow(message);
        expect(state()).toEqual(before);
        await expect(host.upload({ uploadId: staged.uploadId, text }, "person")).rejects.toThrow(message);
        expect(state()).toEqual(before);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
        expect(store.save({ id: note.id, baseRev: 2, text: head, author: "person" }).rev).toBe(2);
        store.resolve({ conflict: late.conflicts[0]!.id, choice: "theirs", author: "person" });
        const retry = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId: retry.uploadId, path: "new.png", data: blue.toString("base64") });
        await host.upload({ uploadId: retry.uploadId, text }, "person");
        expect(store.read(note.id)).toMatchObject({ text, headRev: 3 });
        expect(store.sourcePath(note.id)).toBe("new.md");
        const image = host.lookup({ doc: note.id, path: "new.png" }) as { id: string };
        expect(readFileSync(join(root, "images", image.id))).toEqual(blue);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
    } finally { database.close(); host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("export chunks preserve utf8 boundaries and revisions", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-export-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const host = new ImageHost(store, root);
        const text = "a".repeat(65535) + "😀end";
        const note = store.create({ title: "Crow", text, author: "user" });
        const meta = host.meta({ doc: note.id }) as { token: string; textSize: number; name: string; title: string; rev: number };
        expect(meta).toEqual({ name: "Crow.md", title: "Crow", rev: 1, textSize: Buffer.byteLength(text), token: expect.stringMatching(/^[0-9a-f]{64}$/) });
        const originalRead = store.read.bind(store);
        store.read = () => { throw new Error("unexpected note reread"); };
        const a = host.chunk({ doc: note.id, rev: 1, token: meta.token, offset: 0 }) as { data: string; next: number };
        expect(a.next).toBe(65535);
        const b = host.chunk({ doc: note.id, rev: 1, token: meta.token, offset: a.next }) as { data: string; next: null };
        expect(Buffer.concat([Buffer.from(a.data, "base64"), Buffer.from(b.data, "base64")]).toString()).toBe(text);
        expect(b.next).toBeNull();
        expect(() => host.chunk({ doc: note.id, rev: 1, token: meta.token, offset: 65536 })).toThrow();
        store.read = originalRead;
        store.save({ id: note.id, baseRev: 1, text: "new", author: "user" });
        expect(() => host.chunk({ doc: note.id, rev: 1, token: meta.token, offset: 0 })).toThrow();
        expect(() => host.links({ doc: note.id, rev: 1, token: meta.token })).toThrow();
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("export snapshots are bound, bounded and released", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-snapshot-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        const note = store.create({ title: "Crow", text: "treasure", author: "user" });
        const other = store.create({ title: "Map", text: "other", author: "user" });
        const metas = Array.from({ length: 16 }, () => host.meta({ doc: note.id }) as { token: string });
        expect(() => host.meta({ doc: note.id })).toThrow("too many note exports");
        expect(() => host.chunk({ doc: other.id, rev: 1, token: metas[0]!.token, offset: 0 })).toThrow("invalid note export");
        expect(() => host.chunk({ doc: note.id, rev: 2, token: metas[0]!.token, offset: 0 })).toThrow();
        host.closeExport({ token: metas[0]!.token });
        expect(() => host.chunk({ doc: note.id, rev: 1, token: metas[0]!.token, offset: 0 })).toThrow("invalid note export");
        const next = host.meta({ doc: note.id }) as { token: string };
        host.dispose();
        expect(() => host.chunk({ doc: note.id, rev: 1, token: next.token, offset: 0 })).toThrow("invalid note export");
    } finally { host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("export fallback filename truncates long titles on UTF-8 boundaries", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-long-name-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        const note = store.create({ title: "😀".repeat(400), text: "map", author: "user" });
        const meta = host.meta({ doc: note.id }) as { name: string; token: string };
        expect(Buffer.byteLength(meta.name)).toBeLessThanOrEqual(1024);
        expect(meta.name).toBe("😀".repeat(255) + ".md");
        expect(meta.name.isWellFormed()).toBe(true);
        expect(host.chunk({ doc: note.id, rev: 1, token: meta.token, offset: 0 })).toEqual({ data: Buffer.from("map").toString("base64"), next: null });
    } finally { host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("stale uploads are refused before staging and after staging without changes", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-stale-upload-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const database = new Database(join(root, "notes.db"), { readonly: true });
    try {
        const red = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
        const blue = await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
        const initial = { name: "crow.md", sourcePath: "crow.md", textSize: 1, images: [{ path: "a.png", name: "a.png", size: red.length }] };
        const first = host.start({ manifest: initial }) as { uploadId: string };
        await host.image({ uploadId: first.uploadId, path: "a.png", data: red.toString("base64") });
        const { note } = await host.upload({ uploadId: first.uploadId, text: "x" }, "person") as { note: { id: string } };
        const manifest = { ...initial, doc: note.id, baseRev: 1, images: [{ path: "a.png", name: "a.png", size: blue.length }] };
        const staged = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId: staged.uploadId, path: "a.png", data: blue.toString("base64") });
        store.save({ id: note.id, baseRev: 1, text: "new", author: "user" });
        const state = () => ({
            note: store.read(note.id),
            revisions: database.query("SELECT * FROM revisions ORDER BY rev").all(),
            items: database.query("SELECT * FROM image_items ORDER BY id").all(),
            links: database.query("SELECT * FROM links ORDER BY path").all(),
            files: readdirSync(join(root, "images")).sort().map((name) => [name, readFileSync(join(root, "images", name)).toString("base64")]),
        });
        const before = state();
        expect(() => host.start({ manifest })).toThrow("This note changed. Upload again.");
        expect(readdirSync(join(root, "image-staging"))).toHaveLength(1);
        expect(state()).toEqual(before);
        await expect(host.upload({ uploadId: staged.uploadId, text: "x" }, "person")).rejects.toThrow("This note changed. Upload again.");
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
        expect(state()).toEqual(before);
    } finally { database.close(); host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
