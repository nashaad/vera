import { redo, undo } from "@codemirror/commands";
import { Transaction, type ChangeSpec } from "@codemirror/state";
import { EditorView, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";
import { alignColumn, deleteColumn, deleteRow, editCell, insertColumn, insertRow } from "./table-edits";
import { renderTableInline } from "./table-inline";
import { decodeTablePipes } from "./table-escaping";
import { handleTableKey, type TableEdge } from "./table-keys";
import { editTableSource } from "./table-state";
import type { Table } from "./table-parse";
import { tablePaste } from "./table-paste";

const controllers = new WeakMap<HTMLElement, TableController>();
const viewControllers = new WeakMap<EditorView, Set<TableController>>();
const updates = new WeakMap<EditorView, ViewUpdate>();

export const tableUpdates = ViewPlugin.fromClass(class {
    constructor(readonly view: EditorView) {}
    update(update: ViewUpdate): void {
        updates.set(this.view, update);
        if (!update.startState.readOnly && update.state.readOnly) {
            for (const controller of viewControllers.get(this.view) ?? []) controller.disableEditing();
        }
    }
});

function shown(value: string): string {
    return decodeTablePipes(value);
}

function mapCaret(before: string, after: string, position: number): number {
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let endBefore = before.length;
    let endAfter = after.length;
    while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
        endBefore--;
        endAfter--;
    }
    if (position <= start) return position;
    if (position >= endBefore) return Math.max(0, position + endAfter - endBefore);
    return endAfter;
}

export class TableWidget extends WidgetType {
    constructor(readonly table: Table) { super(); }

    override get estimatedHeight(): number { return 32 + this.table.rows.length * 30; }

    toDOM(view: EditorView): HTMLElement {
        const controller = new TableController(view, this.table);
        controllers.set(controller.dom, controller);
        let active = viewControllers.get(view);
        if (!active) { active = new Set(); viewControllers.set(view, active); }
        active.add(controller);
        return controller.dom;
    }

    override updateDOM(dom: HTMLElement, view: EditorView): boolean {
        const controller = controllers.get(dom);
        if (!controller) return false;
        controller.update(this.table, updates.get(view));
        return true;
    }

    override destroy(dom: HTMLElement): void {
        const controller = controllers.get(dom);
        controllers.delete(dom);
        controller?.destroy();
    }
}

export function focusTable(dom: HTMLElement, last: boolean, x?: number): boolean {
    const controller = controllers.get(dom);
    if (!controller) return false;
    controller.focusNearest(last, x);
    return true;
}

class TableController {
    readonly dom = document.createElement("div");
    private readonly toolbar = document.createElement("div");
    private readonly scroll = document.createElement("div");
    private readonly tableDOM = document.createElement("table");
    private cells: HTMLElement[][] = [];
    private row = 0;
    private column = 0;
    private input: HTMLInputElement | undefined;
    private composing = false;
    private local = false;
    private leaving = false;
    private pending: { row: number; column: number } | undefined;

    constructor(private readonly view: EditorView, private table: Table) {
        this.dom.className = "cm-note-table-grid";
        this.toolbar.className = "cm-note-table-toolbar";
        this.toolbar.hidden = true;
        this.toolbar.setAttribute("role", "toolbar");
        this.toolbar.setAttribute("aria-label", "Table controls");
        this.scroll.className = "cm-note-table-scroll";
        this.tableDOM.className = "cm-note-table";
        this.scroll.append(this.tableDOM);
        this.dom.append(this.toolbar, this.scroll);
        this.dom.addEventListener("focusout", event => {
            if (event.relatedTarget instanceof Node && this.dom.contains(event.relatedTarget)) return;
            queueMicrotask(() => {
                if (!this.dom.contains(document.activeElement)) this.toolbar.hidden = true;
            });
        });
        this.makeToolbar();
        this.rebuild();
    }

