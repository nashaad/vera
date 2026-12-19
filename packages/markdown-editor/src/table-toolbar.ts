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
    // Stroke path on a 24 unit grid; the button shows this icon instead of its label.
    icon?: string;
    run: (table: Table, at: CellTarget) => { changes: TextChange[]; next: CellTarget } | null;
}

const actions: ToolbarAction[] = [
    { label: "Add row", run: (table, at) => ({ changes: insertRow(table, at.row), next: { row: at.row + 1, column: at.column } }) },
    { label: "Add column", run: (table, at) => ({ changes: insertColumn(table, at.column), next: { row: at.row, column: at.column + 1 } }) },
    { label: "Delete row", run: (table, at) => ({ changes: deleteRow(table, at.row), next: { row: Math.max(0, at.row - 1), column: at.column } }) },
    { label: "Delete column", run: (table, at) => ({ changes: deleteColumn(table, at.column), next: { row: at.row, column: Math.max(0, at.column - 1) } }) },
    { label: "Align left", icon: "M3 6h18 M3 12h11 M3 18h15", run: (table, at) => ({ changes: alignColumn(table, at.column, "left"), next: at }) },
    { label: "Align center", icon: "M3 6h18 M7 12h10 M5 18h14", run: (table, at) => ({ changes: alignColumn(table, at.column, "center"), next: at }) },
    { label: "Align right", icon: "M3 6h18 M10 12h11 M6 18h15", run: (table, at) => ({ changes: alignColumn(table, at.column, "right"), next: at }) },
    { label: "Edit source", run: () => null },
];

const SVG_NS = "http://www.w3.org/2000/svg";

// Same 24 unit grid, 1.7 stroke and round caps as the Arc formatting buttons.
function iconElement(path: string): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.7");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const shape = document.createElementNS(SVG_NS, "path");
    shape.setAttribute("d", path);
    svg.append(shape);
    return svg;
}

export interface TableToolbar {
    remove(): void;
    // Re-seats the bar after the table preview re-rendered into a new wrapper.
    reposition(wrapper: HTMLElement): void;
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
        if (action.icon) {
            button.append(iconElement(action.icon));
            button.title = action.label;
            button.setAttribute("aria-label", action.label);
            button.classList.add("cm-md-table-bar-icon");
        } else button.textContent = action.label;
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
    // The bar sits in the room every table reserves above its rows, so it covers no text and moves nothing.
    const reposition = (next: HTMLElement) => {
        const box = next.getBoundingClientRect();
        const editor = view.dom.getBoundingClientRect();
        const layer = next.closest("dialog,[popover],.overlay-sheet")?.getBoundingClientRect();
        const left = Math.max(editor.left, box.left);
        const right = Math.min(editor.right, box.right, layer?.right ?? Infinity);
        Object.assign(bar.style, { top: `${box.top + 4}px`, left: `${left}px`, maxWidth: `${Math.max(0, right - left)}px` });
    };
    reposition(wrapper);
    return { remove: () => bar.remove(), reposition };
}
