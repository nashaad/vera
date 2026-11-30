import { redo, undo } from "@codemirror/commands";
import { ChangeSet, Text, Transaction, type ChangeSpec } from "@codemirror/state";
import { EditorView, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";
import { alignColumn, deleteColumn, deleteRow, editCell, insertColumn, insertRow } from "./table-edits";
import { renderTableInline } from "./table-inline";
import { decodeTablePipes, encodeTablePipes } from "./table-escaping";
import { handleTableKey, type TableEdge } from "./table-keys";
import { editTableSource, tableCellChange } from "./table-state";
import { parseTable, type Table } from "./table-parse";
import { tablePaste } from "./table-paste";

const controllers = new WeakMap<HTMLElement, TableController>();
const viewControllers = new WeakMap<EditorView, Set<TableController>>();
const suspended = new WeakMap<EditorView, TableController>();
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

function stringChange(before: string, after: string): { from: number; to: number; insert: string } {
    let from = 0;
    while (from < before.length && from < after.length && before[from] === after[from]) from++;
    let to = before.length;
    let end = after.length;
    while (to > from && end > from && before[to - 1] === after[end - 1]) { to--; end--; }
    return { from, to, insert: after.slice(from, end) };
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
    constructor(readonly table: Table, readonly raw: string) { super(); }

    override get estimatedHeight(): number { return 32 + this.table.rows.length * 30; }

    override eq(other: TableWidget): boolean {
        return this.table.from === other.table.from && this.table.to === other.table.to && this.raw === other.raw;
    }

    toDOM(view: EditorView): HTMLElement {
        const previous = suspended.get(view);
        if (previous?.matches(this.table)) {
            suspended.delete(view);
            previous.resume(this.table, this.raw);
            controllers.set(previous.dom, previous);
            return previous.dom;
        }
        const controller = new TableController(view, this.table, this.raw);
        controllers.set(controller.dom, controller);
        let active = viewControllers.get(view);
        if (!active) { active = new Set(); viewControllers.set(view, active); }
        active.add(controller);
        return controller.dom;
    }

    override updateDOM(dom: HTMLElement, view: EditorView): boolean {
        const controller = controllers.get(dom);
        if (!controller) return false;
        controller.update(this.table, this.raw, updates.get(view));
        return true;
    }

    override destroy(dom: HTMLElement): void {
        const controller = controllers.get(dom);
        controllers.delete(dom);
        if (!controller) return;
        if (!controller.suspend()) {
            controller.destroy();
            return;
        }
        suspended.set(controller.view, controller);
        queueMicrotask(() => {
            if (suspended.get(controller.view) !== controller) return;
            suspended.delete(controller.view);
            controller.abandon();
        });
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
    private inputFrom = 0;
    private inputTo = 0;
    private inputValue = "";
    private inputNeedsPadding = false;
    private composing = false;
    private compositionBase = "";
    private compositionRemote: { before: string; after: string } | undefined;
    private pendingRebuild = false;
    private local = false;
    private writingCell = false;
    private leaving = false;
    private pending: { row: number; column: number } | undefined;
    private suspendedSelection: { start: number; end: number } | undefined;

    constructor(readonly view: EditorView, private table: Table, private raw: string) {
        this.dom.className = "cm-note-table-grid";
        this.toolbar.className = "cm-note-table-toolbar";
        this.toolbar.hidden = true;
        this.toolbar.setAttribute("role", "toolbar");
        this.toolbar.setAttribute("aria-label", "Table controls");
        this.scroll.className = "cm-note-table-scroll";
        this.tableDOM.className = "cm-note-table";
        this.scroll.append(this.tableDOM);
        this.dom.append(this.toolbar, this.scroll);
        this.tableDOM.addEventListener("mousedown", event => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || this.view.state.readOnly
                || !this.input || !this.dom.contains(document.activeElement)) return;
            const cell = event.target instanceof Element ? event.target.closest("th, td") : null;
            if (cell && this.tableDOM.contains(cell) && !cell.contains(this.input)) event.preventDefault();
        });
        this.dom.addEventListener("focusout", event => {
            if (event.relatedTarget instanceof Node && this.dom.contains(event.relatedTarget)) return;
            queueMicrotask(() => {
                if (!this.dom.contains(document.activeElement)) this.toolbar.hidden = true;
            });
        });
        this.makeToolbar();
        this.rebuild();
    }

    matches(table: Table): boolean {
        const update = updates.get(this.view);
        return table.from === this.table.from || (!!update && table.from === update.changes.mapPos(this.table.from, 1));
    }

    suspend(): boolean {
        if (!this.input || this.leaving || !this.dom.contains(document.activeElement)) return false;
        const start = this.input.selectionStart ?? 0;
        this.suspendedSelection = { start, end: this.input.selectionEnd ?? start };
        return true;
    }

    resume(table: Table, raw: string): void {
        if (this.table.from !== table.from || this.raw !== raw) this.update(table, raw, updates.get(this.view));
        const input = this.input;
        const selection = this.suspendedSelection;
        this.suspendedSelection = undefined;
        queueMicrotask(() => {
            if (!input || this.input !== input || !this.dom.isConnected) return;
            input.focus();
            if (selection) input.setSelectionRange(selection.start, selection.end);
        });
    }

    abandon(): void {
        viewControllers.get(this.view)?.delete(this);
        const input = this.input;
        if (!input || !this.view.dom.isConnected) return;
        if (this.composing) this.finishComposition(input, false);
        const changes = updates.get(this.view)?.changes;
        const from = Math.min(this.view.state.doc.length, changes?.mapPos(this.table.from, -1) ?? this.table.from);
        const to = Math.min(this.view.state.doc.length, changes?.mapPos(this.table.to, 1) ?? this.table.to);
        const table = from < to ? parseTable(this.view.state.sliceDoc(from, to), from) : null;
        const start = this.suspendedSelection?.start ?? input.selectionStart ?? 0;
        const position = changes?.mapPos(this.inputFrom, -1) ?? this.inputFrom;
        const anchor = table ? Math.min(to, position + encodeTablePipes(input.value.slice(0, start)).length) : from;
        this.view.dispatch({ selection: { anchor }, effects: table ? editTableSource.of({ from, to }) : [] });
        this.view.focus();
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

    private rebuildWithInput(): void {
        const input = this.input;
        const start = input?.selectionStart ?? 0;
        const end = input?.selectionEnd ?? start;
        this.input = undefined;
        this.rebuild();
        const cell = this.cells[this.row]?.[this.column];
        if (!input || !cell) return;
        cell.querySelector<HTMLElement>(".cm-note-table-display")!.hidden = true;
        cell.append(input);
        input.setAttribute("aria-label", `Row ${this.row + 1}, column ${this.column + 1}`);
        this.input = input;
        input.focus();
        input.setSelectionRange(start, end);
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

    update(next: Table, raw: string, update?: ViewUpdate): void {
        const old = this.table;
        const oldCell = old.rows[this.row]?.cells[this.column];
        const inputFrom = this.inputFrom;
        const inputTo = this.inputTo;
        const hadPending = !!this.pending;
        let row = this.row;
        let column = this.column;
        let lost = false;
        let focusPosition = next.from;
        if (this.input && update?.docChanged && !this.writingCell) {
            this.inputFrom = update.changes.mapPos(this.inputFrom, -1);
            this.inputTo = update.changes.mapPos(this.inputTo, 1);
        }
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
        this.raw = raw;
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
        this.row = row;
        this.column = column;
        const nextCell = next.rows[row]?.cells[column];
        const previousValue = oldCell ? shown(oldCell.content) : "";
        const nextValue = nextCell ? shown(nextCell.content) : "";
        if (this.input && oldCell && nextCell && !this.writingCell && previousValue === nextValue) {
            this.inputFrom = nextCell.from + inputFrom - oldCell.from;
            this.inputTo = nextCell.to + inputTo - oldCell.to;
        }
        if (this.input && this.composing && !this.local && oldCell && nextCell && previousValue !== nextValue) {
            this.compositionRemote = { before: this.compositionRemote?.before ?? previousValue, after: nextValue };
        }
        if (this.pendingRebuild && this.composing && !hadPending && !lost) return;
        if (shapeChanged) {
            if (this.input && this.composing && !hadPending && !lost) {
                this.pendingRebuild = true;
                return;
            }
            if (hadPending) {
                const hadInput = !!this.input;
                this.input = undefined;
                this.rebuild();
                if (hadInput && !lost) this.focus(row, column, "end", false);
            } else {
                this.rebuildWithInput();
            }
        } else {
            this.paint();
        }
        if (this.input && !this.local && !this.composing) {
            const value = nextValue;
            if (oldCell && previousValue !== value && this.input.value !== value) {
                const start = mapCaret(this.input.value, value, this.input.selectionStart ?? 0);
                const end = mapCaret(this.input.value, value, this.input.selectionEnd ?? start);
                this.input.value = value;
                this.inputValue = value;
                const cell = next.rows[row]!.cells[column]!;
                this.inputFrom = cell.from;
                this.inputTo = cell.to;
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

    private focus(row: number, column: number, edge: TableEdge, select = true): void {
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
        if (select) this.view.dispatch({ selection: { anchor: cell.from }, annotations: tableCellChange.of(true) });
        else queueMicrotask(() => {
            if (this.input && this.row === row && this.column === column && this.dom.isConnected) {
                const position = this.table.rows[row]?.cells[column]?.from;
                if (position !== undefined) this.view.dispatch({ selection: { anchor: position }, annotations: tableCellChange.of(true) });
            }
        });
        const display = td.querySelector<HTMLElement>(".cm-note-table-display")!;
        display.hidden = true;
        const input = document.createElement("input");
        input.type = "text";
        input.className = "cm-note-table-input";
        input.setAttribute("aria-label", `Row ${row + 1}, column ${column + 1}`);
        input.setAttribute("aria-keyshortcuts", "Alt+F10");
        input.value = shown(cell.content);
        this.inputFrom = cell.from;
        this.inputTo = cell.to;
        this.inputValue = input.value;
        this.inputNeedsPadding = !cell.missing && cell.to === cell.segmentTo && cell.segmentTo < this.table.rows[row]!.to;
        this.input = input;
        td.append(input);
        this.toolbar.hidden = false;
        input.addEventListener("input", () => { if (!this.composing) this.commit(); });
        input.addEventListener("compositionstart", () => {
            this.composing = true;
            this.compositionBase = input.value;
            this.compositionRemote = undefined;
        });
        input.addEventListener("compositionend", () => this.finishComposition(input));
        input.addEventListener("keydown", event => handleTableKey(event, input, {
            row: this.row, column: this.column, rows: this.table.rows.length, columns: this.table.alignments.length,
            move: (r, c, position) => this.focus(r, c, position),
            addRow: () => this.addRow(0),
            leave: direction => this.leave(direction),
            history: reverse => {
                const target = {
                    state: this.view.state,
                    dispatch: (transaction: Transaction) => this.view.dispatch(this.view.state.update(transaction, {
                        annotations: tableCellChange.of(true),
                    })),
                };
                const applied = (reverse ? redo : undo)(target);
                if (applied && this.input) {
                    let raw = this.view.state.sliceDoc(this.inputFrom, this.inputTo);
                    if (this.inputNeedsPadding && /\\ $/.test(raw)) raw = raw.slice(0, -1);
                    const value = shown(raw);
                    this.input.value = value;
                    this.inputValue = value;
                    this.input.setSelectionRange(value.length, value.length);
                }
                this.input?.focus();
            },
            focusToolbar: () => this.toolbar.querySelector<HTMLButtonElement>("button")?.focus(),
        }));
        input.addEventListener("paste", event => this.paste(event));
        input.focus();
        const caret = edge === "start" ? 0 : edge === "end" ? input.value.length : Math.min(offset, input.value.length);
        input.setSelectionRange(caret, caret);
    }

    private finishComposition(input: HTMLInputElement, rebuild = true): void {
        this.composing = false;
        const remote = this.compositionRemote;
        this.compositionRemote = undefined;
        if (remote) {
            const offset = this.compositionBase.indexOf(remote.before);
            if (offset >= 0) {
                const change = stringChange(remote.before, remote.after);
                const external = ChangeSet.of({ from: offset + change.from, to: offset + change.to, insert: change.insert }, this.compositionBase.length);
                const local = ChangeSet.of(stringChange(this.compositionBase, input.value), this.compositionBase.length);
                const mapped = external.map(local);
                const start = mapped.mapPos(input.selectionStart ?? 0);
                const end = mapped.mapPos(input.selectionEnd ?? start);
                input.value = mapped.apply(Text.of([input.value])).toString();
                input.setSelectionRange(start, end);
            }
        }
        if (this.pendingRebuild) {
            this.pendingRebuild = false;
            if (rebuild) this.rebuildWithInput();
        }
        this.commit();
    }

    private commit(): void {
        if (!this.input || this.view.state.readOnly) return;
        const cell = this.table.rows[this.row]?.cells[this.column];
        if (!cell || this.inputValue === this.input.value) return;
        const value = this.input.value;
        const encoded = encodeTablePipes(value.replace(/\r\n|\r|\n/g, " "));
        let from = this.inputFrom;
        let to = this.inputTo;
        let insert = encoded;
        if (cell.missing) {
            const change = editCell(this.table, this.row, this.column, value)[0];
            if (!change) return;
            from = change.from;
            to = change.to;
            insert = change.insert;
            this.inputFrom = from + insert.length - encoded.length - (this.table.rows[this.row]!.trailingPipe ? 2 : 0);
            this.inputNeedsPadding = false;
        } else {
            const slashes = /\\+$/.exec(encoded)?.[0].length ?? 0;
            if (this.inputNeedsPadding && slashes % 2 === 1) insert += " ";
        }
        this.inputTo = this.inputFrom + encoded.length + (insert.length > encoded.length && !cell.missing ? 1 : 0);
        this.inputValue = value;
        this.writingCell = true;
        try { this.apply([{ from, to, insert }], "input.type"); }
        finally { this.writingCell = false; }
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
            }), annotations: [Transaction.userEvent.of(userEvent), tableCellChange.of(true)] });
        } finally { this.local = false; }
    }

    private addRow(column = this.column): void {
        this.pending = { row: this.row + 1, column };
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
            const cell = this.table.rows[this.row]?.cells[this.column];
            if (this.input && cell) {
                this.inputValue = shown(cell.content);
                this.input.value = this.inputValue;
                this.inputFrom = cell.from;
                this.inputTo = cell.to;
                this.inputNeedsPadding = !cell.missing && cell.to === cell.segmentTo && cell.segmentTo < this.table.rows[this.row]!.to;
                this.input.setSelectionRange(this.inputValue.length, this.inputValue.length);
            }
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
            this.view.dispatch({
                changes: { from: this.table.to, insert: this.view.state.lineBreak },
                selection: { anchor },
                annotations: [Transaction.userEvent.of("input.type"), tableCellChange.of(true)],
            });
            this.disableEditing();
            this.view.focus();
            return;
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
        this.compositionRemote = undefined;
        this.pendingRebuild = false;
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
