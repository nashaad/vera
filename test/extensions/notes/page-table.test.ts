import { expect, test } from "bun:test";
import { forceParsing } from "@codemirror/language";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

test("@core page read-only transitions disable an active table grid", () => {
    const restore = installDOM();
    const editable = new Compartment();
    const text = "Intro\n\n| Item |\n| --- |\n| crow |";
    const parent = document.createElement("div");
    document.body.append(parent);
    const buffer = new EditorBuffer(parent, text, () => {}, undefined, [
        Prec.high(editable.of([EditorState.readOnly.of(false), EditorView.editable.of(true)])),
    ]);
    const openCell = (): void => {
        parent.querySelector("td")!.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    };
    const input = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>(".notes-cell-input");
    try {
        expect(forceParsing(buffer.view, buffer.view.state.doc.length, 2000)).toBe(true);
        openCell();
        expect(input() !== null).toBe(true);
        buffer.setReadOnly(true);
        expect(buffer.view.state.readOnly).toBe(true);
        expect(input() === null).toBe(true);
        openCell();
        expect(input() === null).toBe(true);
        buffer.setReadOnly(false);
        expect(buffer.view.state.readOnly).toBe(false);
        openCell();
        const stale = input()!;
        buffer.view.dispatch({ effects: editable.reconfigure([EditorState.readOnly.of(true), EditorView.editable.of(false)]) });
        expect(buffer.view.state.readOnly).toBe(true);
        expect(input() === null).toBe(true);
        stale.value = "raven";
        stale.dispatchEvent(new window.Event("input"));
        expect(buffer.getText()).toBe(text);
    } finally {
        buffer.destroy();
        restore();
    }
});
