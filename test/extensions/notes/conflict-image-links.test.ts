import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_NOTE_IMAGE_BYTES } from "../../../extensions/notes/limits.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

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
        const image = { id: "img_first", hash: "a".repeat(64), mime: "image/png", size: 1 };
        const reference = "![map](map.png)";
        const note = store.createWithImages({ title: "Crow", text: reference, author: "person", now: 1 }, [{ path: "map.png", item: image.id }], undefined, [image]);
        expect(store.imageVersion(note.id)).toBe(1);
        const remove = conflict(db, note.id, 1, 0, reference, "empty");
        expect(store.resolve({ conflict: remove, choice: "mine", author: "person", now: 10 })).toEqual({ rev: 2 });
        expect(store.imageLinks(note.id)).toEqual([]);
        expect(store.imageVersion(note.id)).toBe(2);
        expect(db.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, "map.png")).toEqual({ unlinked_at: 10 });
        expect(db.query("SELECT unlinked_at FROM image_items WHERE id = ?").get(image.id)).toEqual({ unlinked_at: 10 });
        const restore = conflict(db, note.id, 2, 0, "empty", reference);
        expect(store.resolve({ conflict: restore, choice: "mine", author: "person", now: 20 })).toEqual({ rev: 3 });
        expect(store.imageLinks(note.id)).toEqual([{ path: "map.png", item: image.id }]);
        expect(store.imageVersion(note.id)).toBe(3);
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
        const image = { id: "img_first", hash: "a".repeat(64), mime: "image/png", size: MAX_NOTE_IMAGE_BYTES / 2 + 1 };
        const text = "![b](b.png)\nkept";
        const note = store.createWithImages({ title: "Crow", text, author: "person", now: 1 }, [{ path: "a.png", item: image.id }], undefined, [image]);
        store.saveWithImages({ id: note.id, baseRev: 1, text, author: "person", now: 10 }, [{ path: "b.png", item: image.id }]);
        const id = conflict(db, note.id, 1, 1, "kept", "![a](a.png)");
        expect(() => store.resolve({ conflict: id, choice: "mine", author: "person", now: 20 })).toThrow("note images exceed the 120 MiB limit");
        expect(store.read(note.id)).toMatchObject({ text, headRev: 1 });
        expect(store.imageVersion(note.id)).toBe(2);
        expect(store.imageLinks(note.id)).toEqual([{ path: "b.png", item: image.id }]);
        expect(db.query("SELECT unlinked_at FROM links WHERE doc = ? AND path = ?").get(note.id, "a.png")).toEqual({ unlinked_at: 10 });
        expect(store.conflicts(note.id, { state: "open" }).conflicts).toMatchObject([{ id, state: "open" }]);
    } finally { db.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
