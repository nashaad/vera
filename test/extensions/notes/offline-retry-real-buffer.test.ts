import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { singleTextChange, textFingerprint } from "../../../extensions/notes/save-change.ts";

test("@core unanswered predecessor and overlapping remote edit remain durable", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-real-retry-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    try {
        const note = store.create({ title: "Note", text: "crow sails toward island", author: "person" });
        const first = "crow sails toward island safely";
        const later = "crow sails toward lagoon safely";
        store.save({ id: note.id, baseRev: note.headRev, text: first, editor: { id: "editor", seq: 1 }, author: "person" });
        const head = store.read(note.id)!;
        store.save({ id: note.id, baseRev: head.headRev, text: "crow sails toward harbor safely", author: "other" });
        store.save({ id: note.id, baseRev: note.headRev, base: textFingerprint(note.text), change: singleTextChange(note.text, later), inFlight: { seq: 1, change: singleTextChange(note.text, first) }, editor: { id: "editor", seq: 2 }, author: "person" });
        const disk = NotesStore.open(path);
        try {
            const conflicts = disk.conflicts(note.id, { state: "open" }).conflicts;
            const durable = [disk.read(note.id)!.text, ...conflicts.flatMap(row => [row.mine, row.kept])].join("\n");
            expect(durable).toContain("harbor");
            expect(durable).toContain("lagoon");
        } finally { disk.close(); }
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