    private makeToolbar(): void {
        const actions: Array<[string, () => void]> = [
            ["Add row", () => this.addRow()],
            ["Add column", () => this.changeColumn(true)],
            ["Delete row", () => this.removeRow()],
            ["Delete column", () => this.changeColumn(false)],
            ["Align left", () => this.apply(alignColumn(this.table, this.column, "left"))],
            ["Align center", () => this.apply(alignColumn(this.table, this.column, "center"))],
            ["Align right", () => this.apply(alignColumn(this.table, this.column, "right"))],
            ["Edit source", () => this.source()],
        ];
        for (const [label, action] of actions) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            button.addEventListener("click", () => {
                if (this.view.state.readOnly) return;
                action();
            });
            this.toolbar.append(button);
        }
    }

    private rebuild(): void {
        this.tableDOM.replaceChildren();
        this.cells = [];
        const head = document.createElement("thead");
        const body = document.createElement("tbody");
        for (let r = 0; r < this.table.rows.length; r++) {
            const tr = document.createElement("tr");
            const row: HTMLElement[] = [];
            for (let c = 0; c < this.table.alignments.length; c++) {
                const td = document.createElement(r === 0 ? "th" : "td");
                td.addEventListener("click", event => {
                    if (event.metaKey || event.ctrlKey || this.view.state.readOnly) return;
                    if (this.input && this.row === r && this.column === c) return;
                    this.focus(r, c, "end");
                });
                const display = document.createElement("span");
                display.className = "cm-note-table-display";
                td.append(display);
                row.push(td);
                tr.append(td);
            }
            this.cells.push(row);
            (r === 0 ? head : body).append(tr);
        }
        this.tableDOM.append(head, body);
        this.paint();
    }

    private paint(): void {
        this.dom.dataset.noteFrom = String(this.table.from);
        this.dom.dataset.noteTo = String(this.table.to);
        for (let r = 0; r < this.table.rows.length; r++) {
            for (let c = 0; c < this.table.alignments.length; c++) {
                const cell = this.table.rows[r]!.cells[c]!;
                const td = this.cells[r]![c]!;
                td.dataset.noteFrom = String(cell.from);
                td.style.textAlign = this.table.alignments[c] ?? "";
                const display = td.querySelector<HTMLElement>(".cm-note-table-display")!;
                if (display.dataset.source !== cell.content) {
                    display.replaceChildren();
                    renderTableInline(display, cell.content, cell.from, true);
                    display.dataset.source = cell.content;
                } else if (display.dataset.offset !== String(cell.from)) {
                    const delta = cell.from - Number(display.dataset.offset);
                    for (const link of display.querySelectorAll<HTMLElement>("[data-note-from]")) {
                        link.dataset.noteFrom = String(Number(link.dataset.noteFrom) + delta);
                    }
                }
                display.dataset.offset = String(cell.from);
            }
        }
    }

    update(next: Table, update?: ViewUpdate): void {
        const old = this.table;
        let row = this.row;
        let column = this.column;
        let lost = false;
        let focusPosition = next.from;
        if (this.input && update?.docChanged && !this.pending) {
            const previousRow = old.rows[row];
            const previousCell = previousRow?.cells[column];
            if (previousRow && previousCell) {
                let deletedRow = false;
                let deletedCell = false;
                update.changes.iterChangedRanges((from, to) => {
                    if (from <= previousRow.from && to >= previousRow.to && to > from) deletedRow = true;
                    if (from <= previousCell.from && to >= previousCell.to && to > from) deletedCell = true;
                });
                if ((next.rows.length < old.rows.length && deletedRow)
                    || (next.alignments.length < old.alignments.length && deletedCell)) lost = true;
                const rowPos = update.changes.mapPos(previousRow.from, 1);
                const cellPos = update.changes.mapPos(previousCell.from, 1);
                focusPosition = cellPos;
                const mappedRow = next.rows.findIndex(item => item.from <= rowPos && item.to >= rowPos);
                if (mappedRow >= 0) {
                    row = mappedRow;
                    const mappedColumn = next.rows[row]!.cells.findIndex(item => item.segmentFrom <= cellPos && item.segmentTo >= cellPos);
                    if (mappedColumn >= 0) column = mappedColumn;
                }
            }
        }
        if (this.pending) ({ row, column } = this.pending);
        this.pending = undefined;
        this.table = next;
        row = Math.min(row, next.rows.length - 1);
        column = Math.min(column, next.alignments.length - 1);
        const shapeChanged = old.rows.length !== next.rows.length || old.alignments.length !== next.alignments.length;
        if (lost) {
            this.leaving = true;
            const before = Math.max(0, next.from - 1);
            const after = Math.min(this.view.state.doc.length, next.to + 1);
            const anchor = focusPosition - before <= after - focusPosition ? before : after;
            queueMicrotask(() => {
                if (!this.view.dom.isConnected) return;
                this.view.dispatch({ selection: { anchor } });
                this.view.focus();
            });
            this.input = undefined;
        }
        if (shapeChanged) {
            const hadInput = !!this.input;
            this.input = undefined;
            this.row = row;
            this.column = column;
            this.rebuild();
            if (hadInput && !lost) this.focus(row, column, "end");
            return;
        }
        this.row = row;
        this.column = column;
        this.paint();
        if (this.input && !this.local && !this.composing) {
            const value = shown(next.rows[row]!.cells[column]!.content);
            if (this.input.value !== value) {
                const start = mapCaret(this.input.value, value, this.input.selectionStart ?? 0);
                const end = mapCaret(this.input.value, value, this.input.selectionEnd ?? start);
                this.input.value = value;
                this.input.setSelectionRange(start, end);
            }
        }
    }

    focusNearest(last: boolean, x?: number): void {
        const row = last ? this.cells.length - 1 : 0;
        let column = 0;
        if (x !== undefined) {
            let distance = Infinity;
            this.cells[row]?.forEach((cell, index) => {
                const rect = cell.getBoundingClientRect();
                const next = Math.abs((rect.left + rect.right) / 2 - x);
                if (next < distance) { distance = next; column = index; }
            });
        }
        this.focus(row, column, last ? "end" : "start");
    }

    private focus(row: number, column: number, edge: TableEdge): void {
        if (this.view.state.readOnly) return;
        this.leaving = false;
        const td = this.cells[row]?.[column];
        const cell = this.table.rows[row]?.cells[column];
        if (!td || !cell) return;
        const offset = this.input?.selectionStart ?? 0;
        if (this.input) {
            this.input.remove();
            const previous = this.cells[this.row]?.[this.column]?.querySelector<HTMLElement>(".cm-note-table-display");
            if (previous) previous.hidden = false;
        }
        this.row = row;
        this.column = column;
        const display = td.querySelector<HTMLElement>(".cm-note-table-display")!;
        display.hidden = true;
        const input = document.createElement("input");
        input.type = "text";
        input.className = "cm-note-table-input";
        input.setAttribute("aria-label", `Row ${row + 1}, column ${column + 1}`);
        input.setAttribute("aria-keyshortcuts", "Alt+F10");
        input.value = shown(cell.content);
        this.input = input;
        td.append(input);
        this.toolbar.hidden = false;
        input.addEventListener("input", () => { if (!this.composing) this.commit(); });
        input.addEventListener("compositionstart", () => { this.composing = true; });
        input.addEventListener("compositionend", () => { this.composing = false; this.commit(); });
        input.addEventListener("keydown", event => handleTableKey(event, input, {
            row: this.row, column: this.column, rows: this.table.rows.length, columns: this.table.alignments.length,
            move: (r, c, position) => this.focus(r, c, position),
            addRow: () => this.addRow(),
            leave: direction => this.leave(direction),
            history: reverse => { (reverse ? redo : undo)(this.view); this.input?.focus(); },
            focusToolbar: () => this.toolbar.querySelector<HTMLButtonElement>("button")?.focus(),
        }));
        input.addEventListener("paste", event => this.paste(event));
        input.focus();
        const caret = edge === "start" ? 0 : edge === "end" ? input.value.length : Math.min(offset, input.value.length);
        input.setSelectionRange(caret, caret);
    }

    private commit(): void {
        if (!this.input || this.view.state.readOnly) return;
        const cell = this.table.rows[this.row]?.cells[this.column];
        if (!cell || shown(cell.content) === this.input.value) return;
        this.apply(editCell(this.table, this.row, this.column, this.input.value), "input.type");
    }

    private apply(changes: readonly ChangeSpec[], userEvent = "input"): void {
        if (!changes.length || this.view.state.readOnly) return;
        this.local = true;
        try {
            this.view.dispatch({ changes: changes.map(change => {
                if (change && typeof change === "object" && !Array.isArray(change) && "insert" in change && typeof change.insert === "string") {
                    return { ...change, insert: change.insert.replace(/\n/g, this.view.state.lineBreak) };
                }
                return change;
            }), annotations: Transaction.userEvent.of(userEvent) });
        } finally { this.local = false; }
    }

    private addRow(): void {
        this.pending = { row: this.row + 1, column: this.column };
        const changes = insertRow(this.table, this.row);
        if (!changes.length) { this.pending = undefined; return; }
        this.apply(changes);
    }

    private removeRow(): void {
        const changes = deleteRow(this.table, this.row);
        if (!changes.length) return;
        this.pending = { row: Math.max(0, this.row - 1), column: this.column };
        this.apply(changes);
    }

    private changeColumn(add: boolean): void {
        const changes = add ? insertColumn(this.table, this.column) : deleteColumn(this.table, this.column);
        if (!changes.length) return;
        this.pending = { row: this.row, column: add ? this.column + 1 : Math.max(0, this.column - 1) };
        this.apply(changes);
    }

    private paste(event: ClipboardEvent): void {
        const text = event.clipboardData?.getData("text/plain");
        if (text === undefined) return;
        event.preventDefault();
        if (text.includes("\t")) {
            this.apply(tablePaste(this.table, this.row, this.column, text), "input.paste");
            return;
        }
        const value = text.replace(/\r\n|\r|\n/g, " ");
        const input = this.input;
        if (!input) return;
        const from = input.selectionStart ?? 0;
        const to = input.selectionEnd ?? from;
        input.setRangeText(value, from, to, "end");
        this.commit();
    }

    private source(): void {
        const anchor = this.table.rows[this.row]?.cells[this.column]?.from ?? this.table.from;
        this.leaving = true;
        this.view.focus();
        this.view.dispatch({ selection: { anchor }, effects: editTableSource.of({ from: this.table.from, to: this.table.to }) });
    }

    private leave(direction: "before" | "after"): void {
        this.leaving = true;
        let anchor: number;
        if (direction === "before") anchor = Math.max(0, this.table.from - 1);
        else if (this.table.to < this.view.state.doc.length) anchor = this.table.to + 1;
        else {
            anchor = this.table.to + 1;
            this.view.dispatch({ changes: { from: this.table.to, insert: this.view.state.lineBreak } });
        }
        this.view.dispatch({ selection: { anchor } });
        this.disableEditing();
        this.view.focus();
    }

    disableEditing(): void {
        const display = this.cells[this.row]?.[this.column]?.querySelector<HTMLElement>(".cm-note-table-display");
        if (display) display.hidden = false;
        this.input?.remove();
        this.input = undefined;
        this.composing = false;
        this.toolbar.hidden = true;
    }

    destroy(): void {
        viewControllers.get(this.view)?.delete(this);
        if (!this.input || this.leaving || !this.dom.contains(document.activeElement)) return;
        const anchor = Math.min(this.table.from, this.view.state.doc.length);
        queueMicrotask(() => {
            if (!this.view.dom.isConnected) return;
            this.view.dispatch({ selection: { anchor } });
            this.view.focus();
        });
    }
}
