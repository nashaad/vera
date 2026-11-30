import { diffArrays } from "diff";
import type { NoteConflict } from "./types.ts";

export interface ConflictLocation {
    readonly index: number;
    readonly count: number;
    readonly touched: boolean;
    readonly currentText: string;
}

export function conflictLines(text: string): string[] {
    return text === "" ? [] : text.split("\n").map((line) => line.endsWith("\r") ? line.slice(0, -1) : line);
}

export function locateConflict(conflict: Pick<NoteConflict, "at" | "kept">, original: string, current: string): ConflictLocation | undefined {
    const old = conflictLines(original);
    const next = conflictLines(current);
    const kept = conflictLines(conflict.kept);
    const at = conflict.at;
    if (at == null || !Number.isSafeInteger(at) || at < 0 || at > old.length || old.slice(at, at + kept.length).join("\n") !== kept.join("\n")) return undefined;
    let a = 0;
    let b = 0;
    let index = -1;
    let touched = false;
    const changed: string[] = [];
    for (const part of diffArrays(old, next)) {
        const n = part.value.length;
        if (part.added) {
            if (kept.length === 0 ? a >= at - 1 && a <= at + 1 : a > at && a < at + kept.length) {
                touched = true;
                changed.push(...part.value);
            }
            b += n;
        } else if (part.removed) {
            if (index < 0 && at >= a && at < a + n) index = b;
            if (kept.length === 0 ? a < at + 1 && a + n > at - 1 : a < at + kept.length && a + n > at) touched = true;
            a += n;
        } else {
            if (index < 0 && at >= a && at < a + n) index = b + at - a;
            a += n;
            b += n;
        }
    }
    if (index < 0) index = Math.min(b, next.length);
    return { index, count: kept.length, touched, currentText: kept.length === 0 ? changed.join("\n") : next.slice(index, index + kept.length).join("\n") };
}
