import { locateConflict } from "../conflict-anchor.ts";
import type { NoteConflict } from "../types.ts";

export interface LoadedConflict {
    readonly conflict: NoteConflict;
    readonly placement: ConflictPlacement | undefined;
}

export interface ConflictPlacement {
    readonly from: number;
    readonly to: number;
    readonly touched: boolean;
}

export function placeConflict(conflict: NoteConflict, original: string, current: string): ConflictPlacement | undefined {
    const location = locateConflict(conflict, original, current);
    if (location === undefined) return undefined;
    const offsets = [0];
    for (let index = 0; index < current.length; index++) {
        if (current[index] === "\n") offsets.push(index + 1);
    }
    const from = offsets[location.index] ?? current.length;
    const to = location.count === 0 ? from : offsets[location.index + location.count] ?? current.length;
    return { from, to, touched: location.touched };
}

export function conflictAnchor(text: string, from: number, to: number): number {
    let end = to;
    if (end > from && text[end - 1] === "\n") end--;
    if (end > from && text[end - 1] === "\r") end--;
    return text.slice(0, end).replace(/\r\n/g, "\n").length;
}

export function draftText(text: string): string {
    return text.replace(/\r?\n$/, "");
}
