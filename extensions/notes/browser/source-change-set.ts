import { ChangeSet, Text } from "@codemirror/state";
import type { NoteTextChange } from "../types.ts";

interface SourceRange {
    readonly from: number;
    readonly to: number;
}

export function sourceChangeSet(changes: readonly NoteTextChange[], length: number): ChangeSet {
    // Source offsets count both CRLF code units, so inserted text must stay unsplit.
    return ChangeSet.of(changes.map(({ from, to, insert }) => ({ from, to, insert: Text.of([insert]) })), length);
}

export function mapConflictRange(mapped: ChangeSet, range: SourceRange): SourceRange {
    const from = mapped.mapPos(range.from, 1);
    const to = range.from === range.to ? from : mapped.mapPos(range.to, -1);
    return { from, to };
}
