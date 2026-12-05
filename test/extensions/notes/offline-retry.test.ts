import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { singleTextChange, textFingerprint } from "../../../extensions/notes/save-change.ts";

for (const landed of [false, true]) for (const reverted of [false, true]) {
    test(`@core store retains ${reverted ? "reverted" : "new"} text when unanswered predecessor ${landed ? "landed" : "did not land"}`, () => {
        const root = mkdtempSync(join(tmpdir(), "notes-offline-"));
        const store = NotesStore.open(join(root, "notes.db"));
        try {
            const note = store.create({ title: "Note", text: "crow", author: "person" });
            const first = "crow sails";
            if (landed) store.save({ id: note.id, baseRev: note.headRev, text: first, editor: { id: "editor", seq: 1 }, author: "person" });
            store.save({ id: note.id, baseRev: note.headRev, base: textFingerprint(note.text), change: singleTextChange(note.text, first), inFlight: { seq: 1, change: singleTextChange(note.text, first) }, editor: { id: "editor", seq: 2 }, author: "person" });
            const head = store.read(note.id)!;
            const latest = reverted ? "crow" : "crow sails north";
            store.save({ id: note.id, baseRev: head.headRev, text: latest, editor: { id: "editor", seq: 3 }, author: "person" });
            expect(store.read(note.id)!.text).toBe(latest);
            expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
        } finally {
            store.close();
            rmSync(root, { recursive: true, force: true });
        }
    });
}
