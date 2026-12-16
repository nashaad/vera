import type { DragPayload } from "../workbench/drag.tsx";

export const NOTE_DRAG_TYPE = "notes.note";

const TITLE_LIMIT = 80;

// The reference a note leaves in the composer: its title and id, never its body.
// Quotes, control characters and line breaks are removed from the title, so the quoted
// title always ends at its closing quote and the id that follows is the note's own.
export function noteReference(title: string, id: string): string {
    const plain = title
        .replace(/"/g, "'")
        .replace(/[\p{Cc}\s]+/gu, " ")
        .trim();
    const label = [...plain].slice(0, TITLE_LIMIT).join("").trim();
    return `Note "${label.length > 0 ? label : "Untitled"}" (id ${id})`;
}

export function isNoteDrag(payload: DragPayload): boolean {
    return payload.kind === "item" && payload.type === NOTE_DRAG_TYPE;
}

export interface ReferenceInsert {
    // The whole text after the insertion.
    readonly text: string;
    // The range of the original text that is replaced.
    readonly from: number;
    readonly to: number;
    // What goes into the range, with the spaces it needs.
    readonly inserted: string;
    // The caret position after the insertion.
    readonly caret: number;
}

// Replaces the range between start and end with the reference. A caret inside a word moves to
// the end of that word first, so the word is not split. A space goes before the reference when
// the text before it is not whitespace, and after it when the text after it is not whitespace.
export function insertReference(text: string, start: number, end: number, reference: string): ReferenceInsert {
    let from = clampIndex(Math.min(start, end), text.length);
    let to = clampIndex(Math.max(start, end), text.length);
    if (from === to && from > 0 && from < text.length && !isSpace(text[from - 1]) && !isSpace(text[from])) {
        while (to < text.length && !isSpace(text[to])) to += 1;
        from = to;
    }
    const before = text.slice(0, from);
    const after = text.slice(to);
    const lead = before.length > 0 && !isSpace(before[before.length - 1]) ? " " : "";
    const trail = after.length === 0 || !isSpace(after[0]) ? " " : "";
    const inserted = `${lead}${reference}${trail}`;
    return { text: `${before}${inserted}${after}`, from, to, inserted, caret: before.length + inserted.length };
}

function isSpace(char: string | undefined): boolean {
    return char !== undefined && /\s/.test(char);
}

function clampIndex(index: number, length: number): number {
    if (!Number.isFinite(index)) return length;
    return Math.min(Math.max(0, Math.trunc(index)), length);
}
