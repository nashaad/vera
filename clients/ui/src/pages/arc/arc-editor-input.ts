import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type PluginValue } from "@codemirror/view";
import { isLiteralText, placeAfterSpan, placeBesideBlock } from "@corvines/markdown-editor";

import { pickImageFiles, wordEnd, type PickedImages } from "./arc-image-upload.ts";

export type InsertImages = (picked: PickedImages, start: number, end: number) => void;

export interface ReferencePlace {
    readonly start: number;
    readonly end: number;
    readonly blankLineBefore: boolean;
}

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
    return [imagePasteHandler(insert), imageDropHandler(insert)];
}

function imagePasteHandler(insert: () => InsertImages): Extension {
    return EditorView.domEventHandlers({
        paste(event, view) {
            const picked = pickImageFiles(Array.from(event.clipboardData?.files ?? []));
            if (picked.images.length === 0 || view.state.readOnly) return false;
            event.preventDefault();
            const { from, to } = view.state.selection.main;
            insert()(picked, from, to);
            return true;
        },
    });
}

// Listeners sit on view.dom in the capture phase. CodeMirror's own drop handler lives on the content element and
// would read a dropped text file into the document; preventing the default here stops it before it runs.
function imageDropHandler(insert: () => InsertImages): Extension {
    return ViewPlugin.define((view): PluginValue => {
        const onDragOver = (event: DragEvent) => {
            if (isFileDrag(event)) event.preventDefault();
        };
        const onDrop = (event: DragEvent) => {
            if (!isFileDrag(event)) return;
            event.preventDefault();
            if (view.state.readOnly) return;
            const at = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
            view.dispatch({ selection: { anchor: at } });
            insert()(pickImageFiles(Array.from(event.dataTransfer!.files)), at, at);
        };
        view.dom.addEventListener("dragover", onDragOver, true);
        view.dom.addEventListener("drop", onDrop, true);
        return {
            destroy() {
                view.dom.removeEventListener("dragover", onDragOver, true);
                view.dom.removeEventListener("drop", onDrop, true);
            },
        };
    });
}

function isFileDrag(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes("Files") ?? false;
}

// Where a reference for a selection (or, when empty, the cursor) goes so it is saved as an image.
// A selection that is not inside code keeps its place; anything else moves past the code, link or block it is in.
export function referencePlace(state: EditorState, start: number, end: number): ReferencePlace {
    const text = state.doc.toString();
    const from = Math.min(Math.max(0, start), text.length);
    const to = Math.min(Math.max(end, from), text.length);
    if (from !== to && !isLiteralText(state, from, to)) return { start: from, end: to, blankLineBefore: false };
    let at = wordEnd(text, to);
    for (;;) {
        const beside = placeBesideBlock(state, at);
        if (beside) return { start: beside.at, end: beside.at, blankLineBefore: beside.before !== "" };
        const span = placeAfterSpan(state, at);
        if (!span || span.at <= at) return { start: at, end: at, blankLineBefore: false };
        at = wordEnd(text, span.at);
    }
}
