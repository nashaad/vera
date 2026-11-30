import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

for (const [name, newline] of [["LF", "\n"], ["CRLF", "\r\n"]] as const) {
    test(`@core ${name} paragraph and table text survive saves and reopening`, () => {
        const root = mkdtempSync(join(tmpdir(), "vera-notes-table-text-"));
        const path = join(root, "notes.db");
        let store: NotesStore | undefined;
        try {
            store = NotesStore.open(path);
            const text = (paragraph: string, cell: string): string => [
                paragraph,
                "",
                "| Bird | Cargo |",
                "| --- | --- |",
                `| Crow | ${cell}|`,
                "",
                "After  words  ",
                "",
            ].join(newline);
            const original = text("Before  words", "café");
            const spaced = text("Before  words  ", "café  ");
            const later = text("Before  words  again ", "café  black bird ");
            const note = store.create({ title: "Crow's chart", text: original, author: "person", now: 1 });
            expect(store.save({ id: note.id, baseRev: 1, text: spaced, author: "person", now: 2 }))
                .toMatchObject({ rev: 2, merged: false, conflicts: [] });
            store.close();
            store = NotesStore.open(path);
            expect(store.read(note.id)).toMatchObject({ headRev: 2, text: spaced, bytes: Buffer.byteLength(spaced) });
            expect(store.save({ id: note.id, baseRev: 2, text: later, author: "person", now: 3 }))
                .toMatchObject({ rev: 3, merged: false, conflicts: [] });
            store.close();
            store = NotesStore.open(path);
            expect(store.read(note.id)).toMatchObject({ headRev: 3, text: later, bytes: Buffer.byteLength(later) });
            for (const [index, expected] of [original, spaced, later].entries()) {
                expect(Buffer.from(store.revision(note.id, index + 1)!)).toEqual(Buffer.from(expected));
            }
            expect(store.history(note.id).revisions.map(({ rev, baseRev }) => [rev, baseRev]))
                .toEqual([[3, 2], [2, 1], [1, 0]]);
        } finally {
            try {
                store?.close();
            } finally {
                rmSync(root, { recursive: true, force: true });
            }
        }
    });
}
