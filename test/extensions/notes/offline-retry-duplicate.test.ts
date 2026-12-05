import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("@core duplicate retry and later overlapping edit preserve remote and local text", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-duplicate-retry-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try {
        const note = store.create({ title: "Note", text: "crow sails toward island", author: "person" });
        const first = "crow sails toward island safely";
        const later = "crow sails toward lagoon safely";
        const request = { id: note.id, baseRev: note.headRev, text: first, author: "person" };
        store.save(request);
        const head = store.read(note.id)!;
        store.save({ id: note.id, baseRev: head.headRev, text: "crow sails toward harbor safely", author: "other" });
        store.save(request);
        store.save({ id: note.id, baseRev: head.headRev, text: later, author: "person" });
        const conflicts = store.conflicts(note.id, { state: "open" }).conflicts;
        const durable = [store.read(note.id)!.text, ...conflicts.flatMap(conflict => [conflict.mine, conflict.kept])].join("\n");
        expect(durable).toContain("lagoon");
        expect(durable).toContain("harbor");
        expect(conflicts.length).toBeGreaterThan(0);
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
