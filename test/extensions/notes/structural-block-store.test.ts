import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore, ParagraphChangedError } from "../../../extensions/notes/store.ts";

for (const [name, body, selected] of [
    ["fence", "```ts\nconst treasure = 1;\n```", 2],
    ["table", "| item | count |\n| --- | --- |\n| gold | 2 |", 2],
    ["quote", "> first\n> second", 1],
    ["callout", "> [!NOTE]\n> treasure", 1],
] as const) {
    for (const newline of ["\n", "\r\n"]) {
        test(`${name} assignment, reuse, resolution and restoration with ${newline === "\n" ? "LF" : "CRLF"}`, () => {
            const dir = mkdtempSync(join(tmpdir(), "notes-structural-"));
            const store = NotesStore.open(join(dir, "notes.db"));
            try {
                const content = body.replaceAll("\n", newline);
                const original = `before${newline}${newline}${content}${newline}${newline}after${newline}`;
                const note = store.create({ title: "Crow", text: original, author: "person" });
                const assigned = store.blockId({ id: note.id, baseRev: 1, paragraph: selected + 2, author: "person" });
                const marked = `before${newline}${newline}${content}${newline}${newline}^${assigned.blockId}${newline}${newline}after${newline}`;
                expect(store.read(note.id)?.text).toBe(marked);
                expect(store.blockId({ id: note.id, baseRev: 1, paragraph: 2, author: "person" }).blockId).toBe(assigned.blockId);
                expect(store.blockId({ id: note.id, baseRev: assigned.rev, paragraph: selected + 4, author: "person" }).blockId).toBe(assigned.blockId);
                expect(store.resolveLink("Crow", assigned.blockId)).toMatchObject({ status: "resolved", line: 2, paragraph: `${content}${newline}${newline}^${assigned.blockId}` });
                store.create({ title: "Map", text: `[[Crow#^${assigned.blockId}]]`, author: "person" });
                store.save({ id: note.id, baseRev: assigned.rev, text: `before${newline}${newline}after${newline}`, author: "person" });
                expect(store.resolveLink("Crow", assigned.blockId).status).toBe("deleted");
                store.restoreBlock({ id: note.id, blockId: assigned.blockId, author: "person" });
                expect(store.read(note.id)?.text).toBe(marked);
                expect(() => store.restoreBlock({ id: note.id, blockId: assigned.blockId, author: "person" })).toThrow();
            } finally {
                store.close();
                rmSync(dir, { recursive: true, force: true });
            }
        });
    }
}

test("list items get inline IDs and an existing whole-list ID resolves and restores", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-list-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        const note = store.create({ title: "Crow", text: "before\n\n- first\n  - nested\n- last\n\n^whole\n\nafter\n", author: "person" });
        const first = store.blockId({ id: note.id, baseRev: 1, paragraph: 2, author: "person" });
        const nested = store.blockId({ id: note.id, baseRev: 1, paragraph: 3, author: "person" });
        expect(store.blockId({ id: note.id, baseRev: 1, paragraph: 2, author: "person" }).blockId).toBe(first.blockId);
        expect(store.read(note.id)?.text).toContain(`- first ^${first.blockId}\n  - nested ^${nested.blockId}\n- last`);
        expect(store.resolveLink("Crow", "whole")).toMatchObject({ status: "resolved", line: 2, paragraph: `- first ^${first.blockId}\n  - nested ^${nested.blockId}\n- last\n\n^whole` });
        store.create({ title: "Map", text: "[[Crow#^whole]]", author: "person" });
        store.save({ id: note.id, baseRev: nested.rev, text: "before\n\nafter\n", author: "person" });
        store.restoreBlock({ id: note.id, blockId: "whole", author: "person" });
        expect(store.read(note.id)?.text).toBe(`before\n\n- first ^${first.blockId}\n  - nested ^${nested.blockId}\n- last\n\n^whole\n\nafter\n`);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a multiline list item receives and restores one inline ID", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-item-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        const note = store.create({ title: "Crow", text: "- first\n  continuation\n- second\n", author: "person" });
        const assigned = store.blockId({ id: note.id, baseRev: 1, paragraph: 1, author: "person" });
        expect(store.read(note.id)?.text).toBe(`- first ^${assigned.blockId}\n  continuation\n- second\n`);
        expect(store.blockId({ id: note.id, baseRev: assigned.rev, paragraph: 0, author: "person" }).blockId).toBe(assigned.blockId);
        store.create({ title: "Map", text: `[[Crow#^${assigned.blockId}]]`, author: "person" });
        store.save({ id: note.id, baseRev: assigned.rev, text: "- second\n", author: "person" });
        store.restoreBlock({ id: note.id, blockId: assigned.blockId, author: "person" });
        expect(store.read(note.id)?.text).toBe(`- first ^${assigned.blockId}\n  continuation\n\n- second\n`);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("stale duplicate paragraphs use context and ambiguous mappings are refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-mapping-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        const note = store.create({ title: "Crow", text: "start\nrepeat\nmiddle\nrepeat\nend\n", author: "person" });
        store.save({ id: note.id, baseRev: 1, text: "new\nstart\nrepeat\nmiddle\nrepeat\nend\n", author: "person" });
        const result = store.blockId({ id: note.id, baseRev: 1, paragraph: 3, author: "person" });
        expect(store.read(note.id)?.text).toBe(`new\nstart\nrepeat\nmiddle\nrepeat ^${result.blockId}\nend\n`);
        const other = store.create({ title: "Other", text: "repeat\nrepeat\n", author: "person" });
        store.save({ id: other.id, baseRev: 1, text: "repeat\n", author: "person" });
        expect(() => store.blockId({ id: other.id, baseRev: 1, paragraph: 0, author: "person" })).toThrow(ParagraphChangedError);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
