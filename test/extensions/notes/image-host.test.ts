import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("file-backed image upload deduplicates, revises and rolls back", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-host-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    const first = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
    const second = await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
    const run = async (bytes: Buffer, doc?: string, baseRev?: number) => {
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: 1, images: [{ path: "a.png", name: "a.png", size: bytes.length }], ...(doc ? { doc, baseRev } : {}) };
        const { uploadId } = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId, path: "a.png", data: bytes.toString("base64") });
        return await host.upload({ uploadId, text: "x" }) as { note: { id: string }; result?: { rev: number } };
    };
    try {
        const created = await run(first);
        const id = created.note.id;
        const item = host.lookup({ doc: id, path: "a.png" }) as { id: string };
        expect(item.id).toMatch(/^img_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
        expect(readFileSync(join(root, "images", item.id))).toEqual(first);
        expect((await run(first, id, 1)).result?.rev).toBe(1);
        expect((await run(second, id, 1)).result?.rev).toBe(2);
        expect((await run(first, id, 2)).result?.rev).toBe(3);
        expect((host.lookup({ doc: id, path: "a.png" }) as { id: string }).id).toBe(item.id);
        const before = readdirSync(join(root, "images")).sort();
        const third = await sharp({ create: { width: 1, height: 1, channels: 3, background: "green" } }).png().toBuffer();
        await expect(run(third, id, 999)).rejects.toThrow();
        expect(readdirSync(join(root, "images")).sort()).toEqual(before);
        expect(store.read(id)?.headRev).toBe(3);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: 1, images: [{ path: "a.png", name: "a.png", size: third.length }] };
        const { uploadId } = host.start({ manifest }) as { uploadId: string };
        await expect(host.image({ uploadId, path: "a.png", data: "bad!" })).rejects.toThrow();
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
        await expect(host.upload({ manifest, text: "x", staged: [{ path: "a.png", file: "../0" }] })).rejects.toThrow();
        const tampered = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId: tampered.uploadId, path: "a.png", data: third.toString("base64") });
        const stagingRoot = join(root, "image-staging");
        const dir = join(stagingRoot, readdirSync(stagingRoot)[0]!);
        writeFileSync(join(dir, readdirSync(dir)[0]!), Buffer.alloc(third.length));
        await expect(host.upload({ uploadId: tampered.uploadId, text: "x" })).rejects.toThrow("changed");
        expect(readdirSync(stagingRoot)).toEqual([]);
        expect(readdirSync(join(root, "images")).sort()).toEqual(before);
        store.delete(id, 0);
        expect(host.purge()).toBe(1);
        expect(readdirSync(join(root, "images"))).toEqual([]);
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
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
        await Promise.all([a, b].map(({ uploadId }) => host.upload({ uploadId, text: "x" })));
        expect(readdirSync(join(root, "images"))).toHaveLength(1);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
    } finally { host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("result packing filesystem failure rolls back note and image", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-pack-failure-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
        const note = store.create({ title: "Crow", text: "x", author: "user" });
        const current = "z".repeat(1_000_000);
        store.save({ id: note.id, baseRev: 1, text: current, author: "user" });
        const text = "x";
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: text.length, doc: note.id, baseRev: 1, images: [{ path: "a.png", name: "a.png", size: bytes.length }] };
        const { uploadId } = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId, path: "a.png", data: bytes.toString("base64") });
        writeFileSync(join(root, "image-results"), "block directory");
        await expect(host.upload({ uploadId, text })).rejects.toThrow();
        expect(store.read(note.id)?.text).toBe(current);
        expect(store.read(note.id)?.headRev).toBe(2);
        expect(readdirSync(join(root, "images"))).toEqual([]);
        expect(readdirSync(join(root, "image-staging"))).toEqual([]);
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("export chunks preserve utf8 boundaries and revisions", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-export-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const host = new ImageHost(store, root);
        const text = "a".repeat(65535) + "😀end";
        const note = store.create({ title: "Crow", text, author: "user" });
        expect(host.meta({ doc: note.id })).toEqual({ name: "Crow.md", title: "Crow", rev: 1, textSize: Buffer.byteLength(text) });
        const a = host.chunk({ doc: note.id, rev: 1, offset: 0 }) as { data: string; next: number };
        expect(a.next).toBe(65535);
        const b = host.chunk({ doc: note.id, rev: 1, offset: a.next }) as { data: string; next: null };
        expect(Buffer.concat([Buffer.from(a.data, "base64"), Buffer.from(b.data, "base64")]).toString()).toBe(text);
        expect(b.next).toBeNull();
        expect(() => host.chunk({ doc: note.id, rev: 1, offset: 65536 })).toThrow();
        store.save({ id: note.id, baseRev: 1, text: "new", author: "user" });
        expect(() => host.chunk({ doc: note.id, rev: 1, offset: 0 })).toThrow();
        expect(() => host.links({ doc: note.id, rev: 1 })).toThrow();
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
