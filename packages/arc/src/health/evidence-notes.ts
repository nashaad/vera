import type { HealthNote } from "./report-types.ts";
import { byteLength, cutAtBoundary, fenced, oneLine } from "./text.ts";

const smallestUsefulNoteBytes = 200;
const noteOverheadBytes = 40;

export interface NotesText {
    text: string;
    shortened: string[];
    omitted: string[];
}

// Shortest notes are settled first, so what they leave unused goes to the longer ones.
export function notesText(notes: HealthNote[], allowanceBytes: number): NotesText {
    const shortened: string[] = [];
    const omitted: string[] = [];
    const blocks = new Map<HealthNote, string>();
    let remaining = allowanceBytes;
    const bySize = [...notes].sort((a, b) => byteLength(a.text) - byteLength(b.text) || compare(a.id, b.id));
    bySize.forEach((note, index) => {
        const share = Math.floor(Math.max(0, remaining) / (bySize.length - index)) - noteOverheadBytes;
        if (share < smallestUsefulNoteBytes && byteLength(note.text) > share) {
            omitted.push(note.id);
            return;
        }
        const cut = cutAtBoundary(note.text, share);
        if (cut.shortened) shortened.push(note.id);
        const block = noteBlock(note, cut.text);
        blocks.set(note, block);
        remaining -= byteLength(block) + 1;
    });
    const ordered = notes.flatMap(note => blocks.get(note) ?? []);
    const left = omitted.length === 0 ? "" : `\n${omitted.length} selected notes did not fit and are left out.`;
    const text = ordered.length === 0 && omitted.length === 0 ? "" : `${ordered.join("\n\n")}${left}`;
    return { text, shortened: shortened.sort(compare), omitted: omitted.sort(compare) };
}

function noteBlock(note: HealthNote, text: string): string {
    return fenced(`The user's note ${oneLine(note.id, 80)}:`, `${oneLine(note.title, 120)}\n\n${text}`);
}

function compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
