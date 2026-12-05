import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore, SupersededSaveError } from "../../../extensions/notes/store.ts";
import { singleTextChange, textFingerprint } from "../../../extensions/notes/save-change.ts";

test("@core duplicate retry preserves later and remote edits without a stale conflict", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-duplicate-retry-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const note = store.create({ title: "Note", text: "crow sails toward island", author: "person" });
        const first = "crow sails toward island safely";
        const later = "crow sails toward lagoon safely";
        const request = { id: note.id, baseRev: note.headRev, text: first, editor: { id: "editor", seq: 1 }, author: "person" };
        store.save(request);
        const head = store.read(note.id)!;
        store.save({ id: note.id, baseRev: head.headRev, text: "crow sails toward harbor safely", author: "other" });
        expect(() => store.save(request)).toThrow(SupersededSaveError);
        store.save({ id: note.id, baseRev: note.headRev, base: textFingerprint(note.text), change: singleTextChange(note.text, later), inFlight: { seq: 1, change: singleTextChange(note.text, first) }, editor: { id: "editor", seq: 2 }, author: "person" });
        const conflicts = store.conflicts(note.id, { state: "open" }).conflicts;
        const durable = [store.read(note.id)!.text, ...conflicts.flatMap(conflict => [conflict.mine, conflict.kept])].join("\n");
        expect(durable).toContain("lagoon");
        expect(durable).toContain("harbor");
        expect(conflicts.map(conflict => conflict.mine)).not.toContain(first);
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
