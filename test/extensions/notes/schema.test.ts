import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { DELETED_RETENTION_MS, NotesStore, PURGE_BATCH_SIZE } from "../../../extensions/notes/store.ts";
import { migrateNotes, NOTES_SCHEMA_VERSION } from "../../../extensions/notes/schema.ts";
import { indexNotesBatch } from "../../../extensions/notes/store/indexing.ts";
import { LEGACY_PNG, seedLegacyImages } from "./legacy-images.ts";

function withPath(run: (path: string) => void): void {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-schema-"));
    try {
        run(join(root, "notes.db"));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

test("a newer schema is refused without downgrading it", () => {
    withPath((path) => {
        const database = new Database(path);
        database.exec("PRAGMA user_version = 99");
        database.close();
        expect(() => NotesStore.open(path)).toThrow(`schema 99 is newer than supported schema ${NOTES_SCHEMA_VERSION}`);
        const reopened = new Database(path);
        try {
            expect(reopened.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(99);
        } finally {
            reopened.close();
        }
    });
});

test("image schema version 3 upgrades link indexes without losing images, revisions or conflicts", () => {
    withPath((path) => {
        const initial = NotesStore.open(path);
        const image = { id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", hash: createHash("sha256").update(LEGACY_PNG).digest("hex"), mime: "image/png", size: LEGACY_PNG.length };
        const target = initial.create({ title: "Lantern", text: "north ^star\n\n![Chart](map.png)\n", author: "person", now: 1 });
        seedLegacyImages(dirname(path), target.id, [{ id: image.id, bytes: LEGACY_PNG, mime: image.mime, paths: ["map.png"] }], "folder/lantern.md");
        const imageVersion = initial.headState(target.id).image_version;
        const source = initial.create({ title: "Route", text: "Follow [[Lantern#^star]]\n", author: "person", now: 2 });
        initial.save({ id: target.id, baseRev: 1, text: "south ^star\n\n![Chart](map.png)\n", author: "person", now: 3 });
        initial.close();

        const history = new Database(path);
        try {
            history.exec("PRAGMA foreign_keys = OFF; DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state; PRAGMA user_version = 3");
            history.query(`INSERT INTO conflicts (doc, rev, kept, base, mine, author, state, created_at, at, block_id)
                           VALUES (?, 2, 'south', 'north', 'west', 'person', 'open', 3, 0, 'star')`).run(target.id);
        } finally {
            history.close();
        }

        const migration = new Database(path);
        try {
            migrateNotes(migration);
            expect(migration.query<{ count: number }, []>("SELECT count(*) AS count FROM note_titles").get()?.count).toBe(0);
            expect(migration.query<{ count: number }, []>("SELECT count(*) AS count FROM ref_targets").get()?.count).toBe(0);
            expect(migration.query("SELECT phase, cursor, failed FROM note_index_state").get()).toEqual({ phase: "titles", cursor: 0, failed: 0 });
        } finally {
            migration.close();
        }
        const upgraded = NotesStore.open(path);
        try {
            const index = new Database(path);
            index.exec("PRAGMA foreign_keys = ON");
            try { while (indexNotesBatch(index)) {} } finally { index.close(); }
            expect(upgraded.revision(target.id, 1)).toBe("north ^star\n\n![Chart](map.png)\n");
            expect(upgraded.headState(target.id).image_version).toBe(imageVersion);
            expect(upgraded.linkedImage(target.id, "map.png")).toEqual(image);
            expect(upgraded.history(target.id).revisions.map((entry) => entry.rev)).toEqual([2, 1]);
            expect(upgraded.conflicts(target.id, { state: "open" }).conflicts[0]).toMatchObject({ at: 0, blockId: "star" });
            expect(upgraded.resolveLink("Lantern", "star")).toMatchObject({ status: "resolved", note: { id: target.id } });
            expect(upgraded.backlinks(target.id).backlinks.map((entry) => entry.id)).toEqual([source.id]);
        } finally {
            upgraded.close();
        }
        const raw = new Database(path, { readonly: true });
        try {
            expect(raw.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(NOTES_SCHEMA_VERSION);
            expect(raw.query("SELECT source_path FROM documents WHERE id = ?").get(target.id)).toEqual({ source_path: "folder/lantern.md" });
        } finally {
            raw.close();
        }
    });
});

test("@core version four migration preserves images, refs, block IDs and history", () => {
    withPath((path) => {
        const initial = NotesStore.open(path);
        const image = { id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAW", hash: createHash("sha256").update(LEGACY_PNG).digest("hex"), mime: "image/png", size: LEGACY_PNG.length };
        const target = initial.create({ title: "Lantern", text: "north ^star\n\n![Chart](map.png)\n", author: "person", now: 1 });
        seedLegacyImages(dirname(path), target.id, [{ id: image.id, bytes: LEGACY_PNG, mime: image.mime, paths: ["map.png"] }], "folder/lantern.md");
        const source = initial.create({ title: "Route", text: "Follow [[Lantern#^star]] ^route\n", author: "person", now: 2 });
        initial.save({ id: target.id, baseRev: 1, text: "south ^star\n\n![Chart](map.png)\n", author: "agent:deck", now: 3 });
        const imageVersion = initial.headState(target.id).image_version;
        initial.close();

        const tables = ["documents", "revisions", "block_ids", "image_items", "links", "note_index_state", "note_titles", "ref_targets", "refs"] as const;
        const snapshot = (database: Database) => Object.fromEntries(tables.map((table) => [
            table, database.query(`SELECT * FROM ${table} ORDER BY rowid`).all(),
        ]));
        const legacy = new Database(path);
        legacy.exec("PRAGMA foreign_keys = ON");
        legacy.query("INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, 'oldstar', 'alias', 'star', 2)").run(target.id);
        legacy.exec(`
            CREATE TABLE conflicts_v4 (
                id INTEGER PRIMARY KEY, doc TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                rev INTEGER NOT NULL, kept TEXT NOT NULL, base TEXT NOT NULL, mine TEXT NOT NULL, suggested TEXT,
                author TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('open', 'theirs', 'mine', 'suggested', 'edited')),
                created_at INTEGER NOT NULL, at INTEGER, block_id TEXT
            );
            INSERT INTO conflicts_v4 (id, doc, rev, kept, base, mine, suggested, author, state, created_at, at, block_id)
                SELECT id, doc, rev, kept, base, mine, suggested, author, state, created_at, at, block_id FROM conflicts;
            DROP TABLE conflicts;
            ALTER TABLE conflicts_v4 RENAME TO conflicts;
            CREATE INDEX conflicts_doc_state ON conflicts (doc, state, id);
            PRAGMA user_version = 4;
        `);
        legacy.query(`INSERT INTO conflicts (id, doc, rev, kept, base, mine, author, state, created_at, at, block_id)
                      VALUES (7, ?, 2, 'south ^star', 'north ^star', 'west ^star', 'editor:late', 'open', 3, 0, 'star')`).run(target.id);
        const before = snapshot(legacy);
        const oldConflict = legacy.query("SELECT * FROM conflicts WHERE id = 7").get();
        expect(legacy.query("PRAGMA user_version").get()).toEqual({ user_version: 4 });
        expect(legacy.query("SELECT id FROM image_items").all()).toEqual([{ id: image.id }]);
        expect(legacy.query("SELECT from_doc, to_doc, to_id FROM refs").all()).toEqual([{ from_doc: source.id, to_doc: target.id, to_id: "star" }]);
        expect(legacy.query("SELECT id, target FROM block_ids WHERE doc = ?").all(target.id)).toEqual([{ id: "oldstar", target: "star" }]);
        legacy.close();

        const upgraded = NotesStore.open(path);
        const check = new Database(path);
        try {
            check.exec("PRAGMA foreign_keys = ON");
            expect(check.query("PRAGMA user_version").get()).toEqual({ user_version: NOTES_SCHEMA_VERSION });
            expect(snapshot(check)).toEqual(before);
            expect(check.query("SELECT source_path FROM documents WHERE id = ?").get(target.id)).toEqual({ source_path: "folder/lantern.md" });
            expect(check.query(`SELECT id, doc, rev, kept, base, mine, suggested, author, state, created_at, at, block_id
                                FROM conflicts WHERE id = 7`).get()).toEqual(oldConflict);
            expect(check.query("SELECT folded_into, kept_author FROM conflicts WHERE id = 7").get())
                .toEqual({ folded_into: null, kept_author: null });
            expect(check.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'conflicts_folded_into'").get())
                .toEqual({ name: "conflicts_folded_into" });
            expect(check.query("PRAGMA foreign_key_check").all()).toEqual([]);
            expect(upgraded.headState(target.id).image_version).toBe(imageVersion);
            expect(upgraded.linkedImage(target.id, "map.png")).toEqual(image);
            expect(upgraded.resolveLink("Lantern", "star")).toMatchObject({ status: "resolved", note: { id: target.id } });
            expect(upgraded.backlinks(target.id).backlinks.map((entry) => entry.id)).toEqual([source.id]);
            expect(upgraded.history(target.id).revisions.map((entry) => entry.rev)).toEqual([2, 1]);
            expect(upgraded.revision(target.id, 1)).toBe("north ^star\n\n![Chart](map.png)\n");
            expect(upgraded.conflicts(target.id, { state: "open" }).conflicts).toMatchObject([
                { id: 7, at: 0, blockId: "star", author: "editor:late", keptAuthor: null },
            ]);
            check.query(`INSERT INTO conflicts (id, doc, rev, kept, base, mine, author, state, created_at, folded_into, kept_author)
                         VALUES (8, ?, 2, 'south', 'north', 'west', 'person', 'folded', 3, 7, 'agent:deck')`).run(target.id);
            expect(upgraded.resolve({ conflict: 7, choice: "theirs", author: "person" })).toEqual({});
            expect(check.query("SELECT state FROM conflicts WHERE id = 8").get()).toEqual({ state: "theirs" });
            expect(upgraded.restore({ id: target.id, rev: 1, author: "person", now: 4 })).toEqual({ rev: 3 });
            expect(upgraded.linkedImage(target.id, "map.png")).toEqual(image);
            expect(upgraded.backlinks(target.id).backlinks.map((entry) => entry.id)).toEqual([source.id]);
        } finally {
            check.close();
            upgraded.close();
        }
    });
});

test("a failed migration rolls back every earlier schema change", () => {
    withPath((path) => {
        const database = new Database(path);
        database.exec("CREATE TABLE conflicts (existing TEXT)");
        database.close();
        expect(() => NotesStore.open(path)).toThrow();
        const reopened = new Database(path);
        try {
            expect(reopened.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(0);
            expect(reopened.query<{ name: string }, []>(
                "SELECT name FROM sqlite_master WHERE name = 'documents'",
            ).get()).toBeNull();
            expect(reopened.query<{ name: string }, []>(
                "SELECT name FROM sqlite_master WHERE name = 'conflicts'",
            ).get()?.name).toBe("conflicts");
        } finally {
            reopened.close();
        }
    });
});

test("an up-to-date store opens while another connection holds the write lock", () => {
    withPath((path) => {
        const initial = NotesStore.open(path);
        const writer = new Database(path);
        try {
            writer.exec("BEGIN IMMEDIATE");
            const second = NotesStore.open(path);
            try {
                expect(second.list().notes).toEqual([]);
            } finally {
                second.close();
            }
        } finally {
            writer.exec("ROLLBACK");
            writer.close();
            initial.close();
        }
    });
});

test("a failed create rolls back the document and its search entry", () => {
    withPath((path) => {
        const store = NotesStore.open(path);
        const raw = new Database(path);
        try {
            raw.exec("CREATE TRIGGER reject_revision BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT, 'no revision'); END");
            expect(() => store.create({ title: "Crow", text: "treasure", author: "person" })).toThrow("no revision");
            expect(store.list().notes).toEqual([]);
            expect(store.search("treasure").notes).toEqual([]);
            raw.exec("DROP TRIGGER reject_revision");
            expect(store.create({ title: "Crow", text: "treasure", author: "person" }).headRev).toBe(1);
        } finally {
            raw.close();
            store.close();
        }
    });
});

test("search keeps the right note ids after VACUUM and VACUUM INTO", () => {
    withPath((path) => {
        const store = NotesStore.open(path);
        let secondId: string;
        let thirdId: string;
        try {
            const removed = store.create({ title: "Discard", text: "unused", author: "person", now: 1 });
            const second = store.create({ title: "Juniper", text: "cedar flag", author: "person", now: 2 });
            const third = store.create({ title: "Mariner", text: "quartz flag", author: "person", now: 3 });
            secondId = second.id;
            thirdId = third.id;
            store.delete(removed.id, 4);
            expect(store.purgeDeletedImages(DELETED_RETENTION_MS + 4).count).toBe(1);
        } finally {
            store.close();
        }

        const snapshot = `${path}.copy`;
        const raw = new Database(path);
        let before: { rowid: number; id: string }[];
        let after: { rowid: number; id: string }[];
        let columns: { name: string; type: string; notnull: number; pk: number }[];
        let ftsSchema: string;
        try {
            columns = raw.query<{ name: string; type: string; notnull: number; pk: number }, []>(
                "PRAGMA table_info(documents)",
            ).all();
            ftsSchema = raw.query<{ sql: string }, []>(
                "SELECT sql FROM sqlite_master WHERE name = 'notes_fts'",
            ).get()!.sql;
            before = raw.query<{ rowid: number; id: string }, []>(
                "SELECT rowid AS rowid, id FROM documents ORDER BY rowid",
            ).all();
            raw.exec("VACUUM");
            after = raw.query<{ rowid: number; id: string }, []>(
                "SELECT rowid AS rowid, id FROM documents ORDER BY rowid",
            ).all();
            raw.query<null, [string]>("VACUUM INTO ?").run(snapshot);
        } finally {
            raw.close();
        }
        for (const databasePath of [path, snapshot]) {
            const reopened = NotesStore.open(databasePath);
            try {
                expect(reopened.search("juniper").notes.map((note) => note.id)).toEqual([secondId]);
                expect(reopened.search("cedar").notes.map((note) => note.id)).toEqual([secondId]);
                expect(reopened.search("mariner").notes.map((note) => note.id)).toEqual([thirdId]);
                expect(reopened.search("quartz").notes.map((note) => note.id)).toEqual([thirdId]);
            } finally {
                reopened.close();
            }
        }
        expect(after!).toEqual(before!);
        expect(columns!.find((column) => column.name === "seq")).toMatchObject({ type: "INTEGER", pk: 1 });
        expect(columns!.find((column) => column.name === "id")).toMatchObject({ type: "TEXT", notnull: 1, pk: 0 });
        expect(ftsSchema!).toMatch(/content_rowid\s*=\s*['"]?seq/i);

        const reopened = NotesStore.open(path);
        try {
            reopened.rename(secondId!, "Sailor", 5);
            reopened.save({ id: secondId!, baseRev: 1, text: "amber flag", author: "person", now: 6 });
            expect(reopened.search("juniper").notes).toEqual([]);
            expect(reopened.search("cedar").notes).toEqual([]);
            expect(reopened.search("sailor amber").notes.map((note) => note.id)).toEqual([secondId]);
            reopened.delete(thirdId!, 7);
            expect(reopened.purgeDeletedImages(DELETED_RETENTION_MS + 7).count).toBe(1);
            expect(reopened.search("mariner").notes).toEqual([]);
            expect(reopened.search("quartz").notes).toEqual([]);
            expect(reopened.search("amber").notes.map((note) => note.id)).toEqual([secondId]);
        } finally {
            reopened.close();
        }
    });
});

test("purge is bounded and cascades revisions, conflicts, block ids and search entries", () => {
    withPath((path) => {
        const store = NotesStore.open(path);
        const raw = new Database(path);
        try {
            const ids: string[] = [];
            for (let index = 0; index < PURGE_BATCH_SIZE + 1; index += 1) {
                const note = store.create({ title: "Crow", text: "treasure", author: "person", now: 1 });
                ids.push(note.id);
                store.delete(note.id, 2);
            }
            raw.query(`INSERT INTO conflicts (doc, rev, kept, base, mine, author, state, created_at)
                       VALUES (?, 1, 'kept', 'base', 'mine', 'person', 'open', 1)`).run(ids[0]!);
            raw.query("INSERT INTO block_ids (doc, id, kind, target) VALUES (?, 'old', 'alias', 'new')").run(ids[0]!);
            expect(store.purgeDeletedImages(DELETED_RETENTION_MS + 2).count).toBe(PURGE_BATCH_SIZE);
            expect(store.purgeDeletedImages(DELETED_RETENTION_MS + 2).count).toBe(1);
            expect(store.purgeDeletedImages(DELETED_RETENTION_MS + 2).count).toBe(0);
            for (const table of ["documents", "revisions", "conflicts", "block_ids"]) {
                expect(raw.query<{ count: number }, []>(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count).toBe(0);
            }
            expect(raw.query<{ count: number }, []>(
                "SELECT COUNT(*) AS count FROM notes_fts WHERE notes_fts MATCH 'treasure'",
            ).get()?.count).toBe(0);
        } finally {
            raw.close();
            store.close();
        }
    });
});

test("@core version two migration preserves conflict rows and rolls back on failure", () => {
    withPath((path) => {
        const store = NotesStore.open(path);
        const note = store.create({ title: "Crow", text: "kept", author: "person" });
        store.close();
        const db = new Database(path);
        db.exec(`DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state;
            DROP TABLE links; DROP TABLE image_items; ALTER TABLE documents DROP COLUMN source_path;
            ALTER TABLE documents DROP COLUMN image_version; DROP INDEX conflicts_doc_state; ALTER TABLE conflicts RENAME TO old_conflicts;
            CREATE TABLE conflicts (id INTEGER PRIMARY KEY, doc TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                rev INTEGER NOT NULL, kept TEXT NOT NULL, base TEXT NOT NULL, mine TEXT NOT NULL, suggested TEXT,
                author TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('open', 'theirs', 'mine', 'suggested', 'edited')),
                created_at INTEGER NOT NULL, at INTEGER, block_id TEXT);
            CREATE INDEX conflicts_doc_state ON conflicts (doc, state, id); DROP TABLE old_conflicts;
            PRAGMA user_version = 2`);
        db.query("INSERT INTO conflicts VALUES (7, ?, 1, 'kept', 'base', 'mine', NULL, 'person', 'open', 1, 0, 'crow')").run(note.id);
        db.exec("CREATE TABLE conflicts_v5 (x INTEGER)");
        db.close();
        expect(() => NotesStore.open(path)).toThrow();
        const failed = new Database(path);
        expect(failed.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
        expect(failed.query<{ at: number }, []>("SELECT at FROM conflicts WHERE id = 7").get()!.at).toBe(0);
        expect(failed.query("SELECT name FROM sqlite_master WHERE name = 'image_items'").get()).toBeNull();
        expect(failed.query("SELECT name FROM sqlite_master WHERE name = 'refs'").get()).toBeNull();
        failed.exec("DROP TABLE conflicts_v5");
        failed.close();
        const migrated = NotesStore.open(path);
        expect(migrated.conflicts(note.id, { state: "open" }).conflicts).toMatchObject([{ id: 7, at: 0, blockId: "crow", kept: "kept", keptAuthor: null }]);
        migrated.close();
        const check = new Database(path);
        expect(check.query<{ folded_into: number | null }, []>("SELECT folded_into FROM conflicts WHERE id = 7").get()!.folded_into).toBeNull();
        expect(check.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'conflicts_doc_state'").get()!.name).toBe("conflicts_doc_state");
        expect(check.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'conflicts_folded_into'").get()?.name).toBe("conflicts_folded_into");
        check.close();
    });
});
