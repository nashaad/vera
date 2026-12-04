import { expect, test } from "bun:test";
import { Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { createConflictBoxes } from "../../../extensions/notes/browser/conflict-boxes";
import { EditorBuffer, refreshImageSources } from "../../../extensions/notes/browser/editor-buffer.ts";
import { installDOM } from "../../../packages/notes/test/dom";

test("@core a conflict spanning a table keeps its source and typed text", () => {
    const restore = installDOM();
    const boxes = createConflictBoxes(() => {});
    const original = "intro\n\n| Bird |\n| --- |\n| Crow |\n\noutro";
    let view: EditorView | undefined;
    const buffer = new EditorBuffer(document.body, original, () => {}, undefined, [boxes.extension], {
        keepSource: (from, to) => view ? boxes.intersects(view, from, to) : false,
    });
    view = buffer.view;
    try {
        expect(view.dom.querySelector(".notes-table")).not.toBeNull();
        boxes.update(view, [{
            conflict: { id: 1, doc: "note", rev: 2, at: 0, blockId: null, kept: "a", base: "b", mine: "c", suggested: null, author: "person", state: "open", createdAt: 1 },
            from: 0,
            to: original.length,
            anchor: original.length,
        }]);
        refreshImageSources(view);
        expect(view.dom.querySelector(".notes-table")).toBeNull();
        const position = original.indexOf("Crow") + 4;
        view.dispatch({ selection: { anchor: position } });
        view.dispatch({ changes: { from: position, insert: "s" }, annotations: Transaction.userEvent.of("input.type") });
        refreshImageSources(view);
        expect(view.dom.querySelector(".notes-table")).toBeNull();
        expect(buffer.getText()).toBe(original.replace("Crow", "Crows"));
        expect(boxes.intersects(view, original.indexOf("| Bird"), original.indexOf("| Crow") + 5)).toBe(true);
    } finally {
        buffer.destroy();
        restore();
    }
});
