import { diffHunks, lines } from "./diff.ts";
import type { DiffHunk } from "./diff.ts";
import type { IdLineSpan, LiftedIds } from "./ids.ts";
import { align, identityLine } from "./provenance.ts";
import type { MergeLine } from "./provenance.ts";

interface Correspondence {
    excluded: Set<number>;
    targets: Map<number, number>;
    conflicts: IdLineSpan[];
    noSuggestions: IdLineSpan[];
    strippedIds: string[];
}

interface HunkMatch {
    ambiguous: boolean;
    survivors: Map<number, number> | null;
}

function body(text: string): string {
    return text.replace(/\r?\n$/, "");
}

function positions(tokens: readonly MergeLine[]): Map<string, number[]> {
    const result = new Map<string, number[]>();
    for (const [index, token] of tokens.entries()) {
        const text = body(token.text);
        if (!text.trim()) continue;
        const found = result.get(text) ?? [];
        found.push(index);
        result.set(text, found);
    }
    return result;
}

function hunkAt(hunks: readonly DiffHunk<MergeLine>[], line: number): DiffHunk<MergeLine> | undefined {
    let low = 0;
    let high = hunks.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (hunks[middle]!.start <= line) low = middle + 1;
        else high = middle;
    }
    const hunk = hunks[low - 1];
    return hunk && hunk.start <= line && line < hunk.end ? hunk : undefined;
}

function counts(text: string): Map<string, number> {
    const result = new Map<string, number>();
    for (const word of text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
        result.set(word, (result.get(word) ?? 0) + 1);
    }
    return result;
}

function matchHunk(
    hunk: DiffHunk<MergeLine>, headStart: number, base: readonly MergeLine[], basePositions: ReadonlyMap<string, number[]>,
): HunkMatch {
    const originals: Array<{ line: number; words: Map<string, number> }> = [];
    for (let line = hunk.start; line < hunk.end; line++) {
        const text = body(base[line]!.text);
        if (!text.trim()) continue;
        if ((basePositions.get(text)?.length ?? 0) > 1) return { ambiguous: true, survivors: null };
        originals.push({ line, words: counts(text) });
    }
    const replacements = hunk.replacement.filter((line) => line.text.trim()).map((line) => counts(line.text));
    if (originals.length <= replacements.length) return { ambiguous: false, survivors: null };
    if (originals.length * replacements.length > 8192) return { ambiguous: true, survivors: null };
    const survivors = new Map<number, number>();
    let work = 0;
    for (const [replacementIndex, words] of replacements.entries()) {
        let best = 0;
        let winner: number | undefined;
        let tied = false;
        for (const original of originals) {
            let score = 0;
            const [smaller, larger] = words.size < original.words.size
                ? [words, original.words] : [original.words, words];
            work += smaller!.size;
            if (work > 50000) return { ambiguous: true, survivors: null };
            for (const [word, count] of smaller!) score += Math.min(count, larger!.get(word) ?? 0);
            if (score > best) {
                best = score;
                winner = original.line;
                tied = false;
            } else if (score > 0 && score === best) {
                tied = true;
            }
        }
        if (winner === undefined || tied || survivors.has(winner)) return { ambiguous: true, survivors: null };
        survivors.set(winner, headStart + replacementIndex);
    }
    return { ambiguous: false, survivors };
}

