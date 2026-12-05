import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { migrateNotes, NOTES_SCHEMA_VERSION } from "../../../extensions/notes/schema.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";

describe("notes image links migration", () => {
    test("migrates a file-backed version 2 store and retains conflict anchors", () => {
        const dir = mkdtempSync(join(tmpdir(), "notes-links-v2-"));
        try {
            const path = join(dir, "notes.db");
            const store = NotesStore.open(path);
            const note = store.create({ title: "Crow", text: "Ahoy", author: "person" });
            store.close();
            const old = new Database(path);
            old.exec("DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state; DROP TABLE links; DROP TABLE image_items; ALTER TABLE documents DROP COLUMN source_path; ALTER TABLE documents DROP COLUMN image_version; PRAGMA user_version = 2");
            old.query(`INSERT INTO conflicts (doc, rev, kept, base, mine, author, state, created_at, at, block_id)
                       VALUES (?, 1, 'kept', 'base', 'mine', 'person', 'open', 1, 4, 'block')`).run(note.id);
            old.close();
            const migrated = NotesStore.open(path);
            try {
                expect(migrated.read(note.id)?.text).toBe("Ahoy");
                expect(migrated.conflicts(note.id, { state: "open" }).conflicts[0]).toMatchObject({ at: 4, blockId: "block" });
                expect(migrated.headState(note.id).image_version).toBe(0);
                expect(migrated.linkedImage(note.id, "map.png")).toBeUndefined();
            } finally {
                migrated.close();
            }
            const raw = new Database(path);
            try {
                expect(raw.query("PRAGMA user_version").get()).toEqual({ user_version: NOTES_SCHEMA_VERSION });
                expect(raw.query("SELECT source_path FROM documents WHERE id = ?").get(note.id)).toEqual({ source_path: null });
            } finally {
                raw.close();
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test("migrates a file-backed version 1 store and retains notes", () => {
        const dir = mkdtempSync(join(tmpdir(), "notes-links-"));
        try {
            const path = join(dir, "notes.db");
            const store = NotesStore.open(path);
            const note = store.create({ title: "Crow", text: "Ahoy", author: "person" });
            const other = store.create({ title: "Ship", text: "Sail", author: "person" });
            store.close();
            const old = new Database(path);
            old.exec("DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state; DROP TABLE links; DROP TABLE image_items; ALTER TABLE documents DROP COLUMN source_path; ALTER TABLE documents DROP COLUMN image_version; ALTER TABLE conflicts DROP COLUMN at; ALTER TABLE conflicts DROP COLUMN block_id; PRAGMA user_version = 1");
            old.close();
            const migrated = new Database(path);
            migrated.exec("PRAGMA foreign_keys = ON");
            migrateNotes(migrated);
            expect(migrated.query("PRAGMA user_version").get()).toEqual({ user_version: NOTES_SCHEMA_VERSION });
            const columns = migrated.query<{ name: string }, []>("PRAGMA table_info(conflicts)").all().map((column) => column.name);
            expect(columns).toContain("at");
            expect(columns).toContain("block_id");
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
