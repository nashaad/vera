import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import { pickImageFiles, type PickedImages } from "./arc-image-upload.ts";

export type InsertImages = (picked: PickedImages, start: number, end: number) => void;

// Refuses edits that grow the text past the limit and calls onFull. Edits that shrink it always pass.
export function maxLengthFilter(maxLength: () => number | undefined, onFull: () => void): Extension {
    return EditorState.transactionFilter.of((transaction) => {
        const limit = maxLength();
        if (limit === undefined || !transaction.docChanged) return transaction;
        const grows = transaction.newDoc.length > transaction.startState.doc.length;
        if (!grows || transaction.newDoc.length <= limit) return transaction;
        onFull();
        return [];
    });
}

// Pasted or dropped image files go to Arc's own insert, with its per-insert limit and notices.
export function imageFileHandlers(insert: () => InsertImages): Extension {
    return EditorView.domEventHandlers({
        paste(event, view) {
            const picked = pickImageFiles(Array.from(event.clipboardData?.files ?? []));
            if (picked.images.length === 0 || view.state.readOnly) return false;
            event.preventDefault();
            const { from, to } = view.state.selection.main;
            insert()(picked, from, to);
            return true;
        },
        // Taken even while read only, so a dropped file is swallowed instead of opened by the window.
        dragover(event) {
            if (!event.dataTransfer?.types.includes("Files")) return false;
            event.preventDefault();
            return true;
        },
        drop(event, view) {
            if (!event.dataTransfer?.types.includes("Files")) return false;
            event.preventDefault();
            if (view.state.readOnly) return true;
            const at = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
            view.dispatch({ selection: { anchor: at } });
            insert()(pickImageFiles(Array.from(event.dataTransfer.files)), at, at);
            return true;
        },
    });
}