export function resolveIncomingIdCorrespondence(
    sources: { base: LiftedIds; head: LiftedIds; incoming: LiftedIds },
    tokens: { base: MergeLine[]; head: MergeLine[]; incoming: MergeLine[] },
    headHunks: readonly DiffHunk<MergeLine>[], mineHunks: readonly DiffHunk<MergeLine>[],
    equal: (left: MergeLine, right: MergeLine) => boolean,
): Correspondence {
    const result: Correspondence = { excluded: new Set(), targets: new Map(), conflicts: [], noSuggestions: [], strippedIds: [] };
    const baseIds = new Set(sources.base.ids.map((marker) => marker.id));
    const incoming = sources.incoming.ids.filter((marker) => !baseIds.has(marker.id));
    if (incoming.length === 0 || headHunks.length === 0) return result;
    const incomingAlignment = align(tokens.base, tokens.incoming, equal, mineHunks);
    const baseIndexes: number[] = [];
    const headIndexes: number[] = [];
    const baseContent = tokens.base.filter((token, index) => {
        if (!token.text.trim()) return false;
        baseIndexes.push(index);
        return true;
    });
    const headContent = tokens.head.filter((token, index) => {
        if (!token.text.trim()) return false;
        headIndexes.push(index);
        return true;
    });
    const baseContentIndex = new Map(baseIndexes.map((line, index) => [line, index]));
    const contentHunks = diffHunks(baseContent, headContent, equal);
    if (contentHunks.length === 0) return result;
    const headStarts = new Map<DiffHunk<MergeLine>, number>();
    let delta = 0;
    for (const hunk of contentHunks) {
        headStarts.set(hunk, hunk.start + delta);
        delta += hunk.replacement.length - (hunk.end - hunk.start);
    }
    const rawRange = (hunk: DiffHunk<MergeLine>): IdLineSpan => ({
        start: baseIndexes[hunk.start] ?? tokens.base.length,
        end: baseIndexes[hunk.end] ?? tokens.base.length,
    });
    const basePositions = positions(baseContent);
    const headPositions = positions(headContent);
    const matches = new Map<DiffHunk<MergeLine>, HunkMatch>();
    const repeated = new Map<string, IdLineSpan | null>();

    for (const marker of incoming) {
        const sourceLine = identityLine(tokens.incoming, marker);
        const spans = incomingAlignment.sideToBase.get(sourceLine) ?? [];
        let owner: number | undefined;
        if (spans.length === 1 && spans[0]!.end === spans[0]!.start + 1) {
            owner = spans[0]!.start;
        } else if (spans.length) {
            const matches = basePositions.get(body(tokens.incoming[sourceLine]?.text ?? "")) ?? [];
            const candidates = matches.map((index) => baseIndexes[index]!).filter((line) => spans.some((span) => span.start <= line && line < span.end));
            if (candidates.length === 1) owner = candidates[0];
            else {
                const affected = headHunks.filter((hunk) => spans.some((span) => hunk.start < span.end && span.start < hunk.end));
                if (affected.length) {
                    result.excluded.add(marker.line);
                    let start = spans[0]!.start;
                    let end = spans[0]!.end;
                    for (const span of spans) {
                        start = Math.min(start, span.start);
                        end = Math.max(end, span.end);
                    }
                    for (const hunk of affected) {
                        start = Math.min(start, hunk.start);
                        end = Math.max(end, hunk.end);
                    }
                    result.conflicts.push({ start, end });
                }
                continue;
            }
        }
        if (owner === undefined) continue;
        const text = body(tokens.base[owner]?.text ?? "");
        const ownerIndex = baseContentIndex.get(owner);
        if (!text.trim() || ownerIndex === undefined) continue;
        const originals = basePositions.get(text) ?? [];
        const headMatches = headPositions.get(text) ?? [];
        if (originals.length > 1 && !repeated.has(text)) {
            let start = baseIndexes[originals[0]!]!;
            let end = baseIndexes[originals[originals.length - 1]!]! + 1;
            let changed = false;
            for (const line of originals) {
                const hunk = hunkAt(contentHunks, line);
                if (!hunk) continue;
                changed = true;
                const range = rawRange(hunk);
                start = Math.min(start, range.start);
                end = Math.max(end, range.end);
            }
            repeated.set(text, changed ? { start, end } : null);
        }
        const repeatedRange = repeated.get(text);
        if (repeatedRange) {
            result.excluded.add(marker.line);
            result.conflicts.push(repeatedRange);
            continue;
        }
        const hunk = hunkAt(contentHunks, ownerIndex);
        if (!hunk) continue;
        if (originals.length === 1 && headMatches.length === 1) {
            result.targets.set(marker.line, headIndexes[headMatches[0]!]!);
            continue;
        }
        let match = matches.get(hunk);
        if (!match) {
            match = matchHunk(hunk, headStarts.get(hunk)!, baseContent, basePositions);
            matches.set(hunk, match);
        }
        if (match.ambiguous) {
            result.excluded.add(marker.line);
            result.conflicts.push(rawRange(hunk));
        } else if (match.survivors && !match.survivors.has(ownerIndex)) {
            result.excluded.add(marker.line);
            result.noSuggestions.push(rawRange(hunk));
            if (body(tokens.incoming[sourceLine]?.text ?? "") === text) result.strippedIds.push(marker.id);
        } else if (match.survivors?.has(ownerIndex)) {
            result.targets.set(marker.line, headIndexes[match.survivors.get(ownerIndex)!]!);
        }
    }
    return result;
}

