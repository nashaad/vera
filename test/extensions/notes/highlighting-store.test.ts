import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

test("@core fenced code edits retain exact UTF-8 bytes in the Notes store", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-code-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    let storeClosed = false;
    try {
        const initial = "# Crow\n\n```ts\n\n```\n";
        const note = store.create({ title: "Chart", text: initial, author: "person" });
        const insert = "\tconst crow = 'café 🐦';";
        const position = initial.indexOf("\n\n```", initial.indexOf("```ts")) + 1;
        const expected = initial.slice(0, position) + insert + initial.slice(position);
        store.save({ id: note.id, baseRev: note.headRev, text: expected, author: "person" });
        expect(Buffer.from(store.read(note.id)!.text)).toEqual(Buffer.from(expected));
        store.close();
        storeClosed = true;
        const reopened = NotesStore.open(path);
        try {
            expect(Buffer.from(reopened.read(note.id)!.text)).toEqual(Buffer.from(expected));
        } finally {
            reopened.close();
        }
    } finally {
        if (!storeClosed) store.close();
        rmSync(root, { recursive: true, force: true });
    }
});
