import { expect, test } from "bun:test";
import { createConflictBoxes } from "../../../extensions/notes/browser/conflict-boxes.ts";
import { addRemoteMarks, remoteMarks } from "../../../extensions/notes/browser/remote-marks.ts";
import { mountEditor } from "../../../packages/notes/src/index.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

test("@core conflict anchors and remote marks track their document lines", () => {
    const restore = installDOM();
    const boxes = createConflictBoxes(() => {});
    const view = mountEditor(document.body, { text: "intro\n| a |\n|---|\n| b |\noutro", source: true, extensions: [remoteMarks, boxes.extension] });
    try {
        const tableFrom = view.state.doc.line(2).from;
        const tableTo = view.state.doc.line(4).to;
        const labels = () => Array.from(view.dom.querySelectorAll(".cm-line"), line =>
            line.querySelector(".notes-remote-label")?.textContent ?? null);
        expect(labels()).toEqual([null, null, null, null, null]);
        addRemoteMarks(view, [{ start: tableFrom, end: tableFrom + 1, author: "person", rev: 2 }]);
        expect(labels()).toEqual([null, "person, rev 2", null, null, null]);
        view.dispatch({ changes: { from: tableFrom + 2, insert: "x" } });
        expect(labels()).toEqual([null, null, null, null, null]);
        boxes.update(view, [{ conflict: { id: 1, doc: "note", rev: 2, at: 0, blockId: null, kept: "a", base: "b", mine: "c", suggested: null, author: "person", state: "open", createdAt: 1 }, anchor: view.state.doc.line(4).to }]);
        expect(boxes.intersects(view, tableFrom, tableTo + 1)).toBe(true);
        boxes.update(view, []);
        expect(boxes.intersects(view, tableFrom, tableTo + 1)).toBe(false);
    } finally { view.destroy(); restore(); }
});
