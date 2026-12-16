import { diffWordsWithSpace } from "diff";
import { isolateHistory, redoDepth, undoDepth } from "@codemirror/commands";
import { EditorState, StateEffect, StateField, Transaction, type Extension, type TransactionSpec } from "@codemirror/state";

export interface Edit {
    from: number;
    to: number;
    insert: string;
}

export interface AdoptGate {
    draft: string;
    baseText: string;
    conflicted: boolean;
    reviewOpen: boolean;
    busy: boolean;
}

// Saved text replaces a clean draft only when the editor has nothing to lose.
export function adoptsIncoming(gate: AdoptGate): boolean {
    return !gate.busy && !gate.reviewOpen && !gate.conflicted && gate.draft === gate.baseText;
}

// Minimal edits keep the selection mapped through the change, so the caret stays on the same text.
export function incomingTransaction(state: EditorState, text: string): TransactionSpec | undefined {
    const current = state.doc.toString();
    if (current === text) return undefined;
    return { changes: edits(current, text), annotations: [Transaction.addToHistory.of(false), isolateHistory.of("full")], effects: adopted.of(null) };
}

// Undo and redo stop at an adopted change: history from before it no longer matches the text.
const adopted = StateEffect.define<null>();

interface Floor {
    undo: number;
    redo: number;
}

const floor = StateField.define<Floor>({
    create: () => ({ undo: 0, redo: 0 }),
    update(value, tr) {
        if (tr.effects.some(effect => effect.is(adopted))) {
            return { undo: undoDepth(tr.startState), redo: redoDepth(tr.startState) };
        }
        // A fresh edit clears the redo stack, so nothing older is left to guard.
        if (tr.docChanged && !tr.isUserEvent("undo") && !tr.isUserEvent("redo") && tr.annotation(Transaction.addToHistory) !== false) {
            return { ...value, redo: 0 };
        }
        return value;
    },
});

const blockStaleHistory = EditorState.transactionFilter.of(tr => {
    const { undo, redo } = tr.startState.field(floor);
    if (tr.isUserEvent("undo") && undoDepth(tr.startState) <= undo) return [];
    if (tr.isUserEvent("redo") && redoDepth(tr.startState) <= redo) return [];
    return tr;
});

export const historyBoundary: Extension = [floor, blockStaleHistory];

export function edits(base: string, next: string): Edit[] {
    const changes: Edit[] = [];
    let offset = 0;
    let previous: Edit | undefined;
    for (const part of diffWordsWithSpace(base, next)) {
        if (!part.added && !part.removed) {
            offset += part.value.length;
            previous = undefined;
            continue;
        }
        if (!previous) {
            previous = { from: offset, to: offset, insert: "" };
            changes.push(previous);
        }
        if (part.added) previous.insert += part.value;
        else {
            offset += part.value.length;
            previous.to = offset;
        }
    }
    return changes;
}

export function same(a: Edit, b: Edit) {
    return a.from === b.from && a.to === b.to && a.insert === b.insert;
}

function inspectEdits(localEdits: Edit[], change: Edit) {
    let offset = 0;
    for (const local of localEdits) {
        if (same(local, change)) return { state: "applied" } as const;
        if (local.to <= change.from && local.from < change.from) {
            offset += local.insert.length - (local.to - local.from);
        } else if (!(local.from >= change.to && local.from > change.from)) {
            return { state: "overlap", local } as const;
        }
    }
    return { state: "ready", from: change.from + offset, to: change.to + offset } as const;
}

export function inspectDraft(base: string, draft: string, change: Edit) {
    return inspectEdits(edits(base, draft), change);
}

export function applyIncoming(base: string, latest: string, draft: string, shown: Edit) {
    if (!edits(base, latest).some(edit => same(edit, shown))) return { state: "stale" } as const;
    return inspectDraft(base, draft, shown);
}

export function rebaseDraft(base: string, draft: string, saved: string): string | undefined {
    const savedEdits = edits(base, saved);
    const changes: Edit[] = [];
    for (const edit of edits(base, draft)) {
        const position = inspectEdits(savedEdits, edit);
        if (position.state === "overlap") return undefined;
        if (position.state === "ready") changes.push({from:position.from, to:position.to, insert:edit.insert});
    }
    let result = saved;
    for (let i = changes.length - 1; i >= 0; i--) {
        const change = changes[i];
        result = result.slice(0, change.from) + change.insert + result.slice(change.to);
    }
    return result;
}

export function hunks(base: string, latest: string): Edit[][] {
    const result: Edit[][] = [];
    for (const edit of edits(base, latest)) {
        const previous = result.at(-1);
        const opener = previous?.[0];
        const paired = opener && previous.length === 1 && opener.insert === edit.insert
            && opener.to === opener.from && edit.to === edit.from
            && /^(\*\*|__|~~|`)$/.test(edit.insert)
            && !base.slice(opener.to, edit.from).includes("\n");
        if (paired) previous.push(edit);
        else result.push([edit]);
    }
    return result;
}

export function preview(base: string, group: Edit[]) {
    const start = base.lastIndexOf("\n", group[0].from - 1) + 1;
    const end = base.indexOf("\n", group.at(-1)!.to);
    const before = base.slice(start, end < 0 ? base.length : end);
    let after = before;
    for (const e of [...group].reverse()) {
        after = after.slice(0, e.from-start) + e.insert + after.slice(e.to-start);
    }
    return { before, after };
}
