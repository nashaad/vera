import { ChangeSet, Compartment, EditorState, Prec, type Extension, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { remoteChange } from "../../../packages/notes/src/editor.ts";
import { applyRemoteChange, getText, mountEditor, type PreviewOptions } from "../../../packages/notes/src/index.ts";
import { liftIds } from "../../../src/sdk/notes-core.ts";
import type { NoteTextChange } from "../types.ts";
import type { SaveBuffer } from "./save-loop.ts";

interface EditorBufferOptions extends PreviewOptions {
    source?: boolean;
}

export class EditorBuffer implements SaveBuffer {
    readonly view: EditorView;
    private localChanges: ChangeSet | undefined;
    private readonly editability = new Compartment();

    constructor(
        parent: HTMLElement,
        text: string,
        onChange: () => void,
        onTransaction?: (changes: readonly NoteTextChange[], oldText: string) => void,
        extensions: readonly Extension[] = [],
        options: EditorBufferOptions = {},
    ) {
        this.view = mountEditor(parent, {
            text,
            ...options,
            extensions: [
                Prec.high(this.editability.of([])),
                ...extensions,
                EditorState.transactionFilter.of((transaction) => {
                    if (!transaction.isUserEvent("input.paste") || !transaction.docChanged) return transaction;
                    const inserted: Array<{ from: number; to: number }> = [];
                    transaction.changes.iterChanges((_from, _to, from, to) => inserted.push({ from, to }));
                    const ids = liftIds(transaction.newDoc.toString()).ids;
                    const rangeFor = (start: number, end: number) => inserted.find(range => start >= range.from && end <= range.to);
                    const markerStart = (id: (typeof ids)[number]) => id.end - id.id.length - 1;
                    const existing = new Set(ids.filter(id => !rangeFor(markerStart(id), id.end)).map(id => id.id));
                    const changes = ids.flatMap(id => {
                        const range = rangeFor(markerStart(id), id.end);
                        return range && existing.has(id.id) ? [{ from: Math.max(id.start, range.from), to: id.end }] : [];
                    });
                    return changes.length ? [transaction, { changes, sequential: true }] : transaction;
                }),
                EditorView.updateListener.of((update) => {
                    let changed = false;
                    for (const transaction of update.transactions) {
                        if (!transaction.docChanged) continue;
                        const changes = sourceChanges(transaction);
                        onTransaction?.(changes, transaction.startState.sliceDoc());
                        this.record(transaction, changes);
                        if (!transaction.annotation(remoteChange)) changed = true;
                    }
                    if (changed) onChange();
                }),
            ],
        });
    }

    getText(): string {
        return getText(this.view);
    }

    setReadOnly(readOnly: boolean): void {
        this.view.dispatch({ effects: this.editability.reconfigure(readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []) });
    }

    getSelection(): string | undefined {
        const selection = this.view.state.selection.main;
        if (selection.empty) return undefined;
        return this.view.state.doc.sliceString(selection.from, selection.to, this.view.state.lineBreak);
    }

    paragraphAt(position: number): number {
        return this.view.state.doc.lineAt(position).number - 1;
    }

    scrollToParagraph(paragraph: number, nearTop = false): void {
        const line = this.view.state.doc.line(Math.min(Math.max(paragraph + 1, 1), this.view.state.doc.lines));
        this.view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: nearTop ? "start" : "center" }) });
    }

    beginSave(): void {
        this.localChanges = ChangeSet.empty(this.getText().length);
    }

    applyPatch(patch: readonly NoteTextChange[]): void {
        const local = this.localChanges;
        if (local === undefined) throw new Error("No save is in progress.");
        const remote = ChangeSet.of(patch.map((change) => ({ ...change })), local.length);
        const mapped = remote.map(local);
        const changes: NoteTextChange[] = [];
        mapped.iterChanges((from, to, _fromB, _toB, inserted) => {
            changes.push({ from, to, insert: inserted.toString() });
        });
        this.localChanges = undefined;
        applyRemoteChange(this.view, changes);
    }

    endSave(): void {
        this.localChanges = undefined;
    }

    applyRemote(changes: readonly NoteTextChange[]): void {
        applyRemoteChange(this.view, changes);
    }

    applyReplacement(text: string): void {
        applyRemoteChange(this.view, [{ from: 0, to: this.getText().length, insert: text }]);
    }

    destroy(): void {
        this.view.destroy();
    }

    private record(_transaction: Transaction, changes: readonly NoteTextChange[]): void {
        const local = this.localChanges;
        if (local === undefined) return;
        this.localChanges = local.compose(ChangeSet.of(changes, local.newLength));
    }
}

function sourceChanges(transaction: Transaction): NoteTextChange[] {
    const state = transaction.startState;
    const changes: NoteTextChange[] = [];
    transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
        changes.push({
            from: sourceOffset(state, from),
            to: sourceOffset(state, to),
            insert: inserted.sliceString(0, inserted.length, state.lineBreak),
        });
    });
    return changes;
}

function sourceOffset(state: EditorState, position: number): number {
    const line = state.doc.lineAt(position);
    return position + (line.number - 1) * (state.lineBreak.length - 1);
}
