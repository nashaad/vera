import { ChangeSet, Compartment, EditorState, Prec, type Extension, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
    colEditor,
    embeds,
    emphasisKeys,
    imagePreview,
    imageResolver,
    keepSource,
    mountMarkdownEditor,
    mouseSelection,
    navigation,
    notePreview,
    notesFlavor,
    refreshPreview,
    tableGrid,
    wikiLinks,
    type EmbedOptions,
    type KeepSource,
    type MarkdownEditorHandle,
} from "@corvines/markdown-editor";
import { lineSeparator, remoteChange, separatorCompartment } from "../../../packages/notes/src/editor.ts";
import { applyRemoteChange } from "../../../packages/notes/src/remote.ts";
import { liftIds } from "../../../src/sdk/notes-core.ts";
import type { NoteTextChange } from "../types.ts";
import type { SaveBuffer } from "./save-loop.ts";
import type { ConflictText } from "./conflict-buffer.ts";
import { sourceChangeSet } from "./source-change-set.ts";
import { tableGridNames } from "./table-shim.ts";

interface EditorBufferOptions extends EmbedOptions {
    source?: boolean;
    keepSource?: KeepSource;
    // Turns a relative image path into a URL the page can load.
    imageUrl?: (path: string) => string;
    onSourceTransaction?: (changes: readonly NoteTextChange[], oldText: ConflictText) => void;
}

function preview(options: EditorBufferOptions): Extension[] {
    const url = options.imageUrl ?? ((path: string) => path);
    return [
        imageResolver.of(url),
        notePreview,
        tableGrid,
        tableGridNames,
        colEditor,
        imagePreview({ store: async () => null, resolve: url }),
        wikiLinks,
        embeds(options),
    ];
}

export class EditorBuffer implements SaveBuffer {
    readonly view: EditorView;
    private readonly editor: MarkdownEditorHandle;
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
        this.editor = mountMarkdownEditor(parent, {
            value: text,
            flavour: notesFlavor,
            sourceMode: options.source ?? false,
            extensions: [
                separatorCompartment.of(EditorState.lineSeparator.of(lineSeparator(text))),
                EditorState.allowMultipleSelections.of(true),
                Prec.high(this.editability.of([])),
                Prec.highest(emphasisKeys),
                navigation,
                Prec.highest(mouseSelection),
                options.keepSource ? keepSource.of(options.keepSource) : [],
                options.source ? [] : preview(options),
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
                        options.onSourceTransaction?.(changes, sourceText(transaction.startState));
                        this.record(transaction, changes);
                        if (!transaction.annotation(remoteChange)) changed = true;
                    }
                    if (changed) onChange();
                }),
            ],
        });
        this.view = this.editor.view;
    }

    getText(): string {
        return this.view.state.sliceDoc();
    }

    sourceText(): ConflictText {
        return sourceText(this.view.state);
    }

    documentOffset(offset: number): number {
        const state = this.view.state;
        const length = state.doc.length + (state.doc.lines - 1) * (state.lineBreak.length - 1);
        const position = sourcePosition(state, offset < 0 ? Math.max(0, length + offset) : Math.min(offset, length));
        return position.position + (position.split ? 1 : 0);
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
        this.localChanges = ChangeSet.empty(this.sourceText().length);
    }

    insertionDuringSave(): NoteTextChange | undefined {
        let insertion: NoteTextChange | undefined;
        let multiple = false;
        this.localChanges?.iterChanges((from, to, _fromB, _toB, inserted) => {
            if (insertion !== undefined || from !== to) {
                multiple = true;
                return;
            }
            insertion = { from, to, insert: inserted.toString() };
        });
        return multiple ? undefined : insertion;
    }

    applyPatch(patch: readonly NoteTextChange[]): void {
        const local = this.localChanges;
        if (local === undefined) throw new Error("No save is in progress.");
        const remote = sourceChangeSet(patch, local.length);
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
        this.editor.destroy();
    }

    private record(_transaction: Transaction, changes: readonly NoteTextChange[]): void {
        const local = this.localChanges;
        if (local === undefined) return;
        this.localChanges = local.compose(sourceChangeSet(changes, local.newLength));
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

function sourceText(state: EditorState): ConflictText {
    const extra = state.lineBreak.length - 1;
    const length = state.doc.length + (state.doc.lines - 1) * extra;
    return {
        length,
        slice(from, to) {
            const startOffset = from < 0 ? Math.max(0, length + from) : Math.min(from, length);
            const endOffset = to < 0 ? Math.max(0, length + to) : Math.min(to, length);
            if (startOffset >= endOffset) return "";
            const start = sourcePosition(state, startOffset);
            const end = sourcePosition(state, endOffset);
            if (start.split && end.split && start.position === end.position) return "";
            return (start.split ? state.lineBreak.slice(1) : "")
                + state.doc.sliceString(start.position + (start.split ? 1 : 0), end.position, state.lineBreak)
                + (end.split ? state.lineBreak.slice(0, 1) : "");
        },
    };
}

function sourcePosition(state: EditorState, offset: number): { position: number; split: boolean } {
    const extra = state.lineBreak.length - 1;
    let low = 1;
    let high = state.doc.lines;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        const line = state.doc.line(mid);
        if (line.from + (mid - 1) * extra <= offset) low = mid;
        else high = mid - 1;
    }
    const line = state.doc.line(low);
    const within = offset - (line.from + (low - 1) * extra);
    return { position: line.from + Math.min(within, line.length), split: within > line.length };
}

function sourceOffset(state: EditorState, position: number): number {
    const line = state.doc.lineAt(position);
    return position + (line.number - 1) * (state.lineBreak.length - 1);
}

export function refreshImageSources(view: EditorView): void {
    view.dispatch({ effects: refreshPreview.of(null) });
}
