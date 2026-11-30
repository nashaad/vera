import { diffHunks } from "./diff.ts";
import type { DiffHunk } from "./diff.ts";
import type { LiftedIds } from "./ids.ts";
import { identityLine } from "./provenance.ts";
import type { MergeLine } from "./provenance.ts";

interface Source {
    lifted: LiftedIds;
    tokens: MergeLine[];
}

interface Anchor {
    base: number;
    head: number;
    incoming: number;
}

interface Insertion {
    start: number;
    end: number;
    base: number;
}

interface Replacement {
    hunk: DiffHunk<MergeLine>;
    start: number;
    nonblank: number;
}

interface HunkIndex {
    replacements: Replacement[];
    insertions: Insertion[];
}

export interface ConflictHunks {
    head: DiffHunk<MergeLine>[];
    incoming: DiffHunk<MergeLine>[];
}

function uniquePositions(source: Source): Map<string, number> {
    const result = new Map<string, number>();
    const seen = new Set<string>();
    for (const marker of source.lifted.ids) {
        if (seen.has(marker.id)) {
            result.delete(marker.id);
            continue;
        }
        seen.add(marker.id);
        if (marker.leftover) continue;
        const line = identityLine(source.tokens, marker);
        if (source.tokens[line]?.text.trim()) result.set(marker.id, line);
    }
    return result;
}

function indexHunks(hunks: readonly DiffHunk<MergeLine>[]): HunkIndex {
    const replacements: Replacement[] = [];
    const insertions: Insertion[] = [];
    let delta = 0;
    for (const hunk of hunks) {
        const start = hunk.start + delta;
        if (hunk.end > hunk.start && hunk.replacement.length > 0) {
            let nonblank = 0;
            for (const line of hunk.replacement) if (line.text.trim()) nonblank++;
            replacements.push({ hunk, start, nonblank });
        }
        if (hunk.start === hunk.end && hunk.replacement.length > 0) {
            insertions.push({ start, end: start + hunk.replacement.length, base: hunk.start });
        }
        delta += hunk.replacement.length - (hunk.end - hunk.start);
    }
    return { replacements, insertions };
}

function insertionAt(side: number, insertions: readonly Insertion[]): Insertion | undefined {
    let low = 0;
    let high = insertions.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (insertions[middle]!.start <= side) low = middle + 1;
        else high = middle;
    }
    const insertion = insertions[low - 1];
    return insertion && side < insertion.end ? insertion : undefined;
}

function insertedBeside(base: number, side: number, index: HunkIndex, nonblank: ArrayLike<number>): boolean {
    const insertion = insertionAt(side, index.insertions);
    if (!insertion) return false;
    const start = insertion.base <= base ? insertion.base : base + 1;
    const end = insertion.base <= base ? base : insertion.base;
    return nonblank[start] === nonblank[end];
}

function misalignedInsertion(base: number, side: number, index: HunkIndex, nonblank: ArrayLike<number>): boolean {
    let low = 0;
    let high = index.replacements.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (index.replacements[middle]!.hunk.start <= base) low = middle + 1;
        else high = middle;
    }
    const replacement = index.replacements[low - 1];
    if (!replacement || replacement.hunk.end <= base) return false;
    const offset = side - replacement.start;
    if (offset >= 0 && offset < replacement.hunk.replacement.length) {
        return replacement.nonblank > nonblank[replacement.hunk.end]! - nonblank[replacement.hunk.start]!;
    }
    const insertion = insertionAt(side, index.insertions);
    if (!insertion) return false;
    const start = insertion.base < replacement.hunk.start ? insertion.base : replacement.hunk.end;
    const end = insertion.base < replacement.hunk.start ? replacement.hunk.start : insertion.base;
    return start <= end && nonblank[start] === nonblank[end];
}

