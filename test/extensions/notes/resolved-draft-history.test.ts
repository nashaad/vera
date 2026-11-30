import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("History contains revisions, not a draft kept only in a resolved conflict", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-resolved-history-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    let id = "";
    try {
        const note = store.create({ title: "Chart", text: "Original crow\n", author: "person" });
        id = note.id;
        store.save({ id, baseRev: note.headRev, text: "Kept crow\n", author: "person" });
        const stale = store.save({ id, baseRev: note.headRev, text: "Draft crow\n", author: "person" });
        expect(stale.conflicts).toHaveLength(1);
        expect(store.resolve({ conflict: stale.conflicts[0]!.id, choice: "theirs", author: "person" })).toEqual({});
    } finally {
        store.close();
    }
    const reopened = NotesStore.open(path);
    try {
        const rows = reopened.conflicts(id, { state: "resolved" }).conflicts;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ state: "theirs" });
        expect(rows[0]!.mine).toContain("Draft crow");
        expect(reopened.conflicts(id, { state: "open" }).conflicts).toHaveLength(0);
        const revisions = reopened.history(id).revisions.map(row => reopened.revision(id, row.rev));
        expect(revisions.some(text => text.includes("Original crow"))).toBe(true);
        expect(revisions.some(text => text.includes("Draft crow"))).toBe(false);
        expect(reopened.read(id)!.text).toBe("Kept crow\n");
    } finally {
        reopened.close();
        rmSync(root, { recursive: true, force: true });
    }
});
