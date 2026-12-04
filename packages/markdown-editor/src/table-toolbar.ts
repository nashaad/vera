import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { alignColumn, deleteColumn, deleteRow, insertColumn, insertRow, type TextChange } from "./table-edits";
import { parseTable, type Table } from "./table-parse";

interface CellTarget {
    row: number;
    column: number;
}

interface ToolbarAction {
    label: string;
    run: (table: Table, at: CellTarget) => { changes: TextChange[]; next: CellTarget } | null;
}

const actions: ToolbarAction[] = [
    { label: "Add row", run: (table, at) => ({ changes: insertRow(table, at.row), next: { row: at.row + 1, column: at.column } }) },
    { label: "Add column", run: (table, at) => ({ changes: insertColumn(table, at.column), next: { row: at.row, column: at.column + 1 } }) },
    { label: "Delete row", run: (table, at) => ({ changes: deleteRow(table, at.row), next: { row: Math.max(0, at.row - 1), column: at.column } }) },
    { label: "Delete column", run: (table, at) => ({ changes: deleteColumn(table, at.column), next: { row: at.row, column: Math.max(0, at.column - 1) } }) },
    { label: "Align left", run: (table, at) => ({ changes: alignColumn(table, at.column, "left"), next: at }) },
    { label: "Align center", run: (table, at) => ({ changes: alignColumn(table, at.column, "center"), next: at }) },
    { label: "Align right", run: (table, at) => ({ changes: alignColumn(table, at.column, "right"), next: at }) },
    { label: "Edit source", run: () => null },
];

export interface TableToolbar {
    remove(): void;
}

// The cell input sits on document.body, so the bar must not take focus from it or it closes.
export function openTableToolbar(view: EditorView, wrapper: HTMLElement, at: CellTarget, closeCell: () => void): TableToolbar {
    const bar = document.createElement("div");
    bar.className = "cm-md-table-bar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Table controls");
    const from = Number(wrapper.dataset.from);
    const to = Number(wrapper.dataset.to);
    for (const action of actions) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = action.label;
        button.addEventListener("mousedown", event => event.preventDefault());
        button.addEventListener("click", () => {
            if (view.state.readOnly) return;
            const table = parseTable(view.state.sliceDoc(from, to), from);
            const cell = table?.rows[at.row]?.cells[at.column];
            if (!table || !cell) return;
            const result = action.run(table, at);
            if (result && !result.changes.length) return;
            closeCell();
            if (!result) {
                view.dispatch({ selection: { anchor: cell.from } });
                view.focus();
                return;
            }
            view.dispatch({
                changes: result.changes.map(change => ({ ...change, insert: change.insert.replace(/\n/g, view.state.lineBreak) })),
                annotations: isolateHistory.of("full"),
                userEvent: "input",
            });
            const grid = view.contentDOM.querySelector<HTMLTableElement>(`.notes-table[data-from="${from}"] table`);
            grid?.rows[result.next.row]?.cells[result.next.column]?.dispatchEvent(new Event("edit-cell"));
        });
        bar.append(button);
    }
    view.dom.append(bar);
    const rect = wrapper.getBoundingClientRect();
    const above = rect.top - bar.offsetHeight - 6;
    Object.assign(bar.style, { top: `${above >= 0 ? above : rect.bottom + 6}px`, left: `${rect.left}px` });
    return { remove: () => bar.remove() };
}
