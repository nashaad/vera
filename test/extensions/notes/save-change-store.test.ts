import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

function withStore(run: (store: NotesStore) => void): void {
    const root = mkdtempSync(join(tmpdir(), "notes-save-change-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try { run(store); } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}

test("@core stale full-text saves merge independent edits and reject invalid revisions", () => withStore((store) => {
    const note = store.create({ title: "Note", text: "one\n\ntwo\n", author: "person" });
    store.save({ id: note.id, baseRev: 1, text: "ONE\n\ntwo\n", author: "other" });
    const result = store.save({ id: note.id, baseRev: 1, text: "one\n\ntwo changed\n", author: "person" });
    expect(result.merged).toBe(true);
    expect(store.read(note.id)!.text).toBe("ONE\n\ntwo changed\n");
    expect(() => store.save({ id: note.id, baseRev: 99, text: "wrong", author: "person" })).toThrow("invalid base revision");
}));

test("@core overlapping stale saves retain both versions in text or conflicts", () => withStore((store) => {
    const note = store.create({ title: "Note", text: "base\n", author: "person" });
    store.save({ id: note.id, baseRev: 1, text: "other\n", author: "other" });
    const result = store.save({ id: note.id, baseRev: 1, text: "first second\n", author: "person" });
    expect(result.conflicts.length).toBeGreaterThan(0);
    const retained = [store.read(note.id)!.text, ...store.conflicts(note.id, { state: "open" }).conflicts.flatMap((conflict) => [conflict.mine, conflict.kept])].join(" ");
    for (const word of ["other", "first", "second"]) expect(retained).toContain(word);
}));
