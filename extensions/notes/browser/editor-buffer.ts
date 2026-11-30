import { ChangeSet, type EditorState, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { applyRemoteChange, getText, mountEditor, type EmbedResolver } from "../../../packages/notes/src/index.ts";
import type { NoteTextChange } from "../types.ts";
import type { SaveBuffer } from "./save-loop.ts";

export class EditorBuffer implements SaveBuffer {
    readonly view: EditorView;
    private localChanges: ChangeSet | undefined;

    constructor(parent: HTMLElement, text: string, onChange: () => void, resolveEmbed?: EmbedResolver) {
        this.view = mountEditor(parent, {
            text,
            onChange,
            resolveEmbed,
            extensions: [EditorView.updateListener.of((update) => {
                if (this.localChanges === undefined) return;
                for (const transaction of update.transactions) {
                    if (transaction.docChanged) this.record(transaction);
                }
            })],
        });
    }

    getText(): string {
        return getText(this.view);
    }

    getSelection(): string | undefined {
        const selection = this.view.state.selection.main;
        if (selection.empty) return undefined;
        return this.view.state.doc.sliceString(selection.from, selection.to, this.view.state.lineBreak);
    }

    paragraphAt(position: number): number {
        return this.view.state.doc.lineAt(position).number - 1;
    }

    scrollToParagraph(paragraph: number): void {
        const line = this.view.state.doc.line(Math.min(Math.max(paragraph + 1, 1), this.view.state.doc.lines));
        this.view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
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

    destroy(): void {
        this.view.destroy();
    }

    private record(transaction: Transaction): void {
        const local = this.localChanges;
        if (local === undefined) return;
        const state = transaction.startState;
        const changes: NoteTextChange[] = [];
        transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
            changes.push({
                from: sourceOffset(state, from),
                to: sourceOffset(state, to),
                insert: inserted.sliceString(0, inserted.length, state.lineBreak),
            });
        });
        this.localChanges = local.compose(ChangeSet.of(changes, local.newLength));
    }
}

function sourceOffset(state: EditorState, position: number): number {
    const line = state.doc.lineAt(position);
    return position + (line.number - 1) * (state.lineBreak.length - 1);
}
