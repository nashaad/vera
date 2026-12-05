import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_NOTE_IMAGE_BYTES } from "../../../extensions/notes/limits.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { LEGACY_PNG, seedLegacyImages } from "./legacy-images.ts";

function conflict(db: Database, doc: string, rev: number, at: number, kept: string, mine: string): number {
    return Number(db.query(`INSERT INTO conflicts (doc, rev, at, kept, base, mine, author, state, created_at)
        VALUES (?, ?, ?, ?, '', ?, 'person', 'open', 1)`).run(doc, rev, at, kept, mine).lastInsertRowid);
}

test("resolving conflicts unlinks and relinks image paths", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-conflict-image-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const db = new Database(path);
    try {
        const image = { id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV" };
        const reference = "![map](map.png)";
        const note = store.create({ title: "Crow", text: reference, author: "person", now: 1 });
        seedLegacyImages(root, note.id, [{ id: image.id, bytes: LEGACY_PNG, mime: "image/png", paths: ["map.png"] }]);
        expect(store.headState(note.id).image_version).toBe(1);
        const remove = conflict(db, note.id, 1, 0, reference, "empty");
        expect(store.resolve({ conflict: remove, choice: "mine", author: "person", now: 10 })).toEqual({ rev: 2 });
        expect(store.linkedImage(note.id, "map.png")).toBeUndefined();
        expect(store.headState(note.id).image_version).toBe(2);
        expect(db.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, "map.png")).toEqual({ unlinked_at: 10 });
        expect(db.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(image.id)).toEqual({ unlinked_at: 10 });
        const restore = conflict(db, note.id, 2, 0, "empty", reference);
        expect(store.resolve({ conflict: restore, choice: "mine", author: "person", now: 20 })).toEqual({ rev: 3 });
        expect(store.linkedImage(note.id, "map.png")?.id).toBe(image.id);
        expect(store.headState(note.id).image_version).toBe(3);
        expect(db.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, "map.png")).toEqual({ unlinked_at: null });
        expect(db.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(image.id)).toEqual({ unlinked_at: null });
    } finally { db.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("conflict image output quota failure rolls back revision, links and state", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-conflict-quota-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const db = new Database(path);
    try {
        const image = { id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV" };
        const bytes = Buffer.alloc(MAX_NOTE_IMAGE_BYTES / 12);
        LEGACY_PNG.copy(bytes);
        const paths = Array.from({ length: 12 }, (_, i) => `b${i}.png`);
        const text = `${paths.map(path => `![b](${path})`).join(" ")}\nkept`;
        const note = store.create({ title: "Crow", text, author: "person", now: 1 });
        seedLegacyImages(root, note.id, [{ id: image.id, bytes, mime: "image/png", paths: ["a.png", ...paths] }]);
        db.query("UPDATE links SET unlinked_at = 10 WHERE doc = ? AND path = 'a.png'").run(note.id);
        db.query("UPDATE documents SET image_version = 2 WHERE id = ?").run(note.id);
        const id = conflict(db, note.id, 1, 1, "kept", "![a](a.png)");
        expect(() => store.resolve({ conflict: id, choice: "mine", author: "person", now: 20 })).toThrow("note images exceed the 120 MiB limit");
        expect(store.read(note.id)).toMatchObject({ text, headRev: 1 });
        expect(store.headState(note.id).image_version).toBe(2);
        expect(store.linkedImage(note.id, "b0.png")?.id).toBe(image.id);
        expect(db.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, "a.png")).toEqual({ unlinked_at: 10 });
        expect(store.conflicts(note.id, { state: "open" }).conflicts).toMatchObject([{ id, state: "open" }]);
    } finally { db.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
