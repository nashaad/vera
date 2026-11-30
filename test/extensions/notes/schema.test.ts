import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DELETED_RETENTION_MS, NotesStore, PURGE_BATCH_SIZE } from "../../../extensions/notes/store.ts";
import { migrateNotes, NOTES_SCHEMA_VERSION } from "../../../extensions/notes/schema.ts";
import { indexNotesBatch } from "../../../extensions/notes/store/indexing.ts";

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
        const image = { id: "img_test", hash: "a".repeat(64), mime: "image/png", size: 42 };
        const target = initial.createWithImages(
            { title: "Lantern", text: "north ^star\n\n![Chart](map.png)\n", author: "person", now: 1 },
            [{ path: "map.png", item: image.id }], "folder/lantern.md", [image],
        );
        const imageVersion = initial.imageVersion(target.id);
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
            expect(upgraded.imageVersion(target.id)).toBe(imageVersion);
            expect(upgraded.sourcePath(target.id)).toBe("folder/lantern.md");
            expect(upgraded.imageLinks(target.id)).toEqual([{ path: "map.png", item: image.id }]);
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
            expect(raw.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(4);
        } finally {
            raw.close();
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