function anchoredHunks(
    base: MergeLine[], side: MergeLine[], anchors: readonly Anchor[], source: "head" | "incoming",
    equal: (left: MergeLine, right: MergeLine) => boolean,
): DiffHunk<MergeLine>[] {
    const result: DiffHunk<MergeLine>[] = [];
    let baseStart = 0;
    let sideStart = 0;
    const append = (baseEnd: number, sideEnd: number) => {
        if (baseStart === baseEnd && sideStart === sideEnd) return;
        for (const hunk of diffHunks(base.slice(baseStart, baseEnd), side.slice(sideStart, sideEnd), equal)) {
            result.push({ ...hunk, start: hunk.start + baseStart, end: hunk.end + baseStart });
        }
    };
    for (const anchor of anchors) {
        const sideLine = anchor[source];
        append(anchor.base, sideLine);
        if (!equal(base[anchor.base]!, side[sideLine]!)) {
            result.push({ start: anchor.base, end: anchor.base + 1, replacement: [side[sideLine]!] });
        }
        baseStart = anchor.base + 1;
        sideStart = sideLine + 1;
    }
    append(base.length, side.length);
    return result;
}

export function anchorConflictHunks(
    sources: { base: Source; head: Source; incoming: Source },
    hunks: { head: readonly DiffHunk<MergeLine>[]; incoming: readonly DiffHunk<MergeLine>[] },
    equal: (left: MergeLine, right: MergeLine) => boolean,
): ConflictHunks | null {
    const basePositions = uniquePositions(sources.base);
    if (basePositions.size === 0) return null;
    const headPositions = uniquePositions(sources.head);
    const incomingPositions = uniquePositions(sources.incoming);
    if (headPositions.size === 0 || incomingPositions.size === 0) return null;
    const headIndex = indexHunks(hunks.head);
    const incomingIndex = indexHunks(hunks.incoming);
    const originalTexts = new Set([...basePositions.values()].map((line) => sources.base.tokens[line]!.text));
    const unmarkedTexts = (source: Source) => {
        const result = new Set<string>();
        for (const line of source.tokens) {
            if (line.id === undefined && originalTexts.has(line.text)) result.add(line.text);
        }
        return result;
    };
    const headUnmarked = unmarkedTexts(sources.head);
    const incomingUnmarked = unmarkedTexts(sources.incoming);
    const nonblank = new Uint32Array(sources.base.tokens.length + 1);
    for (const [index, line] of sources.base.tokens.entries()) {
        nonblank[index + 1] = nonblank[index]! + (line.text.trim() ? 1 : 0);
    }
    const anchors: Anchor[] = [];
    let needsAnchors = false;
    let lastBase = -1;
    let lastHead = -1;
    let lastIncoming = -1;
    for (const [id, base] of basePositions) {
        const head = headPositions.get(id);
        const incoming = incomingPositions.get(id);
        if (head === undefined || incoming === undefined) continue;
        if (base <= lastBase || head <= lastHead || incoming <= lastIncoming) return null;
        lastBase = base;
        lastHead = head;
        lastIncoming = incoming;
        const original = sources.base.tokens[base]!.text;
        if (sources.head.tokens[head]!.text === original || sources.incoming.tokens[incoming]!.text === original) continue;
        const headCopy = headUnmarked.has(original);
        const incomingCopy = incomingUnmarked.has(original);
        const headAdjacent = headCopy && insertedBeside(base, head, headIndex, nonblank);
        const incomingAdjacent = incomingCopy && insertedBeside(base, incoming, incomingIndex, nonblank);
        if ((headCopy && !headAdjacent) || (incomingCopy && !incomingAdjacent)) continue;
        anchors.push({ base, head, incoming });
        if (headAdjacent || incomingAdjacent || misalignedInsertion(base, head, headIndex, nonblank)
            || misalignedInsertion(base, incoming, incomingIndex, nonblank)) needsAnchors = true;
    }
    if (!needsAnchors) return null;
    return {
        head: anchoredHunks(sources.base.tokens, sources.head.tokens, anchors, "head", equal),
        incoming: anchoredHunks(sources.base.tokens, sources.incoming.tokens, anchors, "incoming", equal),
    };
}
