import { syntaxTree } from "@codemirror/language";
import { Prec, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { parseTable } from "./table-parse";
import { tableSource } from "./table-state";
import { focusTable, TableWidget } from "./table-widget";

export function tableBlocks(state: EditorState, keepSource?: (from: number, to: number) => boolean): Range<Decoration>[] {
    const ranges: Range<Decoration>[] = [];
    const source = state.field(tableSource, false);
    for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
        if (node.name !== "Table") continue;
        const from = state.doc.lineAt(node.from).from;
        const to = state.doc.lineAt(node.to).to;
        const table = parseTable(state.doc.sliceString(from, to), from);
        if (!table) continue;
        if (source && source.from <= table.to && source.to >= from) continue;
        if (keepSource?.(from, table.to)) continue;
        ranges.push(Decoration.replace({ widget: new TableWidget(table), block: true }).range(from, table.to));
    }
    return ranges;
}

export const tableNavigation = Prec.high(EditorView.domEventHandlers({
    keydown(event, view) {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return false;
        if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || !view.state.selection.main.empty) return false;
        const line = view.state.doc.lineAt(view.state.selection.main.head);
        const down = event.key === "ArrowDown";
        const adjacent = line.number + (down ? 1 : -1);
        if (adjacent < 1 || adjacent > view.state.doc.lines) return false;
        for (const dom of view.dom.querySelectorAll<HTMLElement>(".cm-note-table-grid")) {
            const from = Number(dom.dataset.noteFrom);
            const to = Number(dom.dataset.noteTo);
            if (!Number.isInteger(from) || !Number.isInteger(to)) continue;
            const boundary = view.state.doc.lineAt(down ? from : to).number;
            if (boundary !== adjacent) continue;
            let x: number | undefined;
            try { x = view.coordsAtPos(view.state.selection.main.head)?.left; } catch {}
            if (focusTable(dom, !down, x)) {
                event.preventDefault();
                return true;
            }
        }
        return false;
    },
}));