export function stripDeletedStandaloneMarkers(
    text: string, lifted: LiftedIds, hunks: readonly DiffHunk<MergeLine>[], correspondence: Correspondence,
): { text: string; strippedIds: string[] } {
    const removed = new Set(correspondence.strippedIds);
    if (removed.size === 0) return { text, strippedIds: [] };
    const markers = new Map(lifted.ids.filter((marker) => marker.standalone).map((marker) => [marker.line, marker]));
    if (markers.size === 0) return { text, strippedIds: [] };
    const raw = lines(text);
    const ranges: IdLineSpan[] = [];
    const strippedIds: string[] = [];
    let delta = 0;
    for (const hunk of hunks) {
        const start = hunk.start + delta;
        const end = start + hunk.replacement.length;
        delta += hunk.replacement.length - (hunk.end - hunk.start);
        if (hunk.start !== hunk.end || hunk.replacement.some((line) => line.text.trim())) continue;
        const ids: string[] = [];
        let blanks = 0;
        let valid = true;
        for (let line = start; line < end; line++) {
            if (!raw[line]!.trim()) {
                blanks++;
                continue;
            }
            const marker = markers.get(line);
            if (!marker || !correspondence.excluded.has(line) || !removed.has(marker.id)) {
                valid = false;
                break;
            }
            ids.push(marker.id);
        }
        if (!valid || ids.length === 0 || blanks > ids.length) continue;
        ranges.push({ start, end });
        strippedIds.push(...ids);
    }
    for (let index = ranges.length - 1; index >= 0; index--) {
        const range = ranges[index]!;
        raw.splice(range.start, range.end - range.start);
    }
    return { text: raw.join(""), strippedIds };
}

function overlapsRange(hunk: DiffHunk<MergeLine>, start: number, end: number): boolean {
    if (hunk.start === hunk.end) return start < hunk.start && hunk.start < end;
    return hunk.start < end && start < hunk.end;
}

export function addIdConflictHunks(
    mine: MergeLine[], hunks: readonly DiffHunk<MergeLine>[], ranges: readonly IdLineSpan[],
): DiffHunk<MergeLine>[] {
    if (ranges.length === 0) return [...hunks];
    const sorted = [...ranges].sort((left, right) => left.start - right.start || left.end - right.end);
    const result: DiffHunk<MergeLine>[] = [];
    let hunkIndex = 0;
    let rangeIndex = 0;
    let delta = 0;
    while (rangeIndex < sorted.length) {
        let { start, end } = sorted[rangeIndex++]!;
        while (hunkIndex < hunks.length && hunks[hunkIndex]!.end <= start) {
            const hunk = hunks[hunkIndex++]!;
            result.push(hunk);
            delta += hunk.replacement.length - (hunk.end - hunk.start);
        }
        let insideDelta = 0;
        let expanded = true;
        while (expanded) {
            expanded = false;
            while (hunkIndex < hunks.length && overlapsRange(hunks[hunkIndex]!, start, end)) {
                const hunk = hunks[hunkIndex++]!;
                start = Math.min(start, hunk.start);
                end = Math.max(end, hunk.end);
                insideDelta += hunk.replacement.length - (hunk.end - hunk.start);
                expanded = true;
            }
            while (rangeIndex < sorted.length && sorted[rangeIndex]!.start < end) {
                end = Math.max(end, sorted[rangeIndex++]!.end);
                expanded = true;
            }
        }
        result.push({ start, end, replacement: mine.slice(start + delta, end + delta + insideDelta) });
        delta += insideDelta;
    }
    while (hunkIndex < hunks.length) result.push(hunks[hunkIndex++]!);
    return result;
}
