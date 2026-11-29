import { diffHunks, lines, words } from "./diff.ts";
import type { DiffHunk } from "./diff.ts";
import { checkMergeReparse } from "./parse.ts";
import type { ReparseFailure } from "./parse.ts";

export interface MergeConflict {
    kept: string;
    base: string;
    mine: string;
    suggested: string | null;
}

export interface MergeSuccess {
    ok: true;
    text: string;
    conflicts: MergeConflict[];
}

export interface MergeFailure {
    ok: false;
    error: "invalid_merge";
    failures: ReparseFailure[];
}

export type MergeResult = MergeSuccess | MergeFailure;

interface TokenConflict<T> {
    kept: T[];
    base: T[];
    mine: T[];
}

interface TokenMerge<T> {
    values: T[];
    conflicts: TokenConflict<T>[];
}

function append<T>(output: T[], values: readonly T[]): void {
    for (const value of values) output.push(value);
}

function sameValues<T>(left: readonly T[], right: readonly T[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index]);
}

function isInsert<T>(hunk: DiffHunk<T>): boolean {
    return hunk.start === hunk.end;
}

function overlaps<T>(left: DiffHunk<T>, right: DiffHunk<T>): boolean {
    if (isInsert(left) && isInsert(right)) return left.start === right.start;
    if (isInsert(left)) return right.start < left.start && left.start < right.end;
    if (isInsert(right)) return left.start < right.start && right.start < left.end;
    return left.start < right.end && right.start < left.end;
}

function inside<T>(hunk: DiffHunk<T>, start: number, end: number): boolean {
    if (isInsert(hunk)) return start < hunk.start && hunk.start < end;
    return hunk.start < end && start < hunk.end;
}

function renderRange<T>(base: T[], start: number, end: number, hunks: DiffHunk<T>[]): T[] {
    const result: T[] = [];
    let position = start;
    for (const hunk of hunks) {
        append(result, base.slice(position, hunk.start));
        append(result, hunk.replacement);
        position = hunk.end;
    }
    append(result, base.slice(position, end));
    return result;
}

function mergeTokens<T>(base: T[], mine: T[], head: T[]): TokenMerge<T> {
    const myHunks = diffHunks(base, mine);
    const headHunks = diffHunks(base, head);
    const result: T[] = [];
    const conflicts: TokenConflict<T>[] = [];
    let myIndex = 0;
    let headIndex = 0;
    let position = 0;

    while (myIndex < myHunks.length || headIndex < headHunks.length) {
        const myHunk = myHunks[myIndex];
        const headHunk = headHunks[headIndex];

        if (myHunk && headHunk && myHunk.start === headHunk.start && myHunk.end === headHunk.end
            && sameValues(myHunk.replacement, headHunk.replacement)) {
            append(result, base.slice(position, headHunk.start));
            append(result, headHunk.replacement);
            position = headHunk.end;
            myIndex++;
            headIndex++;
            continue;
        }

        if (myHunk && headHunk && overlaps(myHunk, headHunk)) {
            append(result, base.slice(position, Math.min(myHunk.start, headHunk.start)));
            if (isInsert(myHunk) && isInsert(headHunk)) {
                append(result, headHunk.replacement);
                append(result, myHunk.replacement);
                position = myHunk.start;
                myIndex++;
                headIndex++;
                continue;
            }

            const start = Math.min(myHunk.start, headHunk.start);
            let end = Math.max(myHunk.end, headHunk.end);
            const mineGroup = [myHunk];
            const headGroup = [headHunk];
            myIndex++;
            headIndex++;
            let extended = true;
            while (extended) {
                extended = false;
                while (myIndex < myHunks.length && inside(myHunks[myIndex]!, start, end)) {
                    const next = myHunks[myIndex++]!;
                    mineGroup.push(next);
                    end = Math.max(end, next.end);
                    extended = true;
                }
                while (headIndex < headHunks.length && inside(headHunks[headIndex]!, start, end)) {
                    const next = headHunks[headIndex++]!;
                    headGroup.push(next);
                    end = Math.max(end, next.end);
                    extended = true;
                }
            }
            const kept = renderRange(base, start, end, headGroup);
            const incoming = renderRange(base, start, end, mineGroup);
            append(result, kept);
            if (!sameValues(kept, incoming)) {
                conflicts.push({ kept, base: base.slice(start, end), mine: incoming });
            }
            position = end;
            continue;
        }

        const takeHead = headHunk !== undefined && (
            myHunk === undefined
            || headHunk.start < myHunk.start
            || (headHunk.start === myHunk.start && isInsert(headHunk))
        );
        const next = takeHead ? headHunk! : myHunk!;
        append(result, base.slice(position, next.start));
        append(result, next.replacement);
        position = next.end;
        if (takeHead) headIndex++;
        else myIndex++;
    }
    append(result, base.slice(position));
    return { values: result, conflicts };
}

function commonLineEnding(values: string[]): string {
    let ending: string | undefined;
    for (const value of values) {
        if (!value) continue;
        const match = value.match(/\r?\n$/);
        if (!match) return "";
        if (ending !== undefined && ending !== match[0]) return "";
        ending = match[0];
    }
    return ending ?? "";
}

function wordSuggestion(base: string, mine: string, head: string): string | null {
    if (mine === head) return mine;
    const result = mergeTokens(words(base), words(mine), words(head));
    return result.conflicts.length === 0 ? result.values.join("") : null;
}

export function merge3(base: string, mine: string, head: string): MergeResult {
    if (mine === head) return { ok: true, text: head, conflicts: [] };
    const merged = mergeTokens(lines(base), lines(mine), lines(head));
    const conflicts = merged.conflicts.map((conflict): MergeConflict => {
        const kept = conflict.kept.join("");
        const original = conflict.base.join("");
        const incoming = conflict.mine.join("");
        const suggestion = wordSuggestion(original, incoming, kept);
        const ending = commonLineEnding([kept, original, incoming]);
        const trimEnding = (value: string) => ending && value.endsWith(ending)
            ? value.slice(0, -ending.length)
            : value;
        return {
            kept: trimEnding(kept),
            base: trimEnding(original),
            mine: trimEnding(incoming),
            suggested: suggestion === null ? null : trimEnding(suggestion),
        };
    });
    const text = merged.values.join("");
    const failures = checkMergeReparse(text, head, mine);
    if (failures.length) return { ok: false, error: "invalid_merge", failures };
    return { ok: true, text, conflicts };
}
