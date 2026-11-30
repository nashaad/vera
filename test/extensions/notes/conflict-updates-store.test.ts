import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

function setup() {
    const dir = mkdtempSync(join(tmpdir(), "notes-fold-"));
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    const note = store.create({ title: "Crow", text: "start\nkept one\nbetween\nkept two\nend", author: "person" });
    const db = new Database(path);
    const insert = (at: number, kept: string, base: string) => Number(db.query(`INSERT INTO conflicts
        (doc, rev, at, kept, base, mine, author, state, created_at) VALUES (?, 1, ?, ?, ?, 'draft', 'person', 'open', 1)`)
        .run(note.id, at, kept, base).lastInsertRowid);
    const first = insert(1, "kept one", "base one");
    const second = insert(3, "kept two", "base two");
    return { dir, path, store, note, db, first, second };
}

test("@core joined conflicts persist and every resolution closes hidden folded rows", () => {
    for (const choice of ["theirs", "mine", "suggested", "edited"] as const) {
        const x = setup();
        try {
            const result = x.store.save({ id: x.note.id, baseRev: 1, text: x.note.text, author: "person", conflictUpdates: [
                { id: x.first, mine: "base one\nbetween\nbase two", foldIds: [x.second] },
            ] });
            expect(result.rev).toBe(1);
            const open = x.store.conflicts(x.note.id, { state: "open" }).conflicts;
            expect(open).toHaveLength(1);
            expect(open[0]).toMatchObject({ id: x.first, at: 1, kept: "kept one\nbetween\nkept two", base: "base one\nbetween\nbase two", mine: "base one\nbetween\nbase two", suggested: "kept one\nbetween\nkept two" });
            expect(() => x.store.resolve({ conflict: x.second, choice: "theirs", author: "person" })).toThrow();
            expect(x.store.resolve({ conflict: x.first, choice, text: "edited", author: "person" })).toEqual(choice === "theirs" ? {} : { rev: choice === "suggested" ? 1 : 2 });
            expect(x.store.conflicts(x.note.id, { state: "resolved" }).conflicts.map((c) => c.id)).toEqual([x.first]);
            expect(x.db.query<{ state: string; folded_into: number }, [number]>("SELECT state, folded_into FROM conflicts WHERE id = ?").get(x.second)).toEqual({ state: choice, folded_into: x.first });
            const note = x.store.read(x.note.id)!;
            x.store.save({ id: note.id, baseRev: note.headRev, text: note.text, author: "person" });
            expect(x.store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
            x.store.close();
            const reopened = NotesStore.open(x.path);
            expect(reopened.conflicts(note.id, { state: "resolved" }).conflicts).toHaveLength(1);
            reopened.close();
        } finally { x.db.close(); rmSync(x.dir, { recursive: true, force: true }); }
    }
});

test("@core invalid updates roll back text and conflict changes", () => {
    const x = setup();
    try {
        for (const updates of [
            [{ id: x.first, mine: "ok" }, { id: x.second, mine: "bad", foldIds: [x.first] }],
            [{ id: x.first, mine: "x".repeat(1024 * 1024 + 1) }],
            [{ id: 1.5, mine: "x" }],
        ]) {
            expect(() => x.store.save({ id: x.note.id, baseRev: 1, text: "new\n" + x.note.text, author: "person", conflictUpdates: updates })).toThrow();
            expect(x.store.read(x.note.id)).toMatchObject({ headRev: 1, text: x.note.text });
        }
        expect(x.store.conflicts(x.note.id, { state: "open" }).conflicts).toHaveLength(2);
    } finally { x.db.close(); x.store.close(); rmSync(x.dir, { recursive: true, force: true }); }
});

test("@core an intermediate fold retains the stored drafts until the joined draft arrives", () => {
    const x = setup();
    try {
        x.store.save({ id: x.note.id, baseRev: 1, text: x.note.text, author: "person", conflictUpdates: [
            { id: x.first, mine: "not yet", foldIds: [x.second], deferMine: true },
        ] });
        const partial = x.store.conflicts(x.note.id, { state: "open" }).conflicts[0]!;
        expect(partial.mine).toBe("draft\nbetween\ndraft");
        expect(partial.kept).toBe("kept one\nbetween\nkept two");
        x.store.resolve({ conflict: partial.id, choice: "mine", author: "person" });
        expect(x.store.read(x.note.id)!.text).toBe("start\ndraft\nbetween\ndraft\nend");
    } finally { x.db.close(); x.store.close(); rmSync(x.dir, { recursive: true, force: true }); }
});

test("@core an oversized intermediate draft is rejected without blocking text", () => {
    const x = setup();
    try {
        x.db.query("UPDATE conflicts SET mine = ? WHERE id IN (?, ?)").run("x".repeat(600_000), x.first, x.second);
        const text = x.note.text + "\nnew text";
        const result = x.store.save({ id: x.note.id, baseRev: 1, text, author: "person", conflictUpdates: [
            { id: x.first, mine: "", foldIds: [x.second], deferMine: true },
        ] });
        expect(result.rejected_conflict_updates).toEqual([x.first]);
        expect(x.store.read(x.note.id)!.text).toBe(text);
        expect(x.store.conflicts(x.note.id, { state: "open" }).conflicts).toHaveLength(2);
    } finally { x.db.close(); x.store.close(); rmSync(x.dir, { recursive: true, force: true }); }
});

test("@core overlapping fold members are rejected without blocking text", () => {
    const x = setup();
    try {
        x.db.query("UPDATE conflicts SET at = 1, kept = 'kept one' WHERE id = ?").run(x.second);
        const text = x.note.text + "\nnew text";
        const result = x.store.save({ id: x.note.id, baseRev: 1, text, author: "person", conflictUpdates: [
            { id: x.first, mine: "draft", foldIds: [x.second] },
        ] });
        expect(result.rejected_conflict_updates).toEqual([x.first]);
        expect(x.store.read(x.note.id)?.text).toBe(text);
        expect(x.store.conflicts(x.note.id, { state: "open" }).conflicts).toHaveLength(2);
    } finally { x.db.close(); x.store.close(); rmSync(x.dir, { recursive: true, force: true }); }
});

test("@core conflict ownership, state, anchors and aggregate limits are enforced", () => {
    const x = setup();
    try {
        const other = x.store.create({ title: "Other", text: "other", author: "person" });
        const save = (updates: any, text = x.note.text) => x.store.save({ id: x.note.id, baseRev: 1, text, author: "person", conflictUpdates: updates });
        const foreign = Number(x.db.query("INSERT INTO conflicts (doc, rev, at, kept, base, mine, author, state, created_at) VALUES (?, 1, 0, 'other', 'base', 'draft', 'person', 'open', 1)").run(other.id).lastInsertRowid);
        expect(save([{ id: foreign, mine: "x" }]).rejected_conflict_updates).toEqual([foreign]);
        expect(() => save([{ id: x.first, mine: "x", foldIds: Array.from({ length: 50 }, (_, i) => i + 1000) }])).toThrow();
        expect(() => save([{ id: x.first, mine: "é".repeat(524289) }])).toThrow();
        expect(() => save([{ id: x.first, mine: "x", deferMine: true }])).toThrow();
        const changed = "start\nchanged\nbetween\nkept two\nend";
        expect(save([{ id: x.first, mine: "x" }], changed).rejected_conflict_updates).toEqual([x.first]);
        expect(x.store.read(x.note.id)?.text).toBe(changed);
        x.db.query("UPDATE conflicts SET at = NULL WHERE id = ?").run(x.second);
        expect(x.store.save({ id: x.note.id, baseRev: 2, text: changed + "\nnew", author: "person", conflictUpdates: [{ id: x.first, mine: "x", foldIds: [x.second] }] }).rejected_conflict_updates).toEqual([x.first]);
        expect(x.db.query<{ state: string; mine: string }, [number]>("SELECT state, mine FROM conflicts WHERE id = ?").get(x.first)).toEqual({ state: "open", mine: "draft" });
        x.store.resolve({ conflict: x.first, choice: "theirs", author: "person" });
        expect(x.store.save({ id: x.note.id, baseRev: 3, text: changed + "\nnewer", author: "person", conflictUpdates: [{ id: x.first, mine: "x" }] }).rejected_conflict_updates).toEqual([x.first]);
        expect(x.store.read(x.note.id)).toMatchObject({ headRev: 4, text: changed + "\nnewer" });
    } finally { x.db.close(); x.store.close(); rmSync(x.dir, { recursive: true, force: true }); }
});
