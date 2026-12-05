import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { singleTextChange, textFingerprint } from "../../../extensions/notes/save-change.ts";

for (const landed of [false, true]) {
    test(`@core file-backed save retains later text when unanswered save ${landed ? "landed" : "did not land"}`, () => {
        const root = mkdtempSync(join(tmpdir(), "notes-timeout-"));
        const path = join(root, "notes.db");
        const store = NotesStore.open(path);
        try {
            const note = store.create({ title: "Note", text: "crow", author: "person" });
            const first = "crow sails";
            if (landed) store.save({ id: note.id, baseRev: note.headRev, text: first, editor: { id: "editor", seq: 1 }, author: "person" });
            store.save({ id: note.id, baseRev: note.headRev, base: textFingerprint(note.text), change: singleTextChange(note.text, first), inFlight: { seq: 1, change: singleTextChange(note.text, first) }, editor: { id: "editor", seq: 2 }, author: "person" });
            const head = store.read(note.id)!;
            store.save({ id: note.id, baseRev: head.headRev, text: "crow sails north", editor: { id: "editor", seq: 3 }, author: "person" });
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
