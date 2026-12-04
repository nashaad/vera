import { diffHunks, lines } from "./diff.ts";
import type { DiffHunk } from "./diff.ts";
import { liftIds } from "./ids.ts";
import type { LiftedId, LiftedIds } from "./ids.ts";
import type { MergeConflict } from "./merge3.ts";
import { mergeLines } from "./provenance.ts";
import type { MergeLine } from "./provenance.ts";

interface MoveSource {
    rawLines: string[];
    lifted: LiftedIds;
    tokens: MergeLine[];
}

interface HunkSpan {
    index: number;
    start: number;
    end: number;
}

interface SideChanges {
    removed: Map<number, number>;
    added: Map<number, HunkSpan>;
}

interface ParagraphRange {
    start: number;
    end: number;
}

export interface MoveResolution {
    incoming: string | null;
    conflicts: MergeConflict[];
}

interface MovedParagraph {
    id: string;
    headOrder: number;
    head: ParagraphRange;
    incoming: ParagraphRange;
}

function uniqueMarkers(source: LiftedIds): Map<string, LiftedId> {
    const markers = new Map<string, LiftedId>();
    const repeated = new Set<string>();
    for (const marker of source.ids) {
        if (markers.has(marker.id)) repeated.add(marker.id);
        else markers.set(marker.id, marker);
    }
    for (const id of repeated) markers.delete(id);
    return markers;
}

function identityLine(source: MoveSource, marker: LiftedId): number {
    return marker.standalone ? source.tokens[marker.line]?.identityOwner ?? marker.line : marker.line;
}

function changes<T>(hunks: readonly DiffHunk<T>[]): SideChanges {
    const removed = new Map<number, number>();
    const added = new Map<number, HunkSpan>();
    let delta = 0;
    for (const [index, hunk] of hunks.entries()) {
        for (let line = hunk.start; line < hunk.end; line++) removed.set(line, index);
        const start = hunk.start + delta;
        const span = { index, start, end: start + hunk.replacement.length };
        for (let line = span.start; line < span.end; line++) added.set(line, span);
        delta += hunk.replacement.length - (hunk.end - hunk.start);
    }
    return { removed, added };
}

function moved(baseLine: number, sideLine: number, side: SideChanges): HunkSpan | undefined {
    const removed = side.removed.get(baseLine);
    const added = side.added.get(sideLine);
    return removed !== undefined && added !== undefined && removed !== added.index ? added : undefined;
}

function singleMoveCandidates(base: readonly string[], side: readonly string[]): Set<string> {
    const result = new Set<string>();
    let first = 0;
    while (first < base.length && base[first] === side[first]) first++;
    if (first === base.length) return result;
    let last = base.length - 1;
    while (last > first && base[last] === side[last]) last--;
    let movedRight = side[last] === base[first];
    let movedLeft = side[first] === base[last];
    for (let index = first; index < last; index++) {
        if (side[index] !== base[index + 1]) movedRight = false;
        if (side[index + 1] !== base[index]) movedLeft = false;
    }
    if (movedRight) result.add(base[first]!);
    if (movedLeft) result.add(base[last]!);
    return result;
}

