import { diffArrays, diffLines, diffWordsWithSpace } from "diff";
import type { ChangeObject } from "diff";

export interface DiffHunk<T> {
    start: number;
    end: number;
    replacement: T[];
}

export function lineDiff(before: string, after: string): ChangeObject<string>[] {
    return diffLines(before, after);
}

export function wordDiff(before: string, after: string): ChangeObject<string>[] {
    return diffWordsWithSpace(before, after);
}

export function lines(text: string): string[] {
    return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

export function words(text: string): string[] {
    return text.match(/\s+|[^\s]+/gu) ?? [];
}

export function diffHunks<T>(before: T[], after: T[], comparator?: (left: T, right: T) => boolean): DiffHunk<T>[] {
    const changes = comparator ? diffArrays(before, after, { comparator }) : diffArrays(before, after);
    const hunks: DiffHunk<T>[] = [];
    let position = 0;
    let pending: DiffHunk<T> | undefined;

    const flush = () => {
        if (!pending) return;
        const removed = pending.end - pending.start;
        if (removed > 1 && removed === pending.replacement.length) {
            for (let index = 0; index < removed; index++) {
                hunks.push({
                    start: pending.start + index,
                    end: pending.start + index + 1,
                    replacement: [pending.replacement[index]!],
                });
            }
        } else {
            hunks.push(pending);
        }
        pending = undefined;
    };

    for (const change of changes) {
        if (!change.added && !change.removed) {
            flush();
            position += change.value.length;
            continue;
        }
        pending ??= { start: position, end: position, replacement: [] };
        if (change.removed) {
            position += change.value.length;
            pending.end = position;
        } else {
            for (const value of change.value) pending.replacement.push(value);
        }
    }
    flush();
    return hunks;
}
