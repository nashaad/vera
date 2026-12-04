import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createConflictBoxes } from "../../../extensions/notes/browser/conflict-boxes.ts";
import type { NoteConflict } from "../../../extensions/notes/types.ts";

const conflict: NoteConflict = {
    id: 9, doc: "source", rev: 1, at: 0, blockId: null, kept: "raven", base: "old crow", mine: "blue crow",
    suggested: "raven crow", state: "open", author: "person", createdAt: 1,
};
const boxes = createConflictBoxes(() => {});
const view = new EditorView({
    state: EditorState.create({ doc: "raven\n", extensions: [boxes.extension] }),
    parent: document.body,
});
boxes.update(view, [{ conflict, anchor: 5, refusal: { code: "paragraph_changed", currentText: "new raven" } }]);
document.addEventListener("copy", event => {
    document.body.dataset.copied = window.getSelection()?.toString() ?? "";
    event.preventDefault();
});
