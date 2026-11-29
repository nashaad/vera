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
