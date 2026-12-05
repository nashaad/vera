import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("@core saves later words after store restart", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-restart-"));
    const path = join(root, "notes.db");
    let store = NotesStore.open(path);
    try {
        const note = store.create({ title: "Crow", text: "crow", author: "person" });
        const committed = "crow sails north";
        const later = "crow sails north toward harbor";
        store.save({ id: note.id, baseRev: note.headRev, text: committed, editor: { id: "editor", seq: 1 }, author: "person" });
        store.close();
        store = NotesStore.open(path);
        expect(store.read(note.id)!.text).toBe(committed);
        store.save({ id: note.id, baseRev: store.read(note.id)!.headRev, text: later, editor: { id: "editor", seq: 2 }, author: "person" });
        expect(store.read(note.id)!.text).toBe(later);
        expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
