import { conflictLines, locateConflict } from "../conflict-anchor.ts";
import { liftIds } from "../core/ids.ts";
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

export function canResolveConflict(conflict: NoteConflict, original: string, head: string): boolean {
    const location = locateConflict(conflict, original, head);
    if (location === undefined || location.touched
        || (location.count !== 0 && location.currentText !== conflictLines(conflict.kept).join("\n"))) return false;
    if (conflict.kept === "" && conflict.blockId != null
        && liftIds(head).ids.some(item => item.id === conflict.blockId)) return false;
    return true;
}

export function draftText(text: string): string {
    return text.replace(/\r?\n$/, "");
}
