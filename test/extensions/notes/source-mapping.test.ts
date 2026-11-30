import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { ConflictBuffer } from "../../../extensions/notes/browser/conflict-buffer.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { mapConflictRange, sourceChangeSet } from "../../../extensions/notes/browser/source-change-set.ts";
import type { NoteMark } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function settle(): Promise<void> {
    for (let index = 0; index < 10; index++) await Promise.resolve();
}

function editor(note: NoteView): EditorView {
    const element = note.element.querySelector<HTMLElement>(".cm-editor");
    const view = element && EditorView.findFromDOM(element);
    if (!view) throw new Error("Expected a Notes editor");
    return view;
}

test("@core source change sets retain raw inserted text and source lengths", () => {
    for (const insert of ["x\r\ny", "\r\n\r\n", "\n", "a\rb", "🚢\r\n\n"]) {
        const changes = sourceChangeSet([{ from: 1, to: 2, insert }], 3);
        let actual = "";
        changes.iterChanges((_from, _to, _fromB, _toB, inserted) => { actual = inserted.toString(); });
        expect(changes.newLength).toBe(2 + insert.length);
        expect(actual).toBe(insert);
    }
});

test("@core remote insertions at either conflict boundary stay outside the range", () => {
    const range = { from: 2, to: 5 };
    const start = sourceChangeSet([{ from: 2, to: 2, insert: "X" }], 8);
    const end = sourceChangeSet([{ from: 5, to: 5, insert: "Y" }], 8);
    const both = sourceChangeSet([{ from: 2, to: 2, insert: "X" }, { from: 5, to: 5, insert: "Y" }], 8);
    expect(mapConflictRange(start, range)).toEqual({ from: 3, to: 6 });
    expect(mapConflictRange(end, range)).toEqual(range);
    expect(mapConflictRange(both, range)).toEqual({ from: 3, to: 6 });
    expect(mapConflictRange(start, { from: 2, to: 2 })).toEqual({ from: 3, to: 3 });
});

for (const separator of ["\n", "\r\n"] as const) {
    const label = separator === "\n" ? "LF" : "CRLF";
    test(`${label} edits before a conflict preserve its range and projection`, () => {
        const buffer = new ConflictBuffer();
        const original = `a${separator}b`;
        const from = 1 + separator.length;
        buffer.replace([{ id: 1, from, to: from + 1, mine: "b", kept: "B", blockId: null }]);
        const insert = `${separator}${separator}`;
        buffer.map([{ from: 0, to: 0, insert }], original);
        const text = insert + original;
        const conflict = buffer.list(text)[0]!;
        expect(conflict.from).toBe(from + insert.length);
        expect(conflict.to).toBe(from + insert.length + 1);
        expect(conflict.mine).toBe("b");
        expect(buffer.project(text)).toBe(`${insert}a${separator}B`);
    });

    test(`${label} reconciliation maps existing conflict text after inserted lines`, () => {
        const buffer = new ConflictBuffer();
        const base = `start${separator}old${separator}end${separator}`;
        const mine = `start${separator}mine${separator}end${separator}`;
        const head = `start${separator}theirs${separator}end${separator}`;
        const first = buffer.prepare(base, mine, head);
        buffer.replace(first.conflicts);
        const merged = buffer.prepare(head, first.text, `new${separator}other${separator}${head}`);
        buffer.replace(merged.conflicts);
        const conflict = buffer.list(merged.text)[0]!;
        expect(merged.text).toBe(`new${separator}other${separator}${mine}`);
        expect(conflict.from).toBe(merged.text.indexOf("mine"));
        expect(conflict.to).toBe(conflict.from + `mine${separator}`.length);
        expect(conflict.mine).toBe(`mine${separator}`);
        expect(conflict.kept).toBe(`theirs${separator}`);
        expect(buffer.project(merged.text)).toBe(`new${separator}other${separator}${head}`);
    });
}

test("CRLF paragraph fallback maps source offsets through inserted lines", async () => {
    const restore = installDOM();
    const initial = "first\r\n\r\nlast";
    const note = new NoteView({} as NotesApi, "note", { title: "Crow", text: initial, rev: 1 }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const view = editor(note);
        view.dispatch({ changes: { from: 0, insert: "\r\n\r\n\r\n" } });
        await note.scrollToParagraph(1);
        expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
    } finally {
        note.destroy();
        restore();
    }
});

test("CRLF source changes place remote marks on the corresponding line", () => {
    const restore = installDOM();
    const initial = "before\r\nZ\r\nlast";
    const note = new NoteView({} as NotesApi, "note", { title: "Crow", text: initial, rev: 1 }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const view = editor(note);
        view.dispatch({ changes: { from: 0, insert: "\r\n\r\n\r\n" } });
        const mark: NoteMark = { start: initial.indexOf("Z"), end: initial.indexOf("Z") + 1, author: "person", rev: 2 };
        (note as unknown as { showMarks(head: string, marks: readonly NoteMark[]): void }).showMarks(initial, [mark]);
        const marked = note.element.querySelectorAll(".notes-remote-line");
        expect(marked).toHaveLength(1);
        expect(marked[0]!.textContent).toContain("Z");
    } finally {
        note.destroy();
        restore();
    }
});

test("CRLF source changes keep an untracked conflict on its line", async () => {
    const restore = installDOM();
    const initial = "before\r\nZ\r\nlast";
    const from = initial.indexOf("Z");
    const conflict = { id: 1, doc: "note", rev: 1, at: 1, kept: "Z", base: "old", mine: "draft", suggested: null, author: "user", state: "open" as const, createdAt: 1 };
    const note = new NoteView({} as NotesApi, "note", { title: "Crow", text: initial, rev: 1 }, () => {}, new FakeDesktop(), {
        initialConflicts: [{ conflict, placement: { from, to: from + 1, touched: true } }],
    });
    document.body.append(note.element);
    try {
        const view = editor(note);
        await settle();
        view.dispatch({ changes: { from: 0, insert: "\r\n\r\n\r\n" } });
        await settle();
        const marked = note.element.querySelectorAll(".notes-conflict-line");
        expect(marked).toHaveLength(1);
        expect(marked[0]!.textContent).toContain("Z");
    } finally {
        note.destroy();
        restore();
    }
});
