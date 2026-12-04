import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { ImageHost } from "../../../extensions/notes/image-host.ts";
import { IMAGE_RETENTION_MS } from "../../../extensions/notes/limits.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("image version changes only for active mapping changes", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-image-version-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const db = new Database(path);
    try {
        const a = { id: "img_a", hash: "a", mime: "image/png", size: 1 };
        const b = { id: "img_b", hash: "b", mime: "image/png", size: 1 };
        const text = "![map](map.png)";
        const note = store.createWithImages({ title: "Crow", text, author: "user", now: 1 }, [{ path: "map.png", item: a.id }], undefined, [a]);
        expect(store.imageVersion(note.id)).toBe(1);
        expect(store.headState(note.id)).toEqual({ rev: 1, title: "Crow", image_version: 1, conflict_version: "0" });
        store.saveWithImages({ id: note.id, baseRev: 1, text, author: "user", now: 2 }, [{ path: "map.png", item: a.id }]);
        expect(store.imageVersion(note.id)).toBe(1);
        store.saveWithImages({ id: note.id, baseRev: 1, text, author: "user", now: 3 }, [{ path: "map.png", item: b.id }], undefined, [b]);
        expect(store.imageVersion(note.id)).toBe(2);
        store.save({ id: note.id, baseRev: 1, text: "empty", author: "user", now: 4 });
        expect(store.imageVersion(note.id)).toBe(3);
        store.save({ id: note.id, baseRev: 2, text: "empty", author: "user", now: 5 });
        expect(store.imageVersion(note.id)).toBe(3);
        store.restore({ id: note.id, rev: 1, author: "user", now: 6 });
        expect(store.imageVersion(note.id)).toBe(4);
        store.restore({ id: note.id, rev: 1, author: "user", now: 7 });
        expect(store.imageVersion(note.id)).toBe(4);
        store.purgeDeletedImages(3 + IMAGE_RETENTION_MS);
        expect(store.imageVersion(note.id)).toBe(4);
        db.exec("CREATE TRIGGER fail_version BEFORE UPDATE OF image_version ON documents BEGIN SELECT RAISE(ABORT, 'blocked'); END");
        expect(() => store.save({ id: note.id, baseRev: 4, text: "empty", author: "user", now: 8 })).toThrow("blocked");
        expect(store.imageVersion(note.id)).toBe(4);
        expect(store.read(note.id)).toMatchObject({ headRev: 4, text });
        expect(store.imageLinks(note.id)).toEqual([{ path: "map.png", item: b.id }]);
    } finally { db.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("stale image upload leaves text, mappings, items and files unchanged", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-image-stale-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const host = new ImageHost(store, root);
    const db = new Database(path);
    try {
        const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
        const note = store.create({ title: "Crow", text: "base", author: "user" });
        const manifest = { name: "crow.md", sourcePath: "crow.md", textSize: 4, doc: note.id, baseRev: 1, images: [{ path: "a.png", name: "a.png", size: bytes.length }] };
        const { uploadId } = host.start({ manifest }) as { uploadId: string };
        await host.image({ uploadId, path: "a.png", data: bytes.toString("base64") });
        store.save({ id: note.id, baseRev: 1, text: "head", author: "user" });
        const beforeItems = db.query("SELECT * FROM image_items").all();
        const beforeLinks = db.query("SELECT * FROM links").all();
        const staged = { id: "img_staged", hash: "new", mime: "image/png", size: bytes.length };
        expect(() => store.saveWithImages({ id: note.id, baseRev: 1, text: "base", author: "user" }, [{ path: "a.png", item: staged.id }], "other.md", [staged])).toThrow("This note changed. Upload again.");
        expect(store.sourcePath(note.id)).toBeNull();
        await expect(host.upload({ uploadId, text: "base" }, "person")).rejects.toThrow("This note changed. Upload again.");
        expect(store.read(note.id)).toMatchObject({ text: "head", headRev: 2 });
        expect(store.imageVersion(note.id)).toBe(0);
        expect(db.query("SELECT * FROM image_items").all()).toEqual(beforeItems);
        expect(db.query("SELECT * FROM links").all()).toEqual(beforeLinks);
        try { expect(readdirSync(join(root, "images"))).toEqual([]); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    } finally { db.close(); host.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
