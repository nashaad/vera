import { expect, test } from "bun:test";
import { redo, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { ConflictBuffer } from "../../../extensions/notes/browser/conflict-buffer.ts";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { noteChanges, refineNoteChanges } from "../../../extensions/notes/changes.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function settle(): Promise<void> {
    for (let index = 0; index < 10; index++) await Promise.resolve();
}

test("@core conflict-free typing does not snapshot or refresh the document", async () => {
    const restore = installDOM();
    const api = {} as NotesApi;
    const note = new NoteView(api, "note", { title: "Crow", text: "first\nsecond", rev: 1 }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    const view = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
    await settle();
    const original = EditorState.prototype.sliceDoc;
    let snapshots = 0;
    EditorState.prototype.sliceDoc = function (this: EditorState, from = 0, to = this.doc.length) {
        if (to - from === this.doc.length) snapshots++;
        return original.call(this, from, to);
    };
    let transactions = 0;
    const dispatch = view.dispatch;
    view.dispatch = ((...args: unknown[]) => { transactions++; return Reflect.apply(dispatch, view, args); }) as typeof view.dispatch;
    try {
        view.dispatch({ changes: { from: 2, insert: "!" } });
        await settle();
        expect(snapshots).toBe(0);
        expect(transactions).toBe(1);
    } finally {
        EditorState.prototype.sliceDoc = original;
        note.destroy();
        restore();
    }
});

test("@core conflict boxes update after CRLF typing without a whole snapshot", async () => {
    const restore = installDOM();
    const text = "first\r\nmine\r\nlast";
    const conflict = { id: 1, doc: "note", rev: 1, at: 1, kept: "mine", base: "old", mine: "draft", suggested: null, author: "user", state: "open" as const, createdAt: 1 };
    const note = new NoteView({} as NotesApi, "note", { title: "Crow", text, rev: 1 }, () => {}, new FakeDesktop(), {
        initialConflicts: [{ conflict, placement: { from: 7, to: 13, touched: false } }],
    });
    document.body.append(note.element);
    const view = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
    await settle();
    const original = EditorState.prototype.sliceDoc;
    let snapshots = 0;
    EditorState.prototype.sliceDoc = function (this: EditorState, from = 0, to = this.doc.length) {
        if (to - from === this.doc.length) snapshots++;
        return original.call(this, from, to);
    };
    try {
        view.dispatch({ changes: { from: view.state.doc.line(2).from + 2, insert: "!" } });
        await settle();
        expect(snapshots).toBe(0);
        expect(note.element.querySelector(".notes-conflict-box")?.textContent).toContain("draft");
        expect(view.dom.querySelector(".notes-conflict-line")?.textContent).toContain("mi!ne");
    } finally {
        EditorState.prototype.sliceDoc = original;
        note.destroy();
        restore();
    }
});

test("@core CRLF conflict mapping reads source ranges", () => {
    const referenceAnchor = (text: string, from: number, to: number): number => {
        let end = to;
        if (end > from && text[end - 1] === "\n") end--;
        if (end > from && text[end - 1] === "\r") end--;
        return text.slice(0, end).replace(/\r\n/g, "\n").length;
    };
    const restore = installDOM();
    const conflicts = new ConflictBuffer();
    const initial = conflicts.prepare("first\r\nold\r\nlast", "first\r\nmine\r\nlast", "first\r\ntheirs\r\nlast");
    conflicts.replace(initial.conflicts);
    let observedLength = -1;
    const mismatches: string[] = [];
    const buffer = new EditorBuffer(document.body, initial.text, () => {}, undefined, [], {
        source: true,
        onSourceTransaction: (changes, old) => {
            observedLength = old.length;
            for (let from = -old.length - 1; from <= old.length + 1; from++) {
                for (let to = -old.length - 1; to <= old.length + 1; to++) {
                    if (old.slice(from, to) !== initial.text.slice(from, to)) mismatches.push(`${from}:${to}`);
                }
            }
            conflicts.map(changes, old);
        },
    });
    try {
        const source = buffer.sourceText();
        for (let from = 0; from <= source.length; from++) {
            for (let to = from; to <= source.length; to++) {
                let end = to;
                if (end > from && source.slice(end - 1, end) === "\n") end--;
                if (end > from && source.slice(end - 1, end) === "\r") end--;
                expect(buffer.documentOffset(end)).toBe(referenceAnchor(initial.text, from, to));
            }
        }
        const pos = buffer.view.state.doc.line(2).from + 2;
        buffer.view.dispatch({ changes: { from: pos, insert: "!" } });
        expect(observedLength).toBe(initial.text.length);
        expect(mismatches).toEqual([]);
        expect(conflicts.project(buffer.getText())).toBe("first\r\ntheirs\r\nlast");
        expect(conflicts.list(buffer.sourceText())[0]!.mine).toBe("mi!ne\r\n");
        expect(buffer.documentOffset(conflicts.list(buffer.sourceText())[0]!.from)).toBe(6);
    } finally {
        buffer.destroy();
        restore();
    }
});

test("in-flight insertions retain CRLF source offsets and reject multiple changes", () => {
    const restore = installDOM();
    const buffer = new EditorBuffer(document.body, "one\r\ntwo", () => {}, undefined, [], { source: true });
    try {
        buffer.beginSave();
        buffer.view.dispatch({ changes: { from: 5, insert: "!" } });
        buffer.view.dispatch({ changes: { from: 6, insert: "\r\n" } });
        expect(buffer.getText()).toBe("one\r\nt!\r\nwo");
        expect(buffer.insertionDuringSave()).toEqual({ from: 6, to: 6, insert: "!\r\n" });
        buffer.view.dispatch({ changes: { from: 0, insert: "other" } });
        expect(buffer.insertionDuringSave()).toBeUndefined();
        buffer.endSave();
        expect(buffer.insertionDuringSave()).toBeUndefined();
    } finally {
        buffer.destroy();
        restore();
    }
});

test("@core refined remote changes preserve CRLF source and emoji in the editor", () => {
    const restore = installDOM();
    const original = "first\r\nmiddle\r\n🦉 crow\r\nlast\r\n";
    const buffer = new EditorBuffer(document.body, original, () => {}, undefined, [], { source: true });
    try {
        const last = buffer.view.state.doc.line(4);
        buffer.view.dispatch({ changes: { from: last.to, insert: "!" } });
        const before = buffer.getText();
        const after = "first\nmiddle\r\n🦜 crow\r\nlast!\r\n";
        const emoji = "first\r\nmiddle\r\n".length;
        const changes = refineNoteChanges(before, noteChanges(before, after));
        expect(changes).toEqual([
            { from: 5, to: 7, insert: "\n" },
            { from: emoji, to: emoji + 2, insert: "🦜" },
        ]);
        buffer.applyRemote(changes);
        expect(buffer.getText()).toBe(after);
        expect(undo(buffer.view)).toBe(true);
        expect(buffer.getText()).toBe(after.replace("last!", "last"));
        expect(redo(buffer.view)).toBe(true);
        expect(buffer.getText()).toBe(after);
    } finally {
        buffer.destroy();
        restore();
    }
});

test("@core save patch maps over later CRLF edits and remains undoable", () => {
    const restore = installDOM();
    const buffer = new EditorBuffer(document.body, "one\r\ntwo", () => {}, undefined, [], { source: true });
    try {
        buffer.beginSave();
        buffer.view.dispatch({ changes: { from: 5, insert: "!" } });
        buffer.applyPatch([{ from: 0, to: 3, insert: "ONE" }]);
        expect(buffer.getText()).toBe("ONE\r\nt!wo");
        expect(undo(buffer.view)).toBe(true);
        expect(buffer.getText()).toBe("ONE\r\ntwo");
    } finally {
        buffer.destroy();
        restore();
    }
});
