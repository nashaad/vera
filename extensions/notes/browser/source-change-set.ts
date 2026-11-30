import { ChangeSet, Text } from "@codemirror/state";
import type { NoteTextChange } from "../types.ts";

export function sourceChangeSet(changes: readonly NoteTextChange[], length: number): ChangeSet {
    // Source offsets count both CRLF code units, so inserted text must stay unsplit.
    return ChangeSet.of(changes.map(({ from, to, insert }) => ({ from, to, insert: Text.of([insert]) })), length);
}
