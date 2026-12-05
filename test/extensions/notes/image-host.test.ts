import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { LEGACY_PNG, seedLegacyImages } from "./legacy-images.ts";

test("file-backed legacy image lookup and purge", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-host-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        const id = "img_01ARZ3NDEKTSV4RRFFQ69G5FAV";
        const note = store.create({ title: "Crow", text: "![a](a.png)", author: "person" });
        seedLegacyImages(root, note.id, [{ id, bytes: LEGACY_PNG, mime: "image/png", paths: ["a.png"] }]);
        expect(host.lookup({ doc: note.id, path: "a.png" })).toEqual({ id, mime: "image/png", size: LEGACY_PNG.length });
        expect(readFileSync(join(root, "images", id))).toEqual(LEGACY_PNG);
        store.delete(note.id, 0);
        expect(host.purgeBatch().count).toBe(1);
        expect(readdirSync(join(root, "images"))).toEqual([]);
    } finally { host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("export chunks preserve utf8 boundaries and revisions", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-export-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const host = new ImageHost(store, root);
        const text = "a".repeat(65535) + "😀end";
        const note = store.create({ title: "Crow", text, author: "user" });
        const meta = host.meta({ doc: note.id }) as { token: string; textSize: number; title: string; rev: number };
        expect(meta).toEqual({ title: "Crow", rev: 1, textSize: Buffer.byteLength(text), token: expect.stringMatching(/^[0-9a-f]{64}$/) });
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

test("text snapshots preserve long Unicode titles", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-long-name-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const host = new ImageHost(store, root);
    try {
        const title = "😀".repeat(400);
        const note = store.create({ title, text: "map", author: "user" });
        const meta = host.meta({ doc: note.id }) as { title: string; token: string };
        expect(meta.title).toBe(title);
        expect(host.chunk({ doc: note.id, rev: 1, token: meta.token, offset: 0 })).toEqual({ data: Buffer.from("map").toString("base64"), next: null });
    } finally { host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
