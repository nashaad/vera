import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { migrateNotes } from "../../../extensions/notes/schema.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

describe("notes image links migration", () => {
    test("migrates a file-backed version 1 store and retains notes", () => {
        const dir = mkdtempSync(join(tmpdir(), "notes-links-"));
        try {
            const path = join(dir, "notes.db");
            const store = NotesStore.open(path);
            const note = store.create({ title: "Crow", text: "Ahoy", author: "person" });
            const other = store.create({ title: "Ship", text: "Sail", author: "person" });
            store.close();
            const old = new Database(path);
            old.exec("DROP TABLE links; DROP TABLE image_items; ALTER TABLE documents DROP COLUMN source_path; PRAGMA user_version = 1");
            old.close();
            const migrated = new Database(path);
            migrated.exec("PRAGMA foreign_keys = ON");
            migrateNotes(migrated);
            expect(migrated.query("PRAGMA user_version").get()).toEqual({ user_version: 2 });
            expect(() => migrated.query("INSERT INTO links (doc, path, item) VALUES (?, ?, ?)").run(note.id, "./map.png", "img_test")).toThrow();
            migrated.query("INSERT INTO image_items (id, doc, hash, mime, size) VALUES (?, ?, ?, ?, ?)").run("img_test", note.id, "a".repeat(64), "image/png", 42);
            migrated.query("INSERT INTO links (doc, path, item) VALUES (?, ?, ?)").run(note.id, "./map.png", "img_test");
            expect(migrated.query("SELECT doc, path, item FROM links").get()).toEqual({ doc: note.id, path: "./map.png", item: "img_test" });
            expect(migrated.query("SELECT text FROM documents WHERE id = ?").get(note.id)).toEqual({ text: "Ahoy" });
            expect(() => migrated.query("INSERT INTO links (doc, path, item) VALUES (?, ?, ?)").run("missing", "x", "img_test")).toThrow();
            expect(() => migrated.query("INSERT INTO links (doc, path, item) VALUES (?, ?, ?)").run(other.id, "x", "img_test")).toThrow();
            migrated.query("DELETE FROM image_items WHERE id = ?").run("img_test");
            expect(migrated.query("SELECT doc, path, item FROM links").all()).toEqual([]);
            migrated.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
