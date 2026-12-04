import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOTES_SCHEMA_VERSION } from "../../../extensions/notes/schema.ts";
import { ConflictChangedError, ConflictUnanchoredError, NotesStore } from "../../../extensions/notes/store.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function setup(text = "first\nkept\nlast") {
    const dir = mkdtempSync(join(tmpdir(), "notes-conflicts-")); dirs.push(dir);
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    const note = store.create({ title: "Crow", text, author: "person" });
    const db = new Database(path);
    return { store, note, db, path };
}
function insert(db: Database, doc: string, at: number | null, kept = "kept", mine = "mine", blockId: string | null = null): number {
    return Number(db.query(`INSERT INTO conflicts (doc, rev, at, block_id, kept, base, mine, suggested, author, state, created_at)
        VALUES (?, 1, ?, ?, ?, 'base', ?, 'suggestion', 'person', 'open', 1)`).run(doc, at, blockId, kept, mine).lastInsertRowid);
}

test("@core choices and state persist after reopen", () => {
    for (const choice of ["theirs", "mine", "suggested", "edited"] as const) {
        const { store, note, db, path } = setup();
        const id = insert(db, note.id, 1);
        const result = store.resolve({ conflict: id, choice, text: "edited", author: "person" });
        expect(result).toEqual(choice === "theirs" ? {} : { rev: 2 });
        db.close(); store.close();
        const reopened = NotesStore.open(path);
        expect(reopened.read(note.id)!.text).toBe(`first\n${choice === "theirs" ? "kept" : choice === "suggested" ? "suggestion" : choice}\nlast`);
        expect(reopened.conflicts(note.id, { state: "resolved" }).conflicts[0]!.state).toBe(choice);
        reopened.close();
    }
});

test("@core changed paragraphs refuse without writes", () => {
    const { store, note, db } = setup();
    const id = insert(db, note.id, 1);
    store.save({ id: note.id, baseRev: 1, text: "first\nchanged\nlast", author: "person" });
    for (const choice of ["mine", "suggested", "edited"] as const) {
        try {
            store.resolve({ conflict: id, choice, text: "edited", author: "person" });
            throw new Error("expected refusal");
        } catch (error) {
            expect(error).toBeInstanceOf(ConflictChangedError);
            expect((error as ConflictChangedError).currentText).toBe("changed");
        }
    }
    expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(1);
    expect(store.resolve({ conflict: id, choice: "theirs", author: "person" })).toEqual({});
    expect(store.read(note.id)).toMatchObject({ headRev: 2, text: "first\nchanged\nlast" });
    expect(store.conflicts(note.id, { state: "resolved" }).conflicts[0]!.state).toBe("theirs");
    db.close(); store.close();
});

test("@core unanchored conflicts refuse writing choices without reporting a changed paragraph", () => {
    const { store, note, db, path } = setup();
    store.save({ id: note.id, baseRev: 1, text: "first\nchanged\nlast", author: "person" });
    const id = insert(db, note.id, null);
    for (const choice of ["mine", "suggested", "edited"] as const) {
        try {
            store.resolve({ conflict: id, choice, text: "edited", author: "person" });
            throw new Error("expected refusal");
        } catch (error) {
            expect(error).toBeInstanceOf(ConflictUnanchoredError);
            expect(error).toMatchObject({ code: "conflict_unanchored" });
            expect(error).not.toHaveProperty("currentText");
        }
    }
    expect(store.conflicts(note.id, { state: "open" }).conflicts).toMatchObject([{ id, state: "open", at: null }]);
    expect(store.read(note.id)).toMatchObject({ headRev: 2, text: "first\nchanged\nlast" });
    expect(store.resolve({ conflict: id, choice: "theirs", author: "person" })).toEqual({});
    db.close(); store.close();
    const reopened = NotesStore.open(path);
    try {
        expect(reopened.read(note.id)).toMatchObject({ headRev: 2, text: "first\nchanged\nlast" });
        expect(reopened.conflicts(note.id, { state: "resolved" }).conflicts).toMatchObject([{ id, state: "theirs", at: null }]);
    } finally {
        reopened.close();
    }
});

