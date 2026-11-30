import { expect, test } from "bun:test";
import { undo } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { remoteChange } from "../src/editor";
import { getText, mountEditor } from "../src/index";
import { installDOM } from "./dom";

for (const ending of ["\n", "\r\n"]) {
    test(`@core paragraph typing after a table is one undo step with ${JSON.stringify(ending)}`, () => {
        const restore = installDOM();
        const original = ["Top", "", "| Bird |", "| --- |", "| Crow |", "", "After"].join(ending);
        const view = mountEditor(document.body, { text: original });
        try {
            const position = original.replace(/\r\n/g, "\n").indexOf("\n\nAfter") + 1;
            view.dispatch({ selection: { anchor: position } });
            view.dispatch({ changes: { from: position, insert: "hello world" }, selection: { anchor: position + 11 }, annotations: Transaction.userEvent.of("input.type") });
            expect(getText(view)).toBe(original.replace(`${ending}${ending}After`, `${ending}${ending}hello world${ending}After`));
            expect(view.state.selection.main.head).toBe(position + 12);
            expect(undo(view)).toBe(true);
            expect(getText(view)).toBe(original);
            expect(view.state.selection.main.head).toBe(position);
        } finally {
            view.destroy();
            restore();
        }
    });

    test(`@core user edits reveal table source and remote edits retain it with ${JSON.stringify(ending)}`, () => {
        const restore = installDOM();
        const original = ["| Bird |", "| --- |", "| Crow |", "", "After"].join(ending);
        const view = mountEditor(document.body, { text: original });
        try {
            expect(view.dom.querySelector(".cm-note-table-grid")).not.toBeNull();
            const at = original.indexOf("Crow") - (ending.length - 1) * 2;
            view.dispatch({ selection: { anchor: at } });
            expect(view.dom.querySelector(".cm-note-table-grid")).not.toBeNull();
            view.dispatch({ changes: { from: at, insert: "X" }, annotations: Transaction.userEvent.of("input.type") });
            expect(getText(view)).toBe(original.replace("Crow", "XCrow"));
            expect(view.dom.querySelector(".cm-note-table-grid")).toBeNull();
            view.dispatch({ changes: { from: view.state.doc.length, insert: "!" }, annotations: remoteChange.of(true) });
            expect(view.dom.querySelector(".cm-note-table-grid")).toBeNull();
            view.dispatch({ selection: { anchor: view.state.doc.length }, annotations: Transaction.userEvent.of("select.keyboard") });
            expect(view.dom.querySelector(".cm-note-table-grid")).not.toBeNull();
        } finally {
            view.destroy();
            restore();
        }
    });
}
