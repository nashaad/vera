import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConflictChangedError, ConflictUnanchoredError, NotesStore } from "../../../extensions/notes/store.ts";

function setup() {
    const dir = mkdtempSync(join(tmpdir(), "notes-draft-preservation-"));
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    const note = store.create({ title: "Crow", text: "start\nkept one\nbetween\nkept two\nend", author: "person" });
    const db = new Database(path);
    const insert = (at: number) => Number(db.query(`INSERT INTO conflicts
        (doc, rev, at, kept, base, mine, suggested, author, state, created_at)
        VALUES (?, 1, ?, ?, 'base', ?, 'suggestion', 'person', 'open', 1)`)
        .run(note.id, at, at === 1 ? "kept one" : "kept two", `draft ${at}`).lastInsertRowid);
    const first = insert(1);
    const second = insert(3);
    return { dir, path, store, note, db, first, second };
}

test("@core changed and unplaceable conflict drafts persist without changing metadata or choices", () => {
    for (const unplaceable of [false, true]) {
        const x = setup();
        try {
            if (unplaceable) x.db.query("UPDATE conflicts SET at = NULL WHERE id = ?").run(x.first);
            const changed = x.note.text.replace("kept one", "changed one");
            x.store.save({ id: x.note.id, baseRev: 1, text: changed, author: "person" });
            const before = x.db.query("SELECT * FROM conflicts WHERE id = ?").get(x.first) as Record<string, unknown>;
            const result = x.store.save({ id: x.note.id, baseRev: 2, text: changed, author: "person", conflictUpdates: [{ id: x.first, mine: "new draft" }] });
            expect(result.rejected_conflict_updates ?? []).toEqual([]);
            expect(x.db.query("SELECT * FROM conflicts WHERE id = ?").get(x.first)).toEqual({ ...before, mine: "new draft" });
            x.db.close(); x.store.close();
            const reopened = NotesStore.open(x.path);
            try {
                expect(reopened.read(x.note.id)?.text).toBe(changed);
                expect(reopened.conflicts(x.note.id, { state: "open" }).conflicts.find((row) => row.id === x.first)?.mine).toBe("new draft");
                for (const choice of ["mine", "suggested", "edited"] as const) {
                    expect(() => reopened.resolve({ conflict: x.first, choice, text: "edit", author: "person" }))
                        .toThrow(unplaceable ? ConflictUnanchoredError : ConflictChangedError);
                }
                expect(reopened.resolve({ conflict: x.first, choice: "theirs", author: "person" })).toEqual({});
            } finally { reopened.close(); }
        } finally { rmSync(x.dir, { recursive: true, force: true }); }
    }
});

test("@core touched deletion gaps retain the draft without moving the anchor", () => {
    const x = setup();
    try {
        x.db.query("UPDATE conflicts SET at = 2, kept = '' WHERE id = ?").run(x.first);
        const before = x.db.query("SELECT * FROM conflicts WHERE id = ?").get(x.first) as Record<string, unknown>;
        const text = x.note.text.replace("between", "new\nbetween");
        const result = x.store.save({ id: x.note.id, baseRev: 1, text, author: "person", conflictUpdates: [{ id: x.first, mine: "gap draft" }] });
        expect(result.rejected_conflict_updates ?? []).toEqual([]);
        expect(x.db.query("SELECT * FROM conflicts WHERE id = ?").get(x.first)).toEqual({ ...before, mine: "gap draft" });
    } finally { x.db.close(); x.store.close(); rmSync(x.dir, { recursive: true, force: true }); }
});

test("@core refused folds preserve other rows and save only a transmitted combined draft", () => {
    for (const mode of ["changed", "unplaceable", "overlap"] as const) {
        for (const deferMine of [false, true]) {
            const x = setup();
            try {
                if (mode === "unplaceable") x.db.query("UPDATE conflicts SET at = NULL WHERE id = ?").run(x.second);
                if (mode === "overlap") x.db.query("UPDATE conflicts SET at = 1, kept = 'kept one' WHERE id = ?").run(x.second);
                const text = mode === "changed" ? x.note.text.replace("kept two", "changed two") : x.note.text;
                const beforeFirst = x.db.query("SELECT * FROM conflicts WHERE id = ?").get(x.first) as Record<string, unknown>;
                const beforeSecond = x.db.query("SELECT * FROM conflicts WHERE id = ?").get(x.second);
                const result = x.store.save({ id: x.note.id, baseRev: 1, text, author: "person", conflictUpdates: [
                    { id: x.first, mine: "combined draft", foldIds: [x.second], deferMine },
                ] });
                expect(result.rejected_conflict_updates).toEqual([x.first]);
                expect(x.db.query("SELECT * FROM conflicts WHERE id = ?").get(x.first)).toEqual({ ...beforeFirst, mine: deferMine ? beforeFirst.mine : "combined draft" });
                expect(x.db.query("SELECT * FROM conflicts WHERE id = ?").get(x.second)).toEqual(beforeSecond);
                x.db.close(); x.store.close();
                const reopened = NotesStore.open(x.path);
                try {
                    expect(reopened.conflicts(x.note.id, { state: "open" }).conflicts).toHaveLength(2);
                    expect(reopened.conflicts(x.note.id, { state: "open" }).conflicts.find((row) => row.id === x.first)?.mine).toBe(deferMine ? "draft 1" : "combined draft");
                } finally { reopened.close(); }
            } finally { rmSync(x.dir, { recursive: true, force: true }); }
        }
    }
});

test("@core missing and resolved primary rows reject drafts and limits remain enforced", () => {
    const x = setup();
    try {
        x.store.resolve({ conflict: x.first, choice: "theirs", author: "person" });
        for (const id of [x.first, 999999]) {
            const result = x.store.save({ id: x.note.id, baseRev: 1, text: x.note.text, author: "person", conflictUpdates: [{ id, mine: "draft" }] });
            expect(result.rejected_conflict_updates).toEqual([id]);
        }
        expect(() => x.store.save({ id: x.note.id, baseRev: 1, text: x.note.text, author: "person", conflictUpdates: [{ id: x.second, mine: "é".repeat(524289) }] })).toThrow();
        expect(x.store.conflicts(x.note.id, { state: "open" }).conflicts[0]?.mine).toBe("draft 3");
    } finally { x.db.close(); x.store.close(); rmSync(x.dir, { recursive: true, force: true }); }
});
