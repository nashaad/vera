import { lineDiff } from "./core/diff.ts";
import type { NoteTextChange } from "./types.ts";

interface PendingChange {
    from: number;
    to: number;
    insert: string;
}

export function noteChanges(before: string, after: string): NoteTextChange[] {
    const changes: NoteTextChange[] = [];
    let position = 0;
    let pending: PendingChange | undefined;
    for (const part of lineDiff(before, after)) {
        if (part.added) {
            pending ??= { from: position, to: position, insert: "" };
            pending.insert += part.value;
        } else if (part.removed) {
            pending ??= { from: position, to: position, insert: "" };
            position += part.value.length;
            pending.to = position;
        } else {
            if (pending !== undefined) changes.push(pending);
            pending = undefined;
            position += part.value.length;
        }
    }
    if (pending !== undefined) changes.push(pending);
    return changes;
}

export function splitsTextPair(text: string, offset: number): boolean {
    if (offset <= 0 || offset >= text.length) return false;
    const left = text.charCodeAt(offset - 1);
    const right = text.charCodeAt(offset);
    return (left === 0x0d && right === 0x0a)
        || (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff);
}

export function refineNoteChanges(before: string, changes: readonly NoteTextChange[]): NoteTextChange[] {
    const refined: NoteTextChange[] = [];
    for (const change of changes) {
        let from = change.from;
        let to = change.to;
        let start = 0;
        let end = change.insert.length;
        while (from < to && start < end && before[from] === change.insert[start]) { from++; start++; }
        while (from < to && start < end && before[to - 1] === change.insert[end - 1]) { to--; end--; }
        while (from > change.from && start > 0 && (splitsTextPair(before, from) || splitsTextPair(change.insert, start))) {
            from--;
            start--;
        }
        while (to < change.to && end < change.insert.length && (splitsTextPair(before, to) || splitsTextPair(change.insert, end))) {
            to++;
            end++;
        }
        if (from !== to || start !== end) refined.push({ from, to, insert: change.insert.slice(start, end) });
    }
    return refined;
}
