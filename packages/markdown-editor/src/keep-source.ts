import { Facet, StateEffect, type EditorState, type Transaction } from "@codemirror/state";

export type KeepSource = (from: number, to: number) => boolean;

// Ranges the host wants shown as plain Markdown, such as text under a conflict box.
export const keepSource = Facet.define<KeepSource>();

export function keptSource(state: EditorState, from: number, to: number): boolean {
    for (const keep of state.facet(keepSource)) {
        if (keep(from, to)) return true;
    }
    return false;
}

export function keptLines(state: EditorState, from: number, to: number, lines: Set<number>): void {
    if (state.facet(keepSource).length === 0) return;
    const doc = state.doc;
    for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n++) {
        const line = doc.line(n);
        if (keptSource(state, line.from, line.to)) lines.add(n);
    }
}

// Rebuilds the preview after something it reads outside the document changed: kept ranges or image versions.
export const refreshPreview = StateEffect.define<null>();

export function previewStale(transaction: Transaction): boolean {
    return transaction.docChanged || !!transaction.selection || transaction.reconfigured
        || transaction.effects.some(effect => effect.is(refreshPreview));
}
