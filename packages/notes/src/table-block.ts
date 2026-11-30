import { syntaxTree } from "@codemirror/language";
import { Prec, type EditorState, type Range, type RangeSet } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { type BlockCandidate } from "./block-candidates";
import { tableEndingAt } from "./table-input";
import { parseTable } from "./table-parse";
import { editTableSource, tableSource } from "./table-state";
import { focusTable, TableWidget } from "./table-widget";

export function tableBlocks(state: EditorState, candidates: RangeSet<BlockCandidate>, keepSource?: (from: number, to: number) => boolean): Range<Decoration>[] {
    const ranges: Range<Decoration>[] = [];
    const source = state.field(tableSource, false);
    const tree = syntaxTree(state);
    const seen = new Set<number>();
    for (const cursor = candidates.iter(); cursor.value; cursor.next()) {
        if (cursor.value.tableOffset < 0) continue;
        const position = cursor.from + cursor.value.tableOffset;
        if (position > tree.length) continue;
        let node = tree.resolve(position, 1);
        while (node.name !== "Table" && node.parent) node = node.parent;
        if (node.name !== "Table" || !node.parent || node.parent.parent || seen.has(node.from)) continue;
        seen.add(node.from);
        const from = state.doc.lineAt(node.from).from;
        const to = state.doc.lineAt(node.to).to;
        const raw = state.doc.sliceString(from, to);
        const table = parseTable(raw, from);
        if (!table) continue;
        if (source && source.from <= table.to && source.to >= from) continue;
        if (keepSource?.(from, table.to)) continue;
        ranges.push(Decoration.replace({ widget: new TableWidget(table, raw), block: true }).range(from, table.to));
    }
    return ranges;
}

function endGrid(view: EditorView): HTMLElement | undefined {
    return Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-note-table-grid"))
        .find(grid => Number(grid.dataset.noteTo) === view.state.doc.length);
}

function selectedGrid(view: EditorView, target: EventTarget | null): HTMLElement | undefined {
    if (view.state.readOnly || !(target instanceof Element) || target.closest(".cm-note-table-grid")) return undefined;
    const selection = view.state.selection.main;
    return Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-note-table-grid")).find(item =>
        Number(item.dataset.noteFrom) <= selection.head && selection.head <= Number(item.dataset.noteTo));
}

function revealSelectedGrid(view: EditorView, target: EventTarget | null): void {
    const grid = selectedGrid(view, target);
    if (!grid) return;
    view.dispatch({
        selection: view.state.selection,
        effects: editTableSource.of({ from: Number(grid.dataset.noteFrom), to: Number(grid.dataset.noteTo) }),
    });
}

function enterAfterEnd(view: EditorView, keepSource?: (from: number, to: number) => boolean): boolean {
    if (view.state.readOnly) return false;
    const from = view.state.doc.length;
    const table = tableEndingAt(view.state, from);
    const source = view.state.field(tableSource, false);
    if (!table || (source && source.from <= table.to && source.to >= table.from) || keepSource?.(table.from, table.to)) return false;
    view.dispatch({
        changes: { from, insert: view.state.lineBreak },
        selection: { anchor: from + 1 },
        userEvent: "input.type",
    });
    view.focus();
    return true;
}

export function tableNavigation(keepSource?: (from: number, to: number) => boolean) {
    return Prec.high(EditorView.domEventHandlers({
        mousedown(event, view) {
            if (event.button !== 0 || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
            const grid = endGrid(view);
            const target = event.target;
            if (!grid || !(target instanceof Node) || grid.contains(target)
                || !view.contentDOM.contains(target) || event.clientY <= grid.getBoundingClientRect().bottom) return false;
            if (!enterAfterEnd(view, keepSource)) return false;
            event.preventDefault();
            return true;
        },
        beforeinput(event, view) {
            const grid = selectedGrid(view, event.target);
            const selection = view.state.selection.main;
            if (grid && view.state.selection.ranges.length === 1
                && event.inputType === "insertText" && event.data && !event.isComposing) {
                const insert = event.data;
                view.dispatch({
                    changes: { from: selection.from, to: selection.to, insert },
                    selection: { anchor: selection.from + insert.length },
                    effects: selection.empty
                        ? editTableSource.of({ from: Number(grid.dataset.noteFrom), to: Number(grid.dataset.noteTo) + insert.length })
                        : undefined,
                    userEvent: "input.type",
                });
                event.preventDefault();
                return true;
            }
            if (event.inputType.startsWith("insert") || event.inputType.startsWith("delete")) revealSelectedGrid(view, event.target);
            return false;
        },
        keydown(event, view) {
            const docEnd = (event.key === "ArrowDown" && event.metaKey && !event.ctrlKey)
                || (event.key === "End" && (event.ctrlKey || event.metaKey));
            if (docEnd && !event.shiftKey && !event.altKey && enterAfterEnd(view, keepSource)) {
                event.preventDefault();
                return true;
            }
            if (!event.metaKey && !event.ctrlKey && !event.altKey
                && /^(Backspace|Delete|Enter|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End)$/.test(event.key)) {
                revealSelectedGrid(view, event.target);
            }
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
}
