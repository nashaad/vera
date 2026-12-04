import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { applyRemoteChange, lineSeparator, separatorCompartment } from "../src";
import { installDOM } from "./dom";

let restoreDOM: () => void;
let views: EditorView[];

beforeEach(() => {
    restoreDOM = installDOM();
    views = [];
});

afterEach(() => {
    for (const view of views) view.destroy();
    restoreDOM();
});

function editor(text: string, onChange?: (text: string) => void): EditorView {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({
        parent,
        state: EditorState.create({
            doc: text,
            extensions: [
                separatorCompartment.of(EditorState.lineSeparator.of(lineSeparator(text))),
                history(),
                EditorView.updateListener.of(update => {
                    if (update.docChanged) onChange?.(update.state.sliceDoc());
                }),
            ],
        }),
    });
    views.push(view);
    return view;
}

describe("remote changes", () => {
    test("@core selects the loaded line separator and keeps the text", () => {
        for (const [raw, separator] of [
            ["a\nb\n", "\n"],
            ["a\r\nb\r\n", "\r\n"],
            ["a\rb", "\r"],
            ["a\r\nb\nc", "\n"],
            ["no final newline", "\n"],
        ]) {
            const view = editor(raw!);
            expect(view.state.lineBreak).toBe(separator!);
            expect(view.state.sliceDoc()).toBe(raw!);
        }
    });

    test("@core remote spans map cursor and leave local undo and redo intact", () => {
        const events: string[] = [];
        const view = editor("alpha\r\nbeta\r\ngamma\r\n", text => events.push(text));
        const second = view.state.doc.line(2);
        view.dispatch({
            changes: { from: second.from, to: second.to, insert: "BETA" },
            selection: { anchor: second.to },
        });
        events.length = 0;
        const before = view.state.sliceDoc();
        const cursor = view.state.selection.main.head;
        applyRemoteChange(view, [
            { from: before.indexOf("gamma"), to: before.indexOf("gamma") + 5, insert: "GAMMA!" },
            { from: 0, to: 5, insert: "ALPHA!" },
        ]);
        expect(view.state.sliceDoc()).toBe("ALPHA!\r\nBETA\r\nGAMMA!\r\n");
        expect(view.state.selection.main.head).toBe(cursor + 1);
        expect(events).toHaveLength(1);
        expect(undo(view)).toBe(true);
        expect(view.state.sliceDoc()).toBe("ALPHA!\r\nbeta\r\nGAMMA!\r\n");
        expect(redo(view)).toBe(true);
        expect(view.state.sliceDoc()).toBe("ALPHA!\r\nBETA\r\nGAMMA!\r\n");
    });

    test("@core remote spans preserve a changed CRLF boundary and reject overlaps", () => {
        const view = editor("a\r\nb\r\nc");
        view.dispatch({ changes: { from: view.state.doc.line(2).from, to: view.state.doc.line(2).to, insert: "B" } });
        applyRemoteChange(view, [{ from: 1, to: 2, insert: "" }, { from: 6, to: 7, insert: "C" }]);
        expect(view.state.sliceDoc()).toBe("a\nB\r\nC");
        expect(view.state.doc.lines).toBe(3);
        expect(view.state.lineBreak).toBe("\n");
        expect(undo(view)).toBe(true);
        expect(view.state.sliceDoc()).toBe("a\nb\r\nC");
        expect(redo(view)).toBe(true);
        expect(view.state.sliceDoc()).toBe("a\nB\r\nC");
        expect(() => applyRemoteChange(view, [
            { from: 0, to: 2, insert: "x" },
            { from: 1, to: 3, insert: "y" },
        ])).toThrow(RangeError);
        expect(view.state.sliceDoc()).toBe("a\nB\r\nC");
    });
});
