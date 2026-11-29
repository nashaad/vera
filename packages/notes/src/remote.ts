import { ChangeSet, EditorState, Text, Transaction, type ChangeSpec, type StateEffect } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { remoteChange, separatorCompartment } from "./editor";

export interface SourceChange {
    from: number;
    to: number;
    insert: string;
}

interface Boundary {
    source: number;
    document: number;
}

interface ChangeGroup {
    from: Boundary;
    to: Boundary;
    changes: SourceChange[];
}

function boundary(state: EditorState, position: number, end: boolean): Boundary {
    const extra = state.lineBreak.length - 1;
    let low = 1;
    let high = state.doc.lines;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        const line = state.doc.line(middle);
        const start = line.from + (middle - 1) * extra;
        if (start <= position) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    const line = state.doc.line(low);
    const start = line.from + (low - 1) * extra;
    const lineEnd = start + line.length;
    if (position <= lineEnd) {
        return { source: position, document: line.from + position - start };
    }
    return end
        ? { source: lineEnd + state.lineBreak.length, document: line.to + 1 }
        : { source: lineEnd, document: line.to };
}

export function applyRemoteChange(view: EditorView, changes: readonly SourceChange[]): void {
    if (changes.length === 0) {
        return;
    }
    const state = view.state;
    const length = state.doc.length + (state.doc.lines - 1) * (state.lineBreak.length - 1);
    const ordered = [...changes].sort((left, right) => left.from - right.from || left.to - right.to);
    let lastEnd = 0;
    const groups: ChangeGroup[] = [];
    for (const change of ordered) {
        if (!Number.isInteger(change.from) || !Number.isInteger(change.to)
            || change.from < lastEnd || change.to < change.from || change.to > length
            || typeof change.insert !== "string") {
            throw new RangeError("Invalid or overlapping remote changes");
        }
        lastEnd = change.to;
        const from = boundary(state, change.from, false);
        const to = boundary(state, change.to, true);
        const previous = groups.at(-1);
        if (previous && from.source <= previous.to.source) {
            previous.changes.push(change);
            if (to.source > previous.to.source) {
                previous.to = to;
            }
        } else {
            groups.push({ from, to, changes: [change] });
        }
    }
    const mapped = groups.map((group) => {
        const original = state.sliceDoc(group.from.document, group.to.document);
        const parts: string[] = [];
        let cursor = group.from.source;
        for (const change of group.changes) {
            parts.push(original.slice(cursor - group.from.source, change.from - group.from.source));
            parts.push(change.insert);
            cursor = change.to;
        }
        parts.push(original.slice(cursor - group.from.source));
        return {
            from: group.from.document,
            to: group.to.document,
            insert: parts.join(""),
        };
    });
    let update = state.changes(mapped);
    let effects: StateEffect<unknown>[] = [];
    if (state.lineBreak === "\r\n" && mapped.some(change => /(^|[^\r])\n/.test(change.insert))) {
        const next = update.apply(state.doc);
        const normalize: ChangeSpec[] = [];
        for (let number = 1; number <= next.lines; number++) {
            const line = next.line(number);
            for (let offset = line.text.indexOf("\n"); offset !== -1; offset = line.text.indexOf("\n", offset + 1)) {
                normalize.push({ from: line.from + offset, to: line.from + offset + 1, insert: Text.of(["", ""]) });
            }
            if (number < next.lines) {
                normalize.push({ from: line.to, insert: Text.of(["\r"]) });
            }
        }
        update = update.compose(ChangeSet.of(normalize, next.length));
        effects = [separatorCompartment.reconfigure(EditorState.lineSeparator.of("\n"))];
    }
    view.dispatch({
        changes: update,
        effects,
        annotations: [Transaction.addToHistory.of(false), remoteChange.of(true)],
    });
}
