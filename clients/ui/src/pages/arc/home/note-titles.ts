import type { ArcHomeNote } from "../../../protocol/arcHomeSettings.ts";

// Names a chosen note by its title where the message only has its id. Untitled notes keep the id.
export function withNoteTitles(message: string, notes: readonly ArcHomeNote[]): string {
    return notes.reduce((text, note) => (note.title === "" ? text : text.replaceAll(note.id, note.title)), message);
}
