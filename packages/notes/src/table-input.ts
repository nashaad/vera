import { syntaxTree } from "@codemirror/language";
import { EditorState, type Transaction } from "@codemirror/state";
import { parseTable, type Table } from "./table-parse";
import { tableCellChange, tableSource } from "./table-state";

export function tableEndingAt(state: EditorState, position: number): Table | null {
    if (position < 0 || position > state.doc.length) return null;
    let node = syntaxTree(state).resolveInner(position, -1);
    while (node.parent && node.name !== "Table") node = node.parent;
    if (node.name !== "Table" || node.parent?.name !== "Document") return null;
    const from = state.doc.lineAt(node.from).from;
    const to = state.doc.lineAt(node.to).to;
    if (to !== position) return null;
    return parseTable(state.doc.sliceString(from, to), from);
}

export function tableInput(keepSource?: (from: number, to: number) => boolean) {
    return EditorState.transactionFilter.of((transaction: Transaction) => {
        if (!transaction.docChanged || !transaction.isUserEvent("input") || transaction.annotation(tableCellChange)) return transaction;
        const state = transaction.startState;
        if (!state.selection.main.empty) return transaction;
        let change: { from: number; to: number; insertedFrom: number; text: string } | undefined;
        let multiple = false;
        transaction.changes.iterChanges((from, to, insertedFrom, _insertedTo, inserted) => {
            if (change) multiple = true;
            else change = { from, to, insertedFrom, text: inserted.toString() };
        });
        if (!change || multiple || change.from !== change.to || change.from !== state.selection.main.head) return transaction;
        const line = state.doc.lineAt(change.from);
        if (line.length !== 0 || line.number === 1 || !change.text || /^[|\r\n]/.test(change.text)) return transaction;
        const table = tableEndingAt(state, state.doc.line(line.number - 1).to);
        if (!table || !table.rows.every(row => row.leadingPipe)) return transaction;
        const source = state.field(tableSource, false);
        if ((source && source.from <= table.to && source.to >= table.from) || keepSource?.(table.from, table.to)) return transaction;
        return [transaction, { changes: { from: change.insertedFrom, insert: state.lineBreak }, sequential: true }];
    });
}