test("@core deletions restore IDs and delete head text", () => {
    const one = setup("first\nlast");
    const id = insert(one.db, one.note.id, 1, "", "mine", "crow");
    expect(one.store.resolve({ conflict: id, choice: "mine", author: "person" })).toEqual({ rev: 2 });
    expect(one.store.read(one.note.id)!.text).toBe("first\nmine ^crow\nlast");
    one.db.close(); one.store.close();
    const two = setup();
    const deleted = insert(two.db, two.note.id, 1, "kept", "");
    two.store.resolve({ conflict: deleted, choice: "mine", author: "person" });
    expect(two.store.read(two.note.id)!.text).toBe("first\nlast");
    two.db.close(); two.store.close();
});

test("@core changed gap refuses and duplicate text resolves by index", () => {
    const gap = setup("first\nlast");
    const id = insert(gap.db, gap.note.id, 1, "", "mine");
    gap.store.save({ id: gap.note.id, baseRev: 1, text: "first\nnew\nlast", author: "person" });
    for (const choice of ["mine", "suggested", "edited"] as const) {
        try {
            gap.store.resolve({ conflict: id, choice, text: "edited", author: "person" });
            throw new Error("expected refusal");
        } catch (error) {
            expect(error).toBeInstanceOf(ConflictChangedError);
            expect((error as ConflictChangedError).currentText).toBe("new");
        }
    }
    expect(gap.store.resolve({ conflict: id, choice: "theirs", author: "person" })).toEqual({});
    expect(gap.store.read(gap.note.id)).toMatchObject({ headRev: 2, text: "first\nnew\nlast" });
    expect(gap.store.conflicts(gap.note.id, { state: "resolved" }).conflicts[0]!.state).toBe("theirs");
    gap.db.close(); gap.store.close();
    const dup = setup("kept\nkept\nlast");
    const second = insert(dup.db, dup.note.id, 1);
    dup.store.resolve({ conflict: second, choice: "mine", author: "person" });
    expect(dup.store.read(dup.note.id)!.text).toBe("kept\nmine\nlast");
    dup.db.close(); dup.store.close();
});

test("CRLF and trailing newline survive replacement and deletion restore", () => {
    const first = setup("first\r\nkept\r\nlast\r\n");
    const id = insert(first.db, first.note.id, 1);
    first.store.resolve({ conflict: id, choice: "mine", author: "person" });
    expect(first.store.read(first.note.id)!.text).toBe("first\r\nmine\r\nlast\r\n");
    first.db.close(); first.store.close();
    const second = setup("first\r\nlast\r\n");
    const deleted = insert(second.db, second.note.id, 1, "", "mine", "crow");
    second.store.resolve({ conflict: deleted, choice: "mine", author: "person" });
    expect(second.store.read(second.note.id)!.text).toBe("first\r\nmine ^crow\r\nlast\r\n");
    second.db.close(); second.store.close();
});

test("unrelated insertion maps anchor and restore retains history", () => {
    const { store, note, db } = setup();
    const id = insert(db, note.id, 1);
    store.save({ id: note.id, baseRev: 1, text: "new\nfirst\nkept\nlast", author: "person" });
    store.resolve({ conflict: id, choice: "mine", author: "person" });
    expect(store.read(note.id)!.text).toBe("new\nfirst\nmine\nlast");
    expect(store.restore({ id: note.id, rev: 1, author: "person" })).toEqual({ rev: 4 });
    expect(store.revision(note.id, 3)).toBe("new\nfirst\nmine\nlast");
    expect(store.revision(note.id, 4)).toBe(note.text);
    db.close(); store.close();
});

