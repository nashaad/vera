import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("@core joining conflict groups resolves all descendants without reopening them on later saves", () => {
    for (const choice of ["theirs", "mine", "suggested", "edited"] as const) {
        const dir = mkdtempSync(join(tmpdir(), "notes-joined-descendants-"));
        const path = join(dir, "notes.db");
        let store = NotesStore.open(path);
        const db = new Database(path);
        try {
            const text = "start\nkept one\ngap one\nkept two\nmiddle\nkept three\ngap two\nkept four\nend";
            const note = store.create({ title: "Crow", text, author: "person" });
            const insert = (at: number, kept: string, base: string) => Number(db.query(`INSERT INTO conflicts
                (doc, rev, at, kept, base, mine, author, state, created_at)
                VALUES (?, 1, ?, ?, ?, 'draft', 'person', 'open', 1)`)
                .run(note.id, at, kept, base).lastInsertRowid);
            const ids = [insert(1, "kept one", "base one"), insert(3, "kept two", "base two"),
                insert(5, "kept three", "base three"), insert(7, "kept four", "base four")];
            const [first, second, third, fourth] = ids as [number, number, number, number];
            const save = (updates: { id: number; mine: string; foldIds: number[] }[]) =>
                store.save({ id: note.id, baseRev: 1, text, author: "person", conflictUpdates: updates });
            save([
                { id: first, mine: "base one\ngap one\nbase two", foldIds: [second] },
                { id: third, mine: "base three\ngap two\nbase four", foldIds: [fourth] },
            ]);
            save([{ id: first, mine: "base one\ngap one\nbase two\nmiddle\nbase three\ngap two\nbase four", foldIds: [third] }]);
            expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(1);
            expect(store.conflicts(note.id, { state: "open" }).conflicts[0]).toMatchObject({
                id: first,
                kept: "kept one\ngap one\nkept two\nmiddle\nkept three\ngap two\nkept four",
                base: "base one\ngap one\nbase two\nmiddle\nbase three\ngap two\nbase four",
            });
            const rows = () => db.query<{ id: number; state: string; folded_into: number | null }, [string]>(
                "SELECT id, state, folded_into FROM conflicts WHERE doc = ? ORDER BY id",
            ).all(note.id);
            expect(rows()).toEqual(ids.map((id, index) => ({ id, state: index === 0 ? "open" : "folded", folded_into: index === 0 ? null : first })));
            for (const id of [second, third, fourth]) {
                expect(() => store.resolve({ conflict: id, choice: "theirs", author: "person" })).toThrow();
            }
            store.resolve({ conflict: first, choice, text: "edited", author: "person" });
            const resolved = ids.map((id, index) => ({ id, state: choice, folded_into: index === 0 ? null : first }));
            expect(rows()).toEqual(resolved);
            let current = store.read(note.id)!;
            store.save({ id: note.id, baseRev: current.headRev, text: current.text + "\nlater", author: "person" });
            store.close();
            store = NotesStore.open(path);
            current = store.read(note.id)!;
            store.save({ id: note.id, baseRev: current.headRev, text: current.text, author: "person" });
            expect(rows()).toEqual(resolved);
            expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
            expect(store.conflicts(note.id, { state: "resolved" }).conflicts.map((row) => row.id)).toEqual([first]);
        } finally {
            db.close();
            store.close();
            rmSync(dir, { recursive: true, force: true });
        }
    }
});
