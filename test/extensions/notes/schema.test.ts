import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DELETED_RETENTION_MS, NotesStore, PURGE_BATCH_SIZE } from "../../../extensions/notes/store.ts";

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
        expect(() => NotesStore.open(path)).toThrow("schema 99 is newer than supported schema 1");
        const reopened = new Database(path);
        try {
            expect(reopened.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(99);
        } finally {
            reopened.close();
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
            expect(store.purgeDeleted(DELETED_RETENTION_MS + 2)).toBe(PURGE_BATCH_SIZE);
            expect(store.purgeDeleted(DELETED_RETENTION_MS + 2)).toBe(1);
            expect(store.purgeDeleted(DELETED_RETENTION_MS + 2)).toBe(0);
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