function paragraphRange(source: MoveSource, marker: LiftedId): ParagraphRange {
    const owner = identityLine(source, marker);
    let start = owner;
    const ownerText = source.tokens[owner]?.text ?? "";
    const closingFence = /^ {0,3}(`{3,}|~{3,})[ \t]*(?:\r?\n)?$/.exec(ownerText);
    if (closingFence) {
        const delimiter = closingFence[1]!;
        for (let index = owner - 1; index >= 0; index--) {
            const opening = /^ {0,3}(`{3,}|~{3,})/.exec(source.tokens[index]?.text ?? "");
            if (opening && opening[1]![0] === delimiter[0] && opening[1]!.length <= delimiter.length) {
                start = index;
                break;
            }
        }
    } else {
        while (start > 0) {
            const current = source.tokens[start]?.text ?? "";
            const previous = source.tokens[start - 1];
            if (!previous?.text.trim() || (previous.id !== undefined && previous.id !== marker.id)) break;
            if (/^ {0,3}(?:#{1,6}(?:[ \t]|$)|[-+*][ \t]|\d+[.)][ \t])/.test(current)) break;
            if (/^ {0,3}>/.test(current) !== /^ {0,3}>/.test(previous.text)) break;
            start--;
        }
    }
    return { start, end: marker.line + 1 };
}

function paragraphText(source: MoveSource, range: ParagraphRange): string {
    return source.rawLines.slice(range.start, range.end).join("").replace(/\r?\n$/, "");
}

function paragraphContent(source: MoveSource, range: ParagraphRange, marker: LiftedId): string {
    const end = marker.standalone ? identityLine(source, marker) + 1 : range.end;
    return source.tokens.slice(range.start, end).map((line) => line.text).join("").replace(/\r?\n$/, "");
}

function moveToHeadPositions(
    head: MoveSource, incoming: MoveSource, headOrder: string[],
    incomingMarkers: Map<string, LiftedId>, moves: MovedParagraph[],
): string {
    const moving = new Set(moves.map((move) => move.id));
    const before = new Map<string, string>();
    const after = new Map<string, string>();
    let anchor: string | undefined;
    for (const id of headOrder) {
        if (anchor !== undefined) before.set(id, anchor);
        if (!moving.has(id) && incomingMarkers.has(id)) anchor = id;
    }
    anchor = undefined;
    for (let index = headOrder.length - 1; index >= 0; index--) {
        const id = headOrder[index]!;
        if (anchor !== undefined) after.set(id, anchor);
        if (!moving.has(id) && incomingMarkers.has(id)) anchor = id;
    }
    const removed = new Uint8Array(incoming.rawLines.length);
    const events = new Map<number, MovedParagraph[]>();
    const anchorRanges = new Map<string, ParagraphRange>();
    const anchorRange = (id: string) => {
        let range = anchorRanges.get(id);
        if (!range) {
            range = paragraphRange(incoming, incomingMarkers.get(id)!);
            anchorRanges.set(id, range);
        }
        return range;
    };
    for (const move of moves) {
        let start = move.incoming.start;
        let end = Math.min(move.incoming.end, incoming.rawLines.length);
        if (start > 0 && !incoming.tokens[start - 1]!.text.trim()) start--;
        else if (end < incoming.rawLines.length && !incoming.tokens[end]!.text.trim()) end++;
        for (let index = start; index < end; index++) removed[index] = 1;
        const next = after.get(move.id);
        const previous = before.get(move.id);
        const position = next ? anchorRange(next).start : previous ? anchorRange(previous).end : 0;
        const group = events.get(position) ?? [];
        group.push(move);
        events.set(position, group);
    }
    const incomingEnd = incoming.rawLines.at(-1) ?? "";
    let newline = incomingEnd.endsWith("\r\n") ? "\r\n" : "\n";
    const chunks: string[] = [];
    let tail = "";
    let written = false;
    let needsSeparator = false;
    const append = (text: string) => {
        if (!text) return;
        chunks.push(text);
        tail = (tail + text).slice(-8);
        written = true;
    };
    const separate = () => {
        if (!written || /\r?\n[ \t]*\r?\n$/.test(tail)) return;
        append(tail.endsWith("\n") ? newline : newline + newline);
    };
    for (let index = 0; index <= incoming.rawLines.length; index++) {
        const group = events.get(index);
        if (group) {
            group.sort((left, right) => left.headOrder - right.headOrder);
            for (const move of group) {
                const following = head.rawLines[move.head.end];
                const boundary = following !== undefined && !following.trim()
                    ? following : head.rawLines[move.head.end - 1] ?? "";
                newline = boundary.endsWith("\r\n") ? "\r\n" : "\n";
                separate();
                append(head.rawLines.slice(move.head.start, move.head.end).join(""));
                needsSeparator = true;
            }
        }
        if (index === incoming.rawLines.length || removed[index]) continue;
        const line = incoming.rawLines[index]!;
        if (needsSeparator) {
            if (line.trim()) separate();
            else if (!tail.endsWith("\n")) append(newline);
            needsSeparator = false;
        }
        append(line);
    }
    let result = chunks.join("");
    const endedWithNewline = incoming.rawLines.at(-1)?.endsWith("\n") ?? false;
    if (!endedWithNewline) result = result.replace(/\r?\n$/, "");
    else if (result && !result.endsWith("\n")) result += incomingEnd.endsWith("\r\n") ? "\r\n" : "\n";
    return result;
}

export function resolveDivergentMoves(
    base: MoveSource, head: MoveSource, incoming: MoveSource,
    headHunks: readonly DiffHunk<MergeLine>[], incomingHunks: readonly DiffHunk<MergeLine>[],
): MoveResolution {
    const result: MoveResolution = { incoming: null, conflicts: [] };
    if (base.lifted.ids.length === 0) return result;
    const baseMarkers = uniqueMarkers(base.lifted);
    const headMarkers = uniqueMarkers(head.lifted);
    const incomingMarkers = uniqueMarkers(incoming.lifted);
    const common = new Set([...baseMarkers.keys()].filter((id) => headMarkers.has(id) && incomingMarkers.has(id)));
    const ordering = (source: LiftedIds) => source.ids.filter((marker) => common.has(marker.id)).map((marker) => marker.id);
    const baseOrder = ordering(base.lifted);
    const headOrder = ordering(head.lifted);
    const incomingOrder = ordering(incoming.lifted);
    const positions = (values: string[]) => new Map(values.map((id, index) => [id, index]));
    const basePositions = positions(baseOrder);
    const headPositions = positions(headOrder);
    const incomingPositions = positions(incomingOrder);
    const headIds = changes(diffHunks(baseOrder, headOrder));
    const incomingIds = changes(diffHunks(baseOrder, incomingOrder));
    const headCandidates = singleMoveCandidates(baseOrder, headOrder);
    const incomingCandidates = singleMoveCandidates(baseOrder, incomingOrder);
    const sharedCandidates = new Set([...headCandidates].filter((id) => incomingCandidates.has(id)));
    const sameOrder = headOrder.every((id, index) => id === incomingOrder[index]);
    const headLines = changes(headHunks);
    const incomingLines = changes(incomingHunks);
    const moves: MovedParagraph[] = [];
    for (const id of baseOrder) {
        const baseMarker = baseMarkers.get(id)!;
        const headMarker = headMarkers.get(id)!;
        const incomingMarker = incomingMarkers.get(id)!;
        const baseLine = identityLine(base, baseMarker);
        const bothIds = moved(basePositions.get(id)!, headPositions.get(id)!, headIds)
            && moved(basePositions.get(id)!, incomingPositions.get(id)!, incomingIds);
        const bothLines = moved(baseLine, identityLine(head, headMarker), headLines)
            && moved(baseLine, identityLine(incoming, incomingMarker), incomingLines);
        if (sharedCandidates.size ? !sharedCandidates.has(id) : !bothIds && !bothLines) continue;
        const incomingRange = paragraphRange(incoming, incomingMarker);
        const headRange = paragraphRange(head, headMarker);
        const differs = paragraphContent(head, headRange, headMarker)
            !== paragraphContent(incoming, incomingRange, incomingMarker);
        if (sameOrder && !differs) continue;
        moves.push({ id, headOrder: headPositions.get(id)!, head: headRange, incoming: incomingRange });
        if (differs) {
            result.conflicts.push({
                at: headRange.start,
                id,
                kept: paragraphText(head, headRange),
                base: paragraphText(base, paragraphRange(base, baseMarker)),
                mine: paragraphText(incoming, incomingRange),
                suggested: null,
            });
        }
    }
    if (moves.length === 0) return result;
    result.incoming = moveToHeadPositions(head, incoming, headOrder, incomingMarkers, moves);
    return result;
}

export function locateMoveConflicts(text: string, conflicts: readonly MergeConflict[]): MergeConflict[] {
    if (conflicts.length === 0) return [];
    const lifted = liftIds(text);
    const markers = uniqueMarkers(lifted);
    const source: MoveSource = { rawLines: lines(text), lifted, tokens: mergeLines(lifted, "head") };
    return conflicts.map((conflict) => {
        const marker = conflict.id === null ? undefined : markers.get(conflict.id);
        if (!marker) throw new Error("Moved paragraph ID is missing from the merged text");
        return { ...conflict, at: paragraphRange(source, marker).start };
    });
}
