import { StateEffect, StateField } from "@codemirror/state";

export interface TableSourceRange {
    from: number;
    to: number;
}

export const editTableSource = StateEffect.define<TableSourceRange>();

export const tableSource = StateField.define<TableSourceRange | null>({
    create: () => null,
    update(value, transaction) {
        for (const effect of transaction.effects) {
            if (effect.is(editTableSource)) return effect.value;
        }
        if (!value) return null;
        const from = transaction.changes.mapPos(value.from, -1);
        const to = transaction.changes.mapPos(value.to, 1);
        if (from >= to) return null;
        const selection = transaction.state.selection.main;
        if (selection.to < from || selection.from > to) return null;
        return { from, to };
    },
});
