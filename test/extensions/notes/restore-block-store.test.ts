import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("restoring a deleted block uses the nearest unique earlier historic neighbour", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-restore-block-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        const note = store.create({ title: "Crow", text: "alpha\nbeta\ntreasure ^gold\ngamma\ndelta\n", author: "person" });
        store.create({ title: "Map", text: "[[Crow#^gold]]", author: "person" });
        store.save({ id: note.id, baseRev: 1, text: "alpha\nbeta\ngamma\ndelta\n", author: "person" });
        store.save({ id: note.id, baseRev: 2, text: "gamma\nalpha\nchanged\ndelta\n", author: "person" });
        const base = store.revision(note.id, 2);
        const restored = store.restoreBlock({ id: note.id, blockId: "gold", baseRev: 2, author: "editor:crow" });
        expect(restored.rev).toBe(4);
        expect(restored.patch).not.toBeNull();
        let position = 0;
        let applied = "";
        for (const change of restored.patch!) {
            applied += base.slice(position, change.from) + change.insert;
            position = change.to;
        }
        applied += base.slice(position);
        expect(applied).toBe(store.read(note.id)!.text);
        expect(store.read(note.id)?.text).toBe("gamma\nalpha\nchanged\ndelta\n\ntreasure ^gold\n");
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
