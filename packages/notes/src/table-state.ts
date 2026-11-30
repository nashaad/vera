import { syntaxTree } from "@codemirror/language";
import { Annotation, StateEffect, StateField, type EditorState } from "@codemirror/state";
import { remoteChange } from "./annotations";

export interface TableSourceRange {
    from: number;
    to: number;
}

export const editTableSource = StateEffect.define<TableSourceRange>();
export const tableCellChange = Annotation.define<boolean>();

function tableAt(state: EditorState, position: number): TableSourceRange | null {
    for (const side of [-1, 1] as const) {
        let node = syntaxTree(state).resolveInner(position, side);
        while (node.parent && node.name !== "Table") node = node.parent;
        if (node.name !== "Table" || node.parent?.name !== "Document") continue;
        return { from: state.doc.lineAt(node.from).from, to: state.doc.lineAt(node.to).to };
    }
    return null;
}

function retained(state: EditorState, range: TableSourceRange): boolean {
    const selection = state.selection.main;
    if (selection.from <= range.to && selection.to >= range.from) return true;
    if (!selection.empty) return false;
    const last = state.doc.lineAt(range.to);
    const line = state.doc.lineAt(selection.head);
    return line.number === last.number + 1 && line.length === 0;
}

export const tableSource = StateField.define<TableSourceRange | null>({
    create: () => null,
    update(value, transaction) {
        for (const effect of transaction.effects) {
            if (effect.is(editTableSource)) return effect.value;
        }
        if (value) {
            const from = transaction.changes.mapPos(value.from, -1);
            const to = transaction.changes.mapPos(value.to, -1);
            value = from < to ? { from, to } : null;
        }
        if (transaction.annotation(remoteChange) || transaction.annotation(tableCellChange)) return value;
        const userAction = ["input", "delete", "select", "move", "undo", "redo"]
            .some(event => transaction.isUserEvent(event));
        if (userAction && transaction.state.selection.main.empty) {
            const table = tableAt(transaction.state, transaction.state.selection.main.head);
            if (table) return table;
        }
        return value && retained(transaction.state, value) ? value : null;
    },
});
