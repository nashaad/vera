import { anchorConflictHunks } from "./conflict-hunks.ts";
import { diffHunks, lines, words } from "./diff.ts";
import type { DiffHunk } from "./diff.ts";
import { checkMergeReparse } from "./parse.ts";
import type { ReparseFailure } from "./parse.ts";
import { liftIds, MissingIdProvenanceError, normalizePastedIds, restoreIds, restoreIdsForMerge } from "./ids.ts";
import type { IdAlias, IdLineSpan, LiftedIds } from "./ids.ts";
import { addIdConflictHunks, resolveIncomingIdCorrespondence, stripDeletedStandaloneMarkers } from "./id-correspondence.ts";
import { reconcileMergeIds } from "./id-results.ts";
import { locateMoveConflicts, resolveDivergentMoves } from "./moves.ts";
import { tryPlainSave } from "./plain-save.ts";
import { ambiguousIdentityRanges, ambiguousStandaloneRanges, identityLine, lineComparator, mergeLines, mergeProvenance, oneSidedProvenance } from "./provenance.ts";
import type { MergeLine, MergeOrigin } from "./provenance.ts";

export interface MergeConflict {
    at: number;
    id: string | null;
    kept: string;
    base: string;
    mine: string;
    suggested: string | null;
}

export interface MergeSuccess {
    ok: true;
    text: string;
    conflicts: MergeConflict[];
    ids: MergeIdChanges;
}

export interface MergeIdChanges {
    aliases: IdAlias[];
    deletedIds: string[];
    strippedIds: string[];
    duplicates: string[];
}

export interface MergeIdentityFailure {
    kind: "ambiguous_id";
    message: string;
}

export interface MergeFailure {
    ok: false;
    error: "invalid_merge";
    failures: Array<ReparseFailure | MergeIdentityFailure>;
}

export type MergeResult = MergeSuccess | MergeFailure;

interface TokenConflict<T> {
    kept: T[];
    base: T[];
    mine: T[];
    start: number;
    headStart: number;
    mineStart: number;
    outputStart: number;
}

interface TokenMerge<T> {
    values: T[];
    conflicts: TokenConflict<T>[];
    origins: MergeOrigin[];
}

interface TokenHunks<T> {
    mine: DiffHunk<T>[];
    head: DiffHunk<T>[];
}

function append<T>(output: T[], values: readonly T[]): void {
    for (const value of values) output.push(value);
}

function sameValues<T>(left: readonly T[], right: readonly T[], equal: (a: T, b: T) => boolean): boolean {
    return left.length === right.length && left.every((value, index) => equal(value, right[index]!));
}

