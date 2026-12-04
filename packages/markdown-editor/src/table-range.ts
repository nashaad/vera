import type {EditorState} from "@codemirror/state";
import type {SyntaxNode} from "@lezer/common";

// Keep a paragraph typed immediately after the last delimited row editable.
export function tablePreviewEnd(state: EditorState, table: SyntaxNode): number {
    let row = table.lastChild;
    while (row?.name === "TableRow" && !row.getChild("TableDelimiter")) {
        row = row.prevSibling;
    }
    return row?.to ?? table.to;
}
