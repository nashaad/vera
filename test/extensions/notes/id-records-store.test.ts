import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

interface BlockRow {
    readonly id: string;
    readonly kind: string;
    readonly target: string | null;
    readonly rev: number;
}

function blockRows(database: Database, doc: string): BlockRow[] {
    return database.query<BlockRow, [string]>(
        "SELECT id, kind, target, rev FROM block_ids WHERE doc = ? ORDER BY id",
    ).all(doc);
}

test("@core block ID changes persist across file saves, retries and restores", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-note-ids-"));
    const path = join(root, "notes.db");
    let store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const base = "Launch\nOther\n";
        const head = "Launch ^head\nOther\n";
        const incoming = "Launch ^mine\nOther changed\n";
        const merged = "Launch ^head\nOther changed\n";
        const note = store.create({ title: "Launch", text: base, author: "person", now: 1 });
        store.create({ title: "Map", text: "[[Launch#^mine]]", author: "person", now: 1 });
        store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 2 });
        const result = store.save({ id: note.id, baseRev: 1, text: incoming, author: "editor:b", now: 3 });
        expect(result).toMatchObject({
            rev: 3,
            merged: true,
            ids: { aliases: [{ id: "mine", target: "head" }], deletedIds: [], strippedIds: [], duplicates: [] },
        });
        expect(store.read(note.id)?.text).toBe(merged);
        expect(blockRows(raw, note.id)).toEqual([{ id: "mine", kind: "alias", target: "head", rev: 3 }]);

        const deletion = store.save({ id: note.id, baseRev: 3, text: "Other changed\n", author: "person", now: 4 });
        expect(deletion).toMatchObject({ rev: 4, merged: false, ids: { deletedIds: ["head"] } });
        expect(blockRows(raw, note.id)).toEqual([
            { id: "head", kind: "deleted", target: null, rev: 4 },
            { id: "mine", kind: "alias", target: "head", rev: 3 },
        ]);
        store.save({ id: note.id, baseRev: 4, text: "Other changed\nExtra\n", author: "person", now: 5 });
        const retry = store.save({ id: note.id, baseRev: 3, text: merged, author: "editor:b", now: 6 });
        expect(retry).toMatchObject({ rev: 5, merged: true, ids: { deletedIds: ["head"] } });
        expect(blockRows(raw, note.id)[0]).toEqual({ id: "head", kind: "deleted", target: null, rev: 4 });

        expect(store.restore({ id: note.id, rev: 3, author: "person", now: 7 })).toEqual({ rev: 6 });
        expect(store.read(note.id)?.text).toBe(merged);
        expect(blockRows(raw, note.id)).toEqual([{ id: "mine", kind: "alias", target: "head", rev: 3 }]);
        expect(store.restore({ id: note.id, rev: 5, author: "person", now: 8 })).toEqual({ rev: 7 });
        expect(blockRows(raw, note.id)).toEqual([
            { id: "head", kind: "deleted", target: null, rev: 7 },
            { id: "mine", kind: "alias", target: "head", rev: 3 },
        ]);
        store.close();
        store = NotesStore.open(path);
        expect(store.read(note.id)).toMatchObject({ headRev: 7, text: "Other changed\nExtra\n" });
        expect(store.revision(note.id, 3)).toBe(merged);
        expect(store.revision(note.id, 6)).toBe(merged);
        expect(blockRows(raw, note.id)).toEqual([
            { id: "head", kind: "deleted", target: null, rev: 7 },
            { id: "mine", kind: "alias", target: "head", rev: 3 },
        ]);
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a stale unchanged save preserves the deleted ID and writes no revision", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-note-ids-stale-"));
    const path = join(root, "notes.db");
    let store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const base = "Launch ^head\nOther changed\n";
        const note = store.create({ title: "Launch", text: base, author: "person", now: 1 });
        store.create({ title: "Map", text: "[[Launch#^head]]", author: "person", now: 1 });
        const deletion = store.save({ id: note.id, baseRev: 1, text: "Other changed\n", author: "editor:a", now: 2 });
        expect(deletion).toMatchObject({ rev: 2, ids: { deletedIds: ["head"] } });
        expect(blockRows(raw, note.id)).toEqual([{ id: "head", kind: "deleted", target: null, rev: 2 }]);
        store.save({ id: note.id, baseRev: 2, text: "Other final\n", author: "editor:a", now: 3 });
        const retry = store.save({ id: note.id, baseRev: 1, text: base, author: "editor:b", now: 4 });
        expect(retry).toMatchObject({ rev: 3, merged: true, conflicts: [], ids: { deletedIds: ["head"] } });
        expect(store.read(note.id)).toMatchObject({ headRev: 3, text: "Other final\n", updatedAt: 3 });
        expect(store.history(note.id).revisions.map((revision) => revision.rev)).toEqual([3, 2, 1]);
        expect(blockRows(raw, note.id)).toEqual([{ id: "head", kind: "deleted", target: null, rev: 2 }]);
        store.close();
        store = NotesStore.open(path);
        expect(store.read(note.id)).toMatchObject({ headRev: 3, text: "Other final\n" });
        expect(store.history(note.id).revisions.map((revision) => revision.rev)).toEqual([3, 2, 1]);
        expect(blockRows(raw, note.id)).toEqual([{ id: "head", kind: "deleted", target: null, rev: 2 }]);
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("a clean join records an alias and restore makes its old ID live again", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-note-ids-join-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const base = "One ^a\nTwo ^b\n";
        const note = store.create({ title: "Join", text: base, author: "person", now: 1 });
        store.create({ title: "Map", text: "[[Join#^a]]", author: "person", now: 1 });
        const result = store.save({ id: note.id, baseRev: 1, text: "One ^a Two ^b\n", author: "person", now: 2 });
        expect(result).toMatchObject({ rev: 2, merged: false, ids: { aliases: [{ id: "a", target: "b" }] } });
        expect(store.read(note.id)?.text).toBe("One Two ^b\n");
        expect(blockRows(raw, note.id)).toEqual([{ id: "a", kind: "alias", target: "b", rev: 2 }]);
        expect(store.restore({ id: note.id, rev: 1, author: "person", now: 3 })).toEqual({ rev: 3 });
        expect(store.read(note.id)?.text).toBe(base);
        expect(blockRows(raw, note.id)).toEqual([]);
        const joined = store.save({ id: note.id, baseRev: 3, text: "One ^a Two ^b\n", author: "person", now: 4 });
        expect(joined).toMatchObject({ rev: 4, ids: { aliases: [{ id: "a", target: "b" }] } });
        expect(blockRows(raw, note.id)).toEqual([{ id: "a", kind: "alias", target: "b", rev: 4 }]);
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("an alias is recorded even when a merge keeps the existing text", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-note-ids-noop-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const note = store.create({ title: "Launch", text: "Launch\n", author: "person", now: 1 });
        store.create({ title: "Map", text: "[[Launch#^mine]]", author: "person", now: 1 });
        store.save({ id: note.id, baseRev: 1, text: "Launch ^head\n", author: "editor:a", now: 2 });
        const result = store.save({ id: note.id, baseRev: 1, text: "Launch ^mine\n", author: "editor:b", now: 3 });
        expect(result).toMatchObject({ rev: 2, merged: true, ids: { aliases: [{ id: "mine", target: "head" }] } });
        expect(store.history(note.id).revisions.map((revision) => revision.rev)).toEqual([2, 1]);
        expect(blockRows(raw, note.id)).toEqual([{ id: "mine", kind: "alias", target: "head", rev: 2 }]);
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("a failed conflict insert rolls back ID records, revision, text and search", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-note-ids-rollback-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    const raw = new Database(path);
    try {
        const base = "Launch\nConflict old\nOther\n";
        const head = "Launch ^head\nConflict head\nOther\n";
        const incoming = "Launch ^mine\nConflict mine\nOther updated\n";
        const note = store.create({ title: "Launch", text: base, author: "person", now: 1 });
        store.create({ title: "Map", text: "[[Launch#^mine]]", author: "person", now: 1 });
        store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 2 });
        raw.exec("CREATE TRIGGER reject_conflict BEFORE INSERT ON conflicts BEGIN SELECT RAISE(ABORT, 'no conflict'); END");
        expect(() => store.save({ id: note.id, baseRev: 1, text: incoming, author: "editor:b", now: 3 }))
            .toThrow("no conflict");
        expect(store.read(note.id)).toMatchObject({ headRev: 2, text: head, updatedAt: 2 });
        expect(store.history(note.id).revisions.map((revision) => revision.rev)).toEqual([2, 1]);
        expect(store.search("updated").notes).toEqual([]);
        expect(blockRows(raw, note.id)).toEqual([]);
        raw.exec("DROP TRIGGER reject_conflict");
        const result = store.save({ id: note.id, baseRev: 1, text: incoming, author: "editor:b", now: 3 });
        expect(result).toMatchObject({
            rev: 3,
            conflicts: [{ kept: "Conflict head", mine: "Conflict mine", state: "open" }],
            ids: { aliases: [{ id: "mine", target: "head" }] },
        });
        expect(blockRows(raw, note.id)).toEqual([{ id: "mine", kind: "alias", target: "head", rev: 3 }]);
        expect(store.search("updated").notes.map((item) => item.id)).toEqual([note.id]);
    } finally {
        raw.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