test("resolving conflicts updates backlinks and deleted targets", () => {
    const source = setup();
    const target = source.store.create({ title: "Treasure", text: "Gold ^abc123", author: "person" });
    const added = insert(source.db, source.note.id, 1, "kept", "[[Treasure#^abc123]]");
    expect(source.store.backlinks(target.id).backlinks).toHaveLength(0);
    source.store.resolve({ conflict: added, choice: "mine", author: "person" });
    expect(source.store.backlinks(target.id).backlinks).toMatchObject([{ id: source.note.id, paragraph: 1 }]);
    source.db.close(); source.store.close();

    const destination = setup("first\nkept ^abc123\nlast");
    const reference = destination.store.create({ title: "Log", text: "[[Crow#^abc123]]", author: "person" });
    const deleted = insert(destination.db, destination.note.id, 1, "kept ^abc123", "replacement");
    destination.store.resolve({ conflict: deleted, choice: "mine", author: "person" });
    expect(destination.store.resolveLink("Crow", "abc123")).toMatchObject({ status: "deleted", rev: 2 });
    expect(destination.store.backlinks(destination.note.id).backlinks).toMatchObject([{ id: reference.id }]);
    expect(destination.store.brokenLinks(destination.note.id).broken_links).toMatchObject([{ fromDoc: reference.id, toDoc: destination.note.id }]);
    destination.db.close(); destination.store.close();
});

test("failed conflict state update rolls back revision and backlinks", () => {
    const { store, note, db } = setup();
    const target = store.create({ title: "Treasure", text: "Gold ^abc123", author: "person" });
    const id = insert(db, note.id, 1, "kept", "[[Treasure#^abc123]]");
    db.exec("CREATE TRIGGER fail_resolution BEFORE UPDATE ON conflicts BEGIN SELECT RAISE(ABORT, 'refused'); END");
    expect(() => store.resolve({ conflict: id, choice: "mine", author: "person" })).toThrow();
    expect(store.read(note.id)!.headRev).toBe(1);
    expect(store.read(note.id)!.text).toBe(note.text);
    expect(store.backlinks(target.id).backlinks).toHaveLength(0);
    expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(1);
    db.close(); store.close();
});

test("history pages at the cap", () => {
    const { store, note, db } = setup();
    for (let rev = 1; rev <= 105; rev++) {
        store.save({ id: note.id, baseRev: rev, text: `crow ${rev}`, author: "person" });
    }
    const first = store.history(note.id, { limit: 1000 });
    expect(first.revisions).toHaveLength(50);
    const second = store.history(note.id, { before: first.nextBefore! });
    expect(second.revisions).toHaveLength(50);
    expect(store.history(note.id, { before: second.nextBefore! }).revisions).toHaveLength(6);
    db.close(); store.close();
});