function appendOrigins<T>(
    values: T[], origins: MergeOrigin[], source: readonly T[], start: number, end: number,
    kind: keyof MergeOrigin,
): void {
    for (let index = start; index < end; index++) {
        values.push(source[index]!);
        origins.push({ [kind]: index });
    }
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

function mergeTokens<T>(
    base: T[], mine: T[], head: T[], keepBothInserts = true,
    equal: (a: T, b: T) => boolean = (a, b) => a === b,
    equalInsert: (a: T, b: T) => boolean = equal,
    prepared?: TokenHunks<T>,
): TokenMerge<T> {
    const myHunks = prepared?.mine ?? diffHunks(base, mine, equal);
    const headHunks = prepared?.head ?? diffHunks(base, head, equal);
    const result: T[] = [];
    const origins: MergeOrigin[] = [];
    const conflicts: TokenConflict<T>[] = [];
    let myIndex = 0;
    let headIndex = 0;
    let myDelta = 0;
    let headDelta = 0;
    let position = 0;

    while (myIndex < myHunks.length || headIndex < headHunks.length) {
        const myHunk = myHunks[myIndex];
        const headHunk = headHunks[headIndex];

        if (myHunk && headHunk && myHunk.start === headHunk.start && myHunk.end === headHunk.end
            && sameValues(myHunk.replacement, headHunk.replacement, isInsert(myHunk) ? equalInsert : equal)) {
            appendOrigins(result, origins, base, position, headHunk.start, "base");
            for (let index = 0; index < headHunk.replacement.length; index++) {
                result.push(headHunk.replacement[index]!);
                origins.push({ head: headHunk.start + headDelta + index, incoming: myHunk.start + myDelta + index });
            }
            position = headHunk.end;
            myDelta += myHunk.replacement.length - (myHunk.end - myHunk.start);
            headDelta += headHunk.replacement.length - (headHunk.end - headHunk.start);
            myIndex++;
            headIndex++;
            continue;
        }

        if (myHunk && headHunk && overlaps(myHunk, headHunk)) {
            appendOrigins(result, origins, base, position, Math.min(myHunk.start, headHunk.start), "base");
            if (isInsert(myHunk) && isInsert(headHunk)) {
                appendOrigins(result, origins, head, headHunk.start + headDelta, headHunk.start + headDelta + headHunk.replacement.length, "head");
                if (keepBothInserts) appendOrigins(result, origins, mine, myHunk.start + myDelta, myHunk.start + myDelta + myHunk.replacement.length, "incoming");
                else if (!sameValues(headHunk.replacement, myHunk.replacement, equal)) {
                    conflicts.push({
                        kept: headHunk.replacement,
                        base: [],
                        mine: myHunk.replacement,
                        start: myHunk.start,
                        headStart: myHunk.start + headDelta,
                        mineStart: myHunk.start + myDelta,
                        outputStart: result.length - headHunk.replacement.length,
                    });
                }
                position = myHunk.start;
                myDelta += myHunk.replacement.length;
                headDelta += headHunk.replacement.length;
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
            const outputStart = result.length;
            appendOrigins(result, origins, head, start + headDelta, start + headDelta + kept.length, "head");
            if (!sameValues(kept, incoming, equal)) {
                conflicts.push({
                    kept,
                    base: base.slice(start, end),
                    mine: incoming,
                    start,
                    headStart: start + headDelta,
                    mineStart: start + myDelta,
                    outputStart,
                });
            }
            for (const hunk of mineGroup) myDelta += hunk.replacement.length - (hunk.end - hunk.start);
            for (const hunk of headGroup) headDelta += hunk.replacement.length - (hunk.end - hunk.start);
            position = end;
            continue;
        }

        const takeHead = headHunk !== undefined && (
            myHunk === undefined
            || headHunk.start < myHunk.start
            || (headHunk.start === myHunk.start && isInsert(headHunk))
        );
        const next = takeHead ? headHunk! : myHunk!;
        appendOrigins(result, origins, base, position, next.start, "base");
        const sourceStart = next.start + (takeHead ? headDelta : myDelta);
        appendOrigins(result, origins, takeHead ? head : mine, sourceStart, sourceStart + next.replacement.length, takeHead ? "head" : "incoming");
        position = next.end;
        if (takeHead) {
            headIndex++;
            headDelta += next.replacement.length - (next.end - next.start);
        } else {
            myIndex++;
            myDelta += next.replacement.length - (next.end - next.start);
        }
    }
    appendOrigins(result, origins, base, position, base.length, "base");
    return { values: result, conflicts, origins };
}

function idsByOwner(lifted: LiftedIds, tokens: readonly MergeLine[]): Map<number, string> {
    const result = new Map<number, string>();
    for (const marker of lifted.ids) {
        const owner = identityLine(tokens, marker);
        if (!result.has(owner)) result.set(owner, marker.id);
    }
    return result;
}

function firstParagraphId(tokens: readonly MergeLine[], ids: ReadonlyMap<number, string>, start: number, length: number): string | undefined {
    for (let index = start; index < start + length; index++) {
        if (tokens[index]?.text.trim()) return ids.get(index);
    }
    return undefined;
}

function commonLineEnding(values: string[]): string {
    let ending: string | undefined;
    for (const value of values) {
        if (!value) continue;
        const match = value.match(/\r?\n$/);
        if (!match) continue;
        if (ending !== undefined && ending !== match[0]) return "";
        ending = match[0];
    }
    return ending ?? "";
}

function joinedMergeText(
    merged: TokenMerge<MergeLine>, sources: { base: MergeLine[]; head: MergeLine[]; incoming: MergeLine[] },
): string {
    return merged.values.map((line, index) => {
        if (!line.text || line.text.endsWith("\n") || !merged.values[index + 1]?.text) return line.text;
        const next = merged.origins[index + 1]!;
        for (const source of ["incoming", "head", "base"] as const) {
            const position = next[source];
            if (position === undefined || position === 0) continue;
            const ending = sources[source][position - 1]?.text.match(/\r?\n$/)?.[0];
            if (ending) return line.text + ending;
        }
        const previous = merged.values[index - 1]?.text.match(/\r?\n$/)?.[0];
        return line.text + (previous ?? "\n");
    }).join("");
}

function wordSuggestion(base: string, mine: string, head: string): string | null {
    if (mine === head) return mine;
    const result = mergeTokens(words(base), words(mine), words(head), false);
    return result.conflicts.length === 0 ? result.values.join("") : null;
}

export function merge3(base: string, mine: string, head: string): MergeResult {
    if (base === head && mine !== head) {
        const result = tryPlainSave(base, mine);
        if (result) return result;
    }
    return merge3Internal(base, mine, head, true);
}

export function merge3Reference(base: string, mine: string, head: string): MergeResult {
    return merge3Internal(base, mine, head, true);
}

function changedInRanges(ranges: readonly IdLineSpan[], hunks: readonly DiffHunk<MergeLine>[], length: number): boolean {
    if (ranges.length === 0 || hunks.length === 0) return false;
    const changed = new Uint8Array(length);
    const inserted = new Uint8Array(length + 1);
    for (const hunk of hunks) {
        if (hunk.start === hunk.end) inserted[hunk.start] = 1;
        else for (let index = hunk.start; index < hunk.end; index++) changed[index] = 1;
    }
    const lineCounts = new Uint32Array(length + 1);
    const insertCounts = new Uint32Array(length + 2);
    for (let index = 0; index < length; index++) lineCounts[index + 1] = lineCounts[index]! + changed[index]!;
    for (let index = 0; index <= length; index++) insertCounts[index + 1] = insertCounts[index]! + inserted[index]!;
    return ranges.some(({ start, end }) => lineCounts[end]! > lineCounts[start]!
        || insertCounts[end]! > insertCounts[start + 1]!);
}

function merge3Internal(base: string, mine: string, head: string, resolveMoves: boolean): MergeResult {
    if (mine === head) {
        const baseIds = [...new Set(liftIds(base).ids.map((marker) => marker.id))];
        const retained = new Set(liftIds(head, baseIds).ids.map((marker) => marker.id));
        return {
            ok: true,
            text: head,
            conflicts: [],
            ids: {
                aliases: [],
                deletedIds: baseIds.filter((id) => !retained.has(id)),
                strippedIds: [],
                duplicates: normalizePastedIds(head, head).duplicates,
            },
        };
    }
    const normalized = normalizePastedIds(base, mine);
    const liftedBase = liftIds(base);
    const known = liftedBase.ids.map((id) => id.id);
    const liftedHead = liftIds(head, known);
    const liftedMine = liftIds(normalized.text, known);
    const tokens = {
        base: mergeLines(liftedBase, "base"),
        head: mergeLines(liftedHead, "head"),
        incoming: mergeLines(liftedMine, "incoming"),
    };
    const equal = lineComparator([tokens.base, tokens.head, tokens.incoming]);
    let repeated = false;
    let ambiguousBlock = false;
    if (base !== head && base !== mine) {
        const headRepeated = ambiguousIdentityRanges(tokens.base, tokens.head);
        const mineRepeated = ambiguousIdentityRanges(tokens.base, tokens.incoming);
        const headBlocks = ambiguousStandaloneRanges(tokens.base, tokens.head, equal);
        const mineBlocks = ambiguousStandaloneRanges(tokens.base, tokens.incoming, equal);
        const identityEqual = (left: MergeLine, right: MergeLine) => left.text === right.text && left.id === right.id;
        const headChanges = mineRepeated.length || mineBlocks.length
            ? diffHunks(tokens.base, tokens.head, identityEqual) : [];
        const mineChanges = headRepeated.length || headBlocks.length
            ? diffHunks(tokens.base, tokens.incoming, identityEqual) : [];
        repeated = changedInRanges(headRepeated, mineChanges, tokens.base.length)
            || changedInRanges(mineRepeated, headChanges, tokens.base.length);
        ambiguousBlock = changedInRanges(headBlocks, mineChanges, tokens.base.length)
            || changedInRanges(mineBlocks, headChanges, tokens.base.length);
    }
    if (repeated || ambiguousBlock) {
        return {
            ok: false,
            error: "invalid_merge",
            failures: [{
                kind: "ambiguous_id",
                message: repeated
                    ? "Repeated paragraphs lost their IDs. Restore the paragraph IDs and retry."
                    : "A block ID cannot be matched unambiguously. Edit the block separately or restore its ID.",
            }],
        };
    }
    const equalInsert = (left: MergeLine, right: MergeLine) => equal(left, right)
        && (left.id === undefined || right.id === undefined || left.id === right.id);
    const baseLines = lines(base);
    const headLines = lines(head);
    const mineLines = lines(normalized.text);
    const prepared = {
        head: diffHunks(tokens.base, tokens.head, equal),
        mine: diffHunks(tokens.base, tokens.incoming, equal),
    };
    if (resolveMoves && base !== head && base !== mine) {
        const moves = resolveDivergentMoves(
            { rawLines: baseLines, lifted: liftedBase, tokens: tokens.base },
            { rawLines: headLines, lifted: liftedHead, tokens: tokens.head },
            { rawLines: mineLines, lifted: liftedMine, tokens: tokens.incoming },
            prepared.head, prepared.mine,
        );
        if (moves.incoming !== null) {
            const result = merge3Internal(base, moves.incoming, head, false);
            if (!result.ok) return result;
            const existing = new Map(result.conflicts.map((conflict, index) => [JSON.stringify([conflict.base, conflict.mine]), index]));
            for (const conflict of locateMoveConflicts(result.text, moves.conflicts)) {
                const index = existing.get(JSON.stringify([conflict.base, conflict.mine]));
                if (index === undefined) result.conflicts.push(conflict);
                else result.conflicts[index] = conflict;
            }
            result.ids.strippedIds = [...new Set([...normalized.strippedIds, ...result.ids.strippedIds])];
            result.ids = reconcileMergeIds(base, mine, result.text, result.conflicts, result.ids);
            return result;
        }
    }
    const anchored = base !== head && base !== mine ? anchorConflictHunks({
        base: { lifted: liftedBase, tokens: tokens.base },
        head: { lifted: liftedHead, tokens: tokens.head },
        incoming: { lifted: liftedMine, tokens: tokens.incoming },
    }, { head: prepared.head, incoming: prepared.mine }, equal) : null;
    const aligned = anchored ? { head: anchored.head, mine: anchored.incoming } : prepared;
    const correspondence = resolveIncomingIdCorrespondence(
        { base: liftedBase, head: liftedHead, incoming: liftedMine }, tokens, aligned.head, aligned.mine, equal,
    );
    const withoutStandalone = stripDeletedStandaloneMarkers(normalized.text, liftedMine, aligned.mine, correspondence);
    if (withoutStandalone.strippedIds.length) {
        const result = merge3Internal(base, withoutStandalone.text, head, resolveMoves);
        if (!result.ok) return result;
        result.ids.strippedIds = [...normalized.strippedIds, ...result.ids.strippedIds, ...withoutStandalone.strippedIds];
        result.ids = reconcileMergeIds(base, mine, result.text, result.conflicts, result.ids);
        return result;
    }
    const mineHunks = addIdConflictHunks(tokens.incoming, aligned.mine, correspondence.conflicts);
    const merged: TokenMerge<MergeLine> = base === head
        ? { values: tokens.incoming, conflicts: [], origins: tokens.incoming.map((_, incoming) => ({ incoming })) }
        : base === mine
            ? { values: tokens.head, conflicts: [], origins: tokens.head.map((_, head) => ({ head })) }
            : mergeTokens(tokens.base, tokens.incoming, tokens.head, true, equal, equalInsert, {
                head: aligned.head, mine: mineHunks,
            });
    const textOf = (values: readonly MergeLine[]) => values.map((value) => value.text).join("");
    const ambiguous = [...correspondence.conflicts, ...correspondence.noSuggestions, ...(anchored?.ambiguous ?? [])]
        .sort((left, right) => left.start - right.start);
    const baseIdsByOwner = merged.conflicts.length ? idsByOwner(liftedBase, tokens.base) : new Map<number, string>();
    const mineIdsByOwner = merged.conflicts.length ? idsByOwner(liftedMine, tokens.incoming) : new Map<number, string>();
    const unmarkedAmbiguities = anchored?.ambiguous ?? [];
    const trimmedBoundaries = unmarkedAmbiguities.filter((range) => range.trimBoundary);
    const excludedIncoming: IdLineSpan[] = [];
    let ambiguousIndex = 0;
    let unmarkedIndex = 0;
    let boundaryIndex = 0;
    const conflicts = merged.conflicts.map((conflict): MergeConflict => {
        const kept = headLines.slice(conflict.headStart, conflict.headStart + conflict.kept.length).join("");
        const original = baseLines.slice(conflict.start, conflict.start + conflict.base.length).join("");
        const incoming = mineLines.slice(conflict.mineStart, conflict.mineStart + conflict.mine.length).join("");
        while (ambiguousIndex < ambiguous.length && ambiguous[ambiguousIndex]!.end <= conflict.start) ambiguousIndex++;
        const overlapsAmbiguity = ambiguous[ambiguousIndex] !== undefined
            && ambiguous[ambiguousIndex]!.start < conflict.start + conflict.base.length;
        while (unmarkedIndex < unmarkedAmbiguities.length && unmarkedAmbiguities[unmarkedIndex]!.end <= conflict.start) unmarkedIndex++;
        if (unmarkedAmbiguities[unmarkedIndex] !== undefined
            && unmarkedAmbiguities[unmarkedIndex]!.start < conflict.start + conflict.base.length) {
            excludedIncoming.push({ start: conflict.mineStart, end: conflict.mineStart + conflict.mine.length });
        }
        const suggestion = overlapsAmbiguity ? null : wordSuggestion(textOf(conflict.base), textOf(conflict.mine), textOf(conflict.kept));
        let restoredSuggestion: string | null = null;
        if (suggestion !== null) {
            try {
                restoredSuggestion = restoreIds(original, kept, incoming, suggestion).text;
            } catch (error) {
                if (!(error instanceof MissingIdProvenanceError)) throw error;
            }
        }
        const ending = commonLineEnding([kept, original, incoming]);
        while (boundaryIndex < trimmedBoundaries.length && trimmedBoundaries[boundaryIndex]!.end <= conflict.start) boundaryIndex++;
        const boundary = trimmedBoundaries[boundaryIndex];
        const trimBoundary = boundary !== undefined && boundary.start < conflict.start + conflict.base.length;
        const trimEnding = (value: string) => trimBoundary
            ? value.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "")
            : ending && value.endsWith(ending) ? value.slice(0, -ending.length) : value;
        const firstKept = conflict.kept.findIndex((line) => line.text.trim());
        return {
            at: conflict.outputStart + Math.max(firstKept, 0),
            id: firstParagraphId(tokens.base, baseIdsByOwner, conflict.start, conflict.base.length)
                ?? firstParagraphId(tokens.incoming, mineIdsByOwner, conflict.mineStart, conflict.mine.length) ?? null,
            kept: trimEnding(kept),
            base: trimEnding(original),
            mine: trimEnding(incoming),
            suggested: restoredSuggestion === null ? null : trimEnding(restoredSuggestion),
        };
    });
    const directIncoming = base === head && !liftedHead.text.includes("^") && !liftedMine.text.includes("^")
        && !liftedHead.ids.some((marker) => marker.leftover || marker.standalone)
        && !liftedMine.ids.some((marker) => marker.leftover || marker.standalone);
    const provenance = directIncoming
        ? oneSidedProvenance(liftedMine, tokens.incoming)
        : mergeProvenance({ base: liftedBase, head: liftedHead, incoming: liftedMine }, tokens, merged.origins, equal, anchored ?? undefined);
    const incomingProvenance = provenance.incoming as Map<number, readonly { start: number; end: number }[]>;
    for (const line of correspondence.excluded) incomingProvenance.delete(line);
    if (correspondence.targets.size) {
        const headOutputs = new Map<number, number>();
        for (const [output, origin] of merged.origins.entries()) {
            if (origin.head !== undefined) headOutputs.set(origin.head, output);
        }
        for (const [line, headLine] of correspondence.targets) {
            const output = headOutputs.get(headLine);
            if (output !== undefined) incomingProvenance.set(line, [{ start: output, end: output + 1 }]);
        }
    }
    if (excludedIncoming.length) {
        excludedIncoming.sort((left, right) => left.start - right.start);
        for (const marker of liftedMine.ids) {
            const owner = identityLine(tokens.incoming, marker);
            let low = 0;
            let high = excludedIncoming.length;
            while (low < high) {
                const middle = Math.floor((low + high) / 2);
                if (excludedIncoming[middle]!.start <= owner) low = middle + 1;
                else high = middle;
            }
            if (low > 0 && owner < excludedIncoming[low - 1]!.end) incomingProvenance.delete(marker.line);
        }
    }
    const mergedText = anchored ? joinedMergeText(merged, tokens) : textOf(merged.values);
    const restored = restoreIdsForMerge(base, head, normalized.text, mergedText, provenance, {
        base: liftedBase, head: liftedHead, incoming: liftedMine,
    }, conflicts.map((conflict) => conflict.at));
    for (const [index, conflict] of conflicts.entries()) conflict.at = restored.linePositions[index]!;
    const failures = checkMergeReparse(restored.text, head, mine);
    if (failures.length) return { ok: false, error: "invalid_merge", failures };
    const ids = reconcileMergeIds(base, mine, restored.text, conflicts, {
        aliases: restored.aliases,
        deletedIds: restored.deletedIds,
        strippedIds: [...normalized.strippedIds, ...restored.strippedIds, ...correspondence.strippedIds],
        duplicates: restored.duplicates,
    }, {
        base: liftedBase,
        mine: normalized.text === mine ? liftedMine : undefined,
        output: restored.text === normalized.text && !liftedMine.text.includes("^") ? liftedMine : undefined,
    });
    return { ok: true, text: restored.text, conflicts, ids };
}
