import type { NoteTextChange } from "./types.ts";

export function textFingerprint(text: string): { length: number; hash: string } {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return { length: text.length, hash: (hash >>> 0).toString(16).padStart(8, "0") };
}

export function singleTextChange(before: string, after: string): NoteTextChange {
    let from = 0;
    while (from < before.length && from < after.length && before[from] === after[from]) from++;
    let to = before.length;
    let end = after.length;
    while (to > from && end > from && before[to - 1] === after[end - 1]) { to--; end--; }
    return { from, to, insert: after.slice(from, end) };
}

export function applyTextChange(text: string, change: NoteTextChange): string {
    if (!Number.isSafeInteger(change.from) || !Number.isSafeInteger(change.to) || change.from < 0
        || change.to < change.from || change.to > text.length || typeof change.insert !== "string") {
        throw new RangeError("invalid text change");
    }
    return text.slice(0, change.from) + change.insert + text.slice(change.to);
}
