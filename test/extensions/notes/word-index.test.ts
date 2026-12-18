import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { dropWordIndex } from "../../../extensions/notes/store/word-index.ts";

// The word index shape that earlier versions wrote into the Notes database.
const LEGACY_WORD_INDEX = `
    CREATE TABLE note_vector_terms(term TEXT, doc TEXT, weight REAL NOT NULL,PRIMARY KEY(term,doc));
    CREATE INDEX note_vector_doc ON note_vector_terms(doc);
    CREATE TABLE note_vector_pending(doc TEXT PRIMARY KEY);
    CREATE TRIGGER note_vector_insert AFTER INSERT ON documents BEGIN
        INSERT OR IGNORE INTO note_vector_pending VALUES(new.id);
    END;
    CREATE TRIGGER note_vector_update AFTER UPDATE OF title,text,deleted_at ON documents BEGIN
        INSERT OR IGNORE INTO note_vector_pending VALUES(new.id);
    END;
    CREATE TABLE note_vector_version(version INTEGER PRIMARY KEY);
    INSERT INTO note_vector_version VALUES(1);
`;

function withDir(run: (dir: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "vera-notes-word-index-"));
    try {
        run(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function wordIndexNames(path: string): string[] {
    const raw = new Database(path, { readonly: true });
    try {
        return raw.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE name GLOB 'note_vector*' ORDER BY name").all().map((row) => row.name);
    } finally {
        raw.close();
    }
}

function writeLegacyStore(path: string): string {
    const store = NotesStore.open(path);
    const note = store.create({ title: "Reef", text: "Crow sails over water.", author: "person" });
    store.close();
    const raw = new Database(path);
    try {
        raw.exec(LEGACY_WORD_INDEX);
        raw.query("INSERT INTO note_vector_terms VALUES(?,?,?)").run("crow", note.id, 0.5);
        raw.query("INSERT INTO note_vector_pending VALUES(?)").run("other");
    } finally {
        raw.close();
    }
    return note.id;
}

test("@core a store with the earlier word index opens with it removed and its notes still usable", () => {
    withDir((dir) => {
        const path = join(dir, "notes.db");
        const noteId = writeLegacyStore(path);
        expect(wordIndexNames(path)).toEqual([
            "note_vector_doc",
            "note_vector_insert",
            "note_vector_pending",
            "note_vector_terms",
            "note_vector_update",
            "note_vector_version",
        ]);
        const store = NotesStore.open(path);
        try {
            expect(store.read(noteId)?.title).toBe("Reef");
            const created = store.create({ title: "Harbor", text: "Gulls over the pier.", author: "person" });
            expect(store.save({ id: noteId, baseRev: 1, text: "Herons over water.", author: "person" })).toBeDefined();
            expect(store.discover({ query: "gulls" }).notes.map((note) => note.id)).toEqual([created.id]);
            expect(store.discover({ query: "herons" }).notes.map((note) => note.id)).toEqual([noteId]);
        } finally {
            store.close();
        }
        expect(wordIndexNames(path)).toEqual([]);
    });
});

test("@core a cleanup that cannot get the write lock logs the failure and leaves the notes readable", () => {
    withDir((dir) => {
        const path = join(dir, "notes.db");
        writeLegacyStore(path);
        const writer = new Database(path);
        const logged: unknown[][] = [];
        const originalError = console.error;
        console.error = (...args: unknown[]) => { logged.push(args); };
        try {
            writer.exec("BEGIN IMMEDIATE");
            const blocked = new Database(path);
            try {
                blocked.exec("PRAGMA busy_timeout = 50");
                expect(() => dropWordIndex(blocked)).not.toThrow();
            } finally {
                blocked.close();
            }
            const reader = new Database(path, { readonly: true });
            try {
                expect(reader.query<{ title: string }, []>("SELECT title FROM documents").all()).toEqual([{ title: "Reef" }]);
            } finally {
                reader.close();
            }
        } finally {
            console.error = originalError;
            writer.exec("ROLLBACK");
            writer.close();
        }
        expect(logged.length).toBe(1);
        expect(wordIndexNames(path).length).toBe(6);
    });
});

test("@core a new store creates no word index tables or triggers", () => {
    withDir((dir) => {
        const path = join(dir, "notes.db");
        const store = NotesStore.open(path);
        store.close();
        expect(wordIndexNames(path)).toEqual([]);
    });
});
