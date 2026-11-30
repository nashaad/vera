import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { applyTextChange, singleTextChange, textFingerprint } from "../../../extensions/notes/save-change.ts";

function withStore(run: (store: NotesStore) => void): void {
    const root = mkdtempSync(join(tmpdir(), "notes-save-change-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try { run(store); } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}

test("change helpers use UTF-16 and validate bounds", () => {
    const before = "a😀z";
    const after = "a😀 word z";
    expect(applyTextChange(before, singleTextChange(before, after))).toBe(after);
    expect(textFingerprint("")).toEqual({ length: 0, hash: "811c9dc5" });
    expect(textFingerprint(before).length).toBe(4);
    expect(() => applyTextChange(before, { from: 0, to: 5, insert: "" })).toThrow();
});

test("@core stale change merges and mismatched base is refused", () => withStore((store) => {
    const note = store.create({ title: "Note", text: "one\n\ntwo\n", author: "person" });
    store.save({ id: note.id, baseRev: 1, text: "ONE\n\ntwo\n", author: "other" });
    const text = "one\n\ntwo changed\n";
    store.save({ id: note.id, baseRev: 1, change: singleTextChange(note.text, text), base: textFingerprint(note.text), author: "person" });
    expect(store.read(note.id)!.text).toBe("ONE\n\ntwo changed\n");
    expect(() => store.save({ id: note.id, baseRev: 1, change: singleTextChange(note.text, text), base: textFingerprint("wrong"), author: "person" })).toThrow("base text mismatch");
}));

test("@core landed and unlanded predecessors preserve the latest text", () => withStore((store) => {
    for (const landed of [true, false]) {
        const note = store.create({ title: "Note", text: "start", author: "person" });
        const t1 = "start first";
        const t2 = "start first second";
        const editor = { id: note.id, seq: 1 };
        if (landed) store.save({ id: note.id, baseRev: 1, text: t1, author: "person", editor });
        store.save({ id: note.id, baseRev: 1, change: singleTextChange(note.text, t2), base: textFingerprint(note.text), inFlight: { seq: 1, change: singleTextChange(note.text, t1) }, editor: { ...editor, seq: 2 }, author: "person" });
        expect(store.read(note.id)!.text).toBe(t2);
        expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
        expect(() => store.save({ id: note.id, baseRev: 1, text: t1, author: "person", editor })).toThrow("superseded");
    }
}));

test("@core an in-flight sequence below the latest landed sequence uses its text as the merge base", () => withStore((store) => {
    const note = store.create({ title: "Note", text: "start", author: "person" });
    const t1 = "start first";
    const t2 = "start first second";
    store.save({ id: note.id, baseRev: 1, text: t1, author: "person", editor: { id: "editor", seq: 2 } });
    store.save({
        id: note.id, baseRev: 1, change: singleTextChange(note.text, t2), base: textFingerprint(note.text),
        inFlight: { seq: 1, change: singleTextChange(note.text, t1) }, editor: { id: "editor", seq: 3 }, author: "person",
    });
    expect(store.read(note.id)!.text).toBe(t2);
    expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
}));

test("@core a predecessor conflict retains all words through a subsequent save", () => withStore((store) => {
    const note = store.create({ title: "Note", text: "base\n", author: "person" });
    store.save({ id: note.id, baseRev: 1, text: "other\n", author: "other" });
    const t1 = "first\n";
    const t2 = "first second\n";
    store.save({ id: note.id, baseRev: 1, text: t1, author: "person", editor: { id: "editor", seq: 1 } });
    store.save({ id: note.id, baseRev: 1, change: singleTextChange(note.text, t2), base: textFingerprint(note.text), inFlight: { seq: 1, change: singleTextChange(note.text, t1) }, editor: { id: "editor", seq: 2 }, author: "person" });
    const retained = [store.read(note.id)!.text, ...store.conflicts(note.id, { state: "open" }).conflicts.flatMap((conflict) => [conflict.mine, conflict.kept])].join(" ");
    for (const word of ["other", "first", "second"]) expect(retained).toContain(word);
}));

test("@core multiple unanswered predecessors retain words in text or conflicts", () => withStore((store) => {
    const note = store.create({ title: "Note", text: "base\n", author: "person" });
    const t1 = "first\n";
    const t2 = "first second\n";
    const t3 = "first second third\n";
    store.save({ id: note.id, baseRev: 1, text: t1, author: "person", editor: { id: "editor", seq: 1 } });
    store.save({ id: note.id, baseRev: 1, change: singleTextChange(note.text, t3), base: textFingerprint(note.text), inFlight: { seq: 2, change: singleTextChange(note.text, t2) }, editor: { id: "editor", seq: 3 }, author: "person" });
    const retained = [store.read(note.id)!.text, ...store.conflicts(note.id, { state: "open" }).conflicts.flatMap((conflict) => [conflict.mine, conflict.kept])].join(" ");
    for (const word of ["first", "second", "third"]) expect(retained).toContain(word);
}));

test("@core editor ledger evicts oldest and expires entries", () => withStore((store) => {
    const note = store.create({ title: "Note", text: "text", author: "person" });
    const save = (id: string) => store.save({ id: note.id, baseRev: 1, text: "text", author: "person", editor: { id, seq: 1 } });
    const original = Date.now;
    let time = 1000;
    Date.now = () => time;
    try {
        for (let i = 0; i < 257; i++) save(String(i));
        expect(() => save("1")).toThrow("superseded");
        save("0");
        time += 120_000;
        save("1");
    } finally { Date.now = original; }
}));
