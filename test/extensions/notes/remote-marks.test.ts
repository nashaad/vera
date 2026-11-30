import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { addRemoteMarks, remoteMarks } from "../../../extensions/notes/browser/remote-marks.ts";
import { applyRemoteChange, getText, mountEditor } from "../../../packages/notes/src/index.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

describe("remote marks", () => {
    let restore: () => void;
    let view: EditorView;
    beforeEach(() => { restore = installDOM(); });
    afterEach(() => { view?.destroy(); restore(); });
    function open(text: string): void {
        const parent = document.createElement("div");
        document.body.append(parent);
        view = mountEditor(parent, { text, source: true, extensions: [remoteMarks] });
    }
    function labels(): string[] {
        return Array.from(view.dom.querySelectorAll(".notes-remote-line"), line => line.querySelector(".notes-remote-label")?.textContent ?? "");
    }

    test("@core merges marks by line and newest revision with accessible labels", () => {
        open("north\nsouth\nwest");
        addRemoteMarks(view, [{ start: 0, end: 11, author: "agent:one", rev: 8 }]);
        addRemoteMarks(view, [
            { start: 6, end: 11, author: "person", rev: 9 },
            { start: 0, end: 1, author: "editor:other", rev: 7 },
            { start: 12, end: 16, author: "editor:other", rev: 10 },
        ]);
        expect(labels()).toEqual(["agent, rev 8", "person, rev 9", "editor, rev 10"]);
        expect(view.dom.querySelector(".notes-remote-label")?.textContent).toBe("agent, rev 8");
    });

    test("@core maps CRLF source ranges and clears only locally edited lines", () => {
        open("one\r\ntwo\r\nthree");
        addRemoteMarks(view, [
            { start: 5, end: 8, author: "agent:a", rev: 2 },
            { start: 10, end: 15, author: "editor:x", rev: 3 },
        ]);
        expect(labels()).toEqual(["agent, rev 2", "editor, rev 3"]);
        applyRemoteChange(view, [{ from: 0, to: 0, insert: "new\r\n" }]);
        expect(labels()).toEqual(["agent, rev 2", "editor, rev 3"]);
        view.dispatch({ changes: { from: view.state.doc.line(3).from + 1, insert: "!" } });
        expect(labels()).toEqual(["editor, rev 3"]);
        expect(undo(view)).toBe(true);
        expect(labels()).toEqual(["editor, rev 3"]);
    });

    test("@core handles deletion points and line joins without changing selection or undo", () => {
        open("one\ntwo\nthree");
        view.dispatch({ selection: { anchor: 2 } });
        applyRemoteChange(view, [{ from: 4, to: 8, insert: "" }]);
        const selection = view.state.selection.main.head;
        addRemoteMarks(view, [{ start: 4, end: 4, author: "person", rev: 4 }]);
        expect(labels()).toEqual(["person, rev 4"]);
        expect(view.state.selection.main.head).toBe(selection);
        expect(undo(view)).toBe(false);
        expect(getText(view)).toBe("one\nthree");
        view.dispatch({ changes: { from: 3, to: 4 } });
        expect(labels()).toEqual([]);
    });
});
