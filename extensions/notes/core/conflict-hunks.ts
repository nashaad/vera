import { diffHunks } from "./diff.ts";
import type { DiffHunk } from "./diff.ts";
import type { LiftedIds } from "./ids.ts";
import { identityLine } from "./provenance.ts";
import type { MergeLine } from "./provenance.ts";
import { unmarkedConflictSteps } from "./unmarked-conflicts.ts";
import type { ConflictStep } from "./unmarked-conflicts.ts";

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
    ambiguous: Array<{ start: number; end: number; trimBoundary: boolean }>;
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
    base: MergeLine[], side: MergeLine[], steps: readonly ConflictStep[], source: "head" | "incoming",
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
    for (const step of steps) {
        const sideSpan = step[source];
        append(step.base.start, sideSpan.start);
        const unchanged = step.base.end - step.base.start === sideSpan.end - sideSpan.start
            && base.slice(step.base.start, step.base.end).every((line, index) => equal(line, side[sideSpan.start + index]!));
        if (step.ambiguous || !unchanged) {
            result.push({ start: step.base.start, end: step.base.end, replacement: side.slice(sideSpan.start, sideSpan.end) });
        }
        baseStart = step.base.end;
        sideStart = sideSpan.end;
    }
    append(base.length, side.length);
    return result;
}

function identityStep(anchor: Anchor): ConflictStep {
    return {
        base: { start: anchor.base, end: anchor.base + 1 },
        head: { start: anchor.head, end: anchor.head + 1 },
        incoming: { start: anchor.incoming, end: anchor.incoming + 1 },
        ambiguous: false,
    };
}

function ordered(steps: readonly ConflictStep[]): boolean {
    let base = 0;
    let head = 0;
    let incoming = 0;
    for (const step of steps) {
        if (step.base.start < base || step.head.start < head || step.incoming.start < incoming) return false;
        base = step.base.end;
        head = step.head.end;
        incoming = step.incoming.end;
    }
    return true;
}

export function anchorConflictHunks(
    sources: { base: Source; head: Source; incoming: Source },
    hunks: { head: readonly DiffHunk<MergeLine>[]; incoming: readonly DiffHunk<MergeLine>[] },
    equal: (left: MergeLine, right: MergeLine) => boolean,
): ConflictHunks | null {
    const unmarked = unmarkedConflictSteps({
        base: sources.base.tokens, head: sources.head.tokens, incoming: sources.incoming.tokens,
    }, equal);
    const basePositions = uniquePositions(sources.base);
    const headPositions = uniquePositions(sources.head);
    const incomingPositions = uniquePositions(sources.incoming);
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
        if (base <= lastBase || head <= lastHead || incoming <= lastIncoming) {
            anchors.length = 0;
            needsAnchors = false;
            break;
        }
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
    if (!needsAnchors && unmarked.length === 0) return null;
    const unmarkedStarts = new Set(unmarked.map((step) => step.base.start));
    const identity = anchors.map(identityStep).filter((step) => !unmarkedStarts.has(step.base.start));
    let steps = [...identity, ...unmarked].sort((left, right) => left.base.start - right.base.start);
    if (!ordered(steps)) {
        if (!needsAnchors) return null;
        steps = anchors.map(identityStep);
    }
    return {
        head: anchoredHunks(sources.base.tokens, sources.head.tokens, steps, "head", equal),
        incoming: anchoredHunks(sources.base.tokens, sources.incoming.tokens, steps, "incoming", equal),
        ambiguous: steps.filter((step) => step.ambiguous)
            .map((step) => ({ ...step.base, trimBoundary: step.trimBoundary ?? false })),
    };
}