test("@core migrates versions zero and one and preserves existing rows", () => {
    const { store, note, db, path } = setup();
    expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(NOTES_SCHEMA_VERSION);
    const columns = db.query<{ name: string }, []>("PRAGMA table_info(conflicts)").all().map((column) => column.name);
    expect(columns).toContain("at");
    expect(columns).toContain("block_id");
    const id = insert(db, note.id, 1);
    db.exec(`DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state;
        DROP TABLE links; DROP TABLE image_items; ALTER TABLE documents DROP COLUMN source_path;
        ALTER TABLE documents DROP COLUMN image_version; ALTER TABLE conflicts DROP COLUMN at;
        ALTER TABLE conflicts DROP COLUMN block_id; PRAGMA user_version = 1`);
    db.close(); store.close();
    const reopened = NotesStore.open(path);
    try {
        expect(reopened.read(note.id)).toMatchObject({ headRev: 1, text: note.text });
        expect(reopened.conflicts(note.id, { state: "open" }).conflicts).toMatchObject([
            { id, at: null, blockId: null, kept: "kept", mine: "mine" },
        ]);
    } finally {
        reopened.close();
    }
    const current = new Database(path);
    try {
        expect(current.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(NOTES_SCHEMA_VERSION);
    } finally {
        current.close();
    }
    const again = NotesStore.open(path);
    try {
        expect(again.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(1);
    } finally {
        again.close();
    }
});

test("@core a failed migration rolls back its earlier schema step", () => {
    const { store, note, db, path } = setup();
    const id = insert(db, note.id, 1);
    db.exec(`DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state;
        DROP TABLE links; DROP TABLE image_items; ALTER TABLE documents DROP COLUMN source_path;
        ALTER TABLE documents DROP COLUMN image_version; ALTER TABLE conflicts DROP COLUMN at; PRAGMA user_version = 1`);
    db.close(); store.close();
    expect(() => NotesStore.open(path)).toThrow("duplicate column name: block_id");
    const current = new Database(path);
    try {
        expect(current.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(1);
        const columns = current.query<{ name: string }, []>("PRAGMA table_info(conflicts)").all().map((column) => column.name);
        expect(columns).not.toContain("at");
        expect(columns).toContain("block_id");
        expect(current.query<{ id: number }, []>("SELECT id FROM conflicts").get()?.id).toBe(id);
    } finally {
        current.close();
    }
});

test("@core resolved paging is capped and open conflicts all load", () => {
    const { store, note, db } = setup();
    for (let i = 0; i < 105; i++) insert(db, note.id, 1);
    expect(store.conflicts(note.id, { state: "open", limit: 1 }).conflicts).toHaveLength(105);
    db.query("UPDATE conflicts SET state = 'theirs'").run();
    const first = store.conflicts(note.id, { state: "resolved", limit: 1000 });
    expect(first.conflicts).toHaveLength(50);
    const second = store.conflicts(note.id, { state: "resolved", before: first.nextBefore! });
    expect(second.conflicts).toHaveLength(50);
    expect(store.conflicts(note.id, { state: "resolved", before: second.nextBefore! }).conflicts).toHaveLength(5);
    db.close(); store.close();
});


test("unchanged writing choices close without a revision, and deleted notes cannot resolve", () => {
    for (const choice of ["mine", "suggested", "edited"] as const) {
        const { store, note, db } = setup();
        const id = insert(db, note.id, 1, "kept", "kept");
        db.query("UPDATE conflicts SET suggested = 'kept' WHERE id = ?").run(id);
        expect(store.resolve({ conflict: id, choice, text: "kept", author: "person" })).toEqual({ rev: 1 });
        expect(store.history(note.id).revisions).toHaveLength(1);
        expect(store.conflicts(note.id, { state: "resolved" }).conflicts[0]?.state).toBe(choice);
        db.close(); store.close();
    }
    const { store, note, db } = setup();
    const id = insert(db, note.id, 1);
    store.delete(note.id);
    expect(() => store.resolve({ conflict: id, choice: "theirs", author: "person" })).toThrow("note not found");
    expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(1);
    db.close(); store.close();
});

test("restore refuses open conflicts without changing history", () => {
    const { store, note, db } = setup();
    const id = insert(db, note.id, 1);
    expect(() => store.restore({ id: note.id, rev: 1, author: "person" })).toThrow("Resolve open conflicts before restoring this note.");
    expect(store.read(note.id)?.headRev).toBe(1);
    store.resolve({ conflict: id, choice: "theirs", author: "person" });
    expect(store.restore({ id: note.id, rev: 1, author: "person" })).toEqual({ rev: 2 });
    db.close(); store.close();
});

test("merge anchors after blank lines survive reopening and keep the head author", () => {
    for (const [headAuthor, lateAuthor] of [["person", "agent:crow"], ["agent:crow", "person"]]) {
        const { store, note, db, path } = setup("start\n\n\nbase ^crow\nend");
        store.save({ id: note.id, baseRev: 1, text: "start\n\n\nhead ^crow\nend", author: headAuthor! });
        const result = store.save({ id: note.id, baseRev: 1, text: "start\n\n\nmine ^crow\nend", author: lateAuthor! });
        expect(result.conflicts).toMatchObject([{ at: 3, author: lateAuthor, keptAuthor: headAuthor }]);
        const id = result.conflicts[0]!.id;
        db.close(); store.close();
        const reopened = NotesStore.open(path);
        try {
            expect(reopened.conflicts(note.id, { state: "open" }).conflicts[0]).toMatchObject({ at: 3, keptAuthor: headAuthor });
            reopened.resolve({ conflict: id, choice: "mine", author: "person" });
            expect(reopened.read(note.id)?.text).toBe("start\n\n\nmine ^crow\nend");
        } finally { reopened.close(); }
    }
});
