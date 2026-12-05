import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

for (const landed of [false, true]) {
    test(`@core file-backed save retains later text ${landed ? "after replaying an already saved draft" : "after saving the preceding draft"}`, () => {
        const root = mkdtempSync(join(tmpdir(), "notes-timeout-"));
        const path = join(root, "notes.db");
        const store = NotesStore.open(path);
        try {
            const note = store.create({ title: "Note", text: "crow", author: "person" });
            const first = "crow sails";
            if (landed) store.save({ id: note.id, baseRev: note.headRev, text: first, author: "person" });
            store.save({ id: note.id, baseRev: note.headRev, text: first, author: "person" });
            const head = store.read(note.id)!;
            store.save({ id: note.id, baseRev: head.headRev, text: "crow sails north", author: "person" });
            const disk = NotesStore.open(path);
            try {
                expect(disk.read(note.id)!.text).toBe("crow sails north");
                expect(disk.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
            } finally { disk.close(); }
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });
}
