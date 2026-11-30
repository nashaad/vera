import { diffHunks, lines } from "./diff.ts";
import type { DiffHunk } from "./diff.ts";
import type { IdLineSpan, IdProvenance, LiftedId, LiftedIds } from "./ids.ts";

type MergeSource = "base" | "head" | "incoming";

export interface MergeLine {
    text: string;
    source: MergeSource;
    id?: string;
    identityOwner?: number;
    standaloneIds?: string[];
}

export interface MergeOrigin {
    base?: number;
    head?: number;
    incoming?: number;
}

interface SpanLookup {
    get(index: number): readonly IdLineSpan[] | undefined;
}

interface SideAlignment {
    baseToSide: SpanLookup;
    sideToBase: SpanLookup;
}

function identityAlignment(length: number): SideAlignment {
    const lookup: SpanLookup = {
        get(index) {
            return index >= 0 && index < length ? [{ start: index, end: index + 1 }] : undefined;
        },
    };
    return { baseToSide: lookup, sideToBase: lookup };
}

function sameLines(left: readonly MergeLine[], right: readonly MergeLine[]): boolean {
    return left.length === right.length && left.every((line, index) =>
        line.text === right[index]!.text && line.id === right[index]!.id);
}

export function identityLine(tokens: readonly MergeLine[], marker: LiftedId): number {
    return marker.standalone ? tokens[marker.line]?.identityOwner ?? marker.line : marker.line;
}

export function mergeLines(lifted: LiftedIds, source: MergeSource): MergeLine[] {
    const result = lines(lifted.text).map((text): MergeLine => ({ text, source }));
    const owners: number[] = [];
    const hasStandalone = lifted.ids.some((marker) => marker.standalone);
    let preceding = -1;
    if (hasStandalone) {
        for (const [index, line] of result.entries()) {
            owners.push(preceding);
            if (line.text.trim()) preceding = index;
        }
    }
    for (const marker of lifted.ids) {
        while (result.length <= marker.line) {
            result.push({ text: "", source });
            if (hasStandalone) owners.push(preceding);
        }
        if (!marker.leftover || result[marker.line]!.id === undefined) result[marker.line]!.id = marker.id;
        if (marker.standalone && owners[marker.line]! >= 0) {
            const owner = owners[marker.line]!;
            result[marker.line]!.identityOwner = owner;
            if (result[owner]!.id === undefined) result[owner]!.id = marker.id;
            (result[owner]!.standaloneIds ??= []).push(marker.id);
        }
    }
    return result;
}

export function ambiguousIdentityRanges(base: readonly MergeLine[], side: readonly MergeLine[]): IdLineSpan[] {
    const groups = new Map<string, Array<{ line: MergeLine; index: number }>>();
    const targetGroups = new Map<string, MergeLine[]>();
    const sideIds = new Set<string>();
    for (const [index, line] of base.entries()) {
        if (!line.text.trim()) continue;
        const group = groups.get(line.text) ?? [];
        group.push({ line, index });
        groups.set(line.text, group);
    }
    for (const line of side) {
        const group = targetGroups.get(line.text) ?? [];
        group.push(line);
        targetGroups.set(line.text, group);
        if (line.id !== undefined) sideIds.add(line.id);
    }
    const ranges: IdLineSpan[] = [];
    for (const [text, group] of groups) {
        if (group.length < 2 || !group.some(({ line }) => line.id !== undefined)) continue;
        const target = targetGroups.get(text) ?? [];
        if (target.length === 0) continue;
        const originalIds = new Set(group.flatMap(({ line }) => line.id === undefined ? [] : [line.id]));
        const unanchoredSource = group.filter(({ line }) => line.id === undefined || !sideIds.has(line.id)).length;
        const unanchoredTarget = target.some((line) => line.id === undefined || !originalIds.has(line.id));
        if (unanchoredSource > 1 && unanchoredTarget) {
            for (const { index } of group) ranges.push({ start: index, end: index + 1 });
        }
    }
    return ranges;
}

export function ambiguousStandaloneRanges(
    base: MergeLine[], side: MergeLine[], equal: (left: MergeLine, right: MergeLine) => boolean,
): IdLineSpan[] {
    if (!base.some((line) => line.standaloneIds?.length)) return [];
    const sideIds = new Set<string>();
    for (const line of side) if (line.id !== undefined) sideIds.add(line.id);
    const ranges: IdLineSpan[] = [];
    for (const hunk of diffHunks(base, side, equal)) {
        if (!hunk.replacement.some((line) => line.text.trim())) continue;
        let blocks = 0;
        let inBlock = false;
        let missing = false;
        for (let index = hunk.start; index < hunk.end; index++) {
            const line = base[index]!;
            if (!line.text.trim()) {
                inBlock = false;
                continue;
            }
            if (!inBlock) blocks++;
            inBlock = true;
            if (line.standaloneIds?.some((id) => !sideIds.has(id))) missing = true;
        }
        if (blocks > 1 && missing) ranges.push({ start: hunk.start, end: hunk.end });
    }
    return ranges;
}

export function lineComparator(sources: readonly MergeLine[][]): (left: MergeLine, right: MergeLine) => boolean {
    const repeated = new Set<string>();
    const ids = new Map<MergeSource, Set<string>>();
    for (const source of sources) {
        const seen = new Set<string>();
        for (const line of source) {
            if (seen.has(line.text)) repeated.add(line.text);
            seen.add(line.text);
            if (line.id !== undefined) {
                const group = ids.get(line.source) ?? new Set<string>();
                group.add(line.id);
                ids.set(line.source, group);
            }
        }
    }
    return (left, right) => {
        if (left.text !== right.text) return false;
        if (!repeated.has(left.text) || left.id === undefined || right.id === undefined || left.id === right.id) return true;
        return !(ids.get(right.source)?.has(left.id) || ids.get(left.source)?.has(right.id));
    };
}

export function align(
    base: MergeLine[], side: MergeLine[], equal: (left: MergeLine, right: MergeLine) => boolean,
    hunks: readonly DiffHunk<MergeLine>[] = diffHunks(base, side, equal),
): SideAlignment {
    const baseToSide = new Map<number, readonly IdLineSpan[]>();
    const sideToBase = new Map<number, readonly IdLineSpan[]>();
    let baseIndex = 0;
    let sideIndex = 0;
    for (const hunk of hunks) {
        while (baseIndex < hunk.start) {
            baseToSide.set(baseIndex, [{ start: sideIndex, end: sideIndex + 1 }]);
            sideToBase.set(sideIndex, [{ start: baseIndex, end: baseIndex + 1 }]);
            baseIndex++;
            sideIndex++;
        }
        const removed = hunk.end - hunk.start;
        const added = hunk.replacement.length;
        if (removed > 0 && added > 0) {
            const baseSpan = [{ start: baseIndex, end: baseIndex + removed }];
            const sideSpan = [{ start: sideIndex, end: sideIndex + added }];
            for (let index = 0; index < removed; index++) {
                baseToSide.set(baseIndex + index, removed === added
                    ? [{ start: sideIndex + index, end: sideIndex + index + 1 }]
                    : sideSpan);
            }
            for (let index = 0; index < added; index++) {
                sideToBase.set(sideIndex + index, removed === added
                    ? [{ start: baseIndex + index, end: baseIndex + index + 1 }]
                    : baseSpan);
            }
        }
        baseIndex = hunk.end;
        sideIndex += added;
    }
    while (baseIndex < base.length && sideIndex < side.length) {
        baseToSide.set(baseIndex, [{ start: sideIndex, end: sideIndex + 1 }]);
        sideToBase.set(sideIndex, [{ start: baseIndex, end: baseIndex + 1 }]);
        baseIndex++;
        sideIndex++;
    }
    return { baseToSide, sideToBase };
}

function combine(spans: readonly IdLineSpan[]): IdLineSpan[] {
    if (spans.length === 0) return [];
    const ordered = [...spans].sort((left, right) => left.start - right.start || left.end - right.end);
    const result: IdLineSpan[] = [];
    for (const span of ordered) {
        const previous = result[result.length - 1];
        if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end);
        else result.push({ start: span.start, end: span.end });
    }
    return result;
}

function outputLookup(direct: ReadonlyMap<number, number>): (spans: readonly IdLineSpan[]) => IdLineSpan[] {
    const cache = new Map<string, IdLineSpan[]>();
    return (spans) => {
        const key = spans.map((span) => `${span.start}:${span.end}`).join(",");
        const cached = cache.get(key);
        if (cached) return cached;
        const found: IdLineSpan[] = [];
        for (const span of spans) {
            for (let line = span.start; line < span.end; line++) {
                const output = direct.get(line);
                if (output !== undefined) found.push({ start: output, end: output + 1 });
            }
        }
        const result = combine(found);
        cache.set(key, result);
        return result;
    };
}

function containsPosition(positions: readonly number[], spans: readonly IdLineSpan[]): boolean {
    for (const span of spans) {
        let low = 0;
        let high = positions.length;
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (positions[middle]! < span.start) low = middle + 1;
            else high = middle;
        }
        if (low < positions.length && positions[low]! < span.end) return true;
    }
    return false;
}

export function oneSidedProvenance(lifted: LiftedIds, tokens: MergeLine[]): IdProvenance {
    const incoming = new Map<number, readonly IdLineSpan[]>();
    for (const marker of lifted.ids) {
        const line = identityLine(tokens, marker);
        incoming.set(marker.line, [{ start: line, end: line + 1 }]);
    }
    return { base: new Map(), head: new Map(), incoming };
}

export function mergeProvenance(
    sources: { base: LiftedIds; head: LiftedIds; incoming: LiftedIds },
    tokens: { base: MergeLine[]; head: MergeLine[]; incoming: MergeLine[] },
    origins: readonly MergeOrigin[],
    equal: (left: MergeLine, right: MergeLine) => boolean,
    hunks?: { head: readonly DiffHunk<MergeLine>[]; incoming: readonly DiffHunk<MergeLine>[] },
): IdProvenance {
    if (sources.base.ids.length === 0 && sources.head.ids.length === 0 && sources.incoming.ids.length === 0) {
        return { base: new Map(), head: new Map(), incoming: new Map() };
    }
    const headAlignment = sameLines(tokens.base, tokens.head)
        ? identityAlignment(tokens.base.length) : align(tokens.base, tokens.head, equal, hunks?.head);
    const incomingAlignment = sameLines(tokens.base, tokens.incoming)
        ? identityAlignment(tokens.base.length) : align(tokens.base, tokens.incoming, equal, hunks?.incoming);
    const direct = {
        base: new Map<number, number>(),
        head: new Map<number, number>(),
        incoming: new Map<number, number>(),
    };
    for (let output = 0; output < origins.length; output++) {
        const origin = origins[output]!;
        if (origin.base !== undefined) direct.base.set(origin.base, output);
        if (origin.head !== undefined) direct.head.set(origin.head, output);
        if (origin.incoming !== undefined) direct.incoming.set(origin.incoming, output);
    }
    const lookup = {
        base: outputLookup(direct.base),
        head: outputLookup(direct.head),
        incoming: outputLookup(direct.incoming),
    };
    const unique = new Map<string, Array<{ source: keyof typeof direct; line: number }>>();
    for (const source of ["base", "head", "incoming"] as const) {
        const grouped = new Map<string, number[]>();
        for (const marker of sources[source].ids) {
            const group = grouped.get(marker.id) ?? [];
            group.push(identityLine(tokens[source], marker));
            grouped.set(marker.id, group);
        }
        for (const [id, group] of grouped) {
            if (group.length !== 1) continue;
            const entries = unique.get(id) ?? [];
            entries.push({ source, line: group[0]! });
            unique.set(id, entries);
        }
    }
    const baseIds = new Set(sources.base.ids.map((marker) => marker.id));
    const idsByLine = (source: "head" | "incoming") => {
        const result = new Map<number, Set<string>>();
        for (const marker of sources[source].ids) {
            const line = identityLine(tokens[source], marker);
            const ids = result.get(line) ?? new Set<string>();
            ids.add(marker.id);
            result.set(line, ids);
        }
        return result;
    };
    const headIds = idsByLine("head");
    const incomingIds = idsByLine("incoming");
    const baseIdentityTexts = new Set<string>();
    for (const marker of sources.base.ids) {
        const text = tokens.base[identityLine(tokens.base, marker)]?.text;
        if (text !== undefined) baseIdentityTexts.add(text);
    }
    const unmarkedLines = (source: "head" | "incoming", ids: Map<number, Set<string>>) => {
        const result = new Map<string, number[]>();
        for (const [line, token] of tokens[source].entries()) {
            if (ids.has(line) || !baseIdentityTexts.has(token.text)) continue;
            const positions = result.get(token.text) ?? [];
            positions.push(line);
            result.set(token.text, positions);
        }
        return result;
    };
    const unmarkedHead = unmarkedLines("head", headIds);
    const unmarkedIncoming = unmarkedLines("incoming", incomingIds);
    const removed = new Map<string, Set<number>>();
    for (const marker of sources.base.ids) {
        const line = identityLine(tokens.base, marker);
        const text = tokens.base[line]?.text;
        if (text === undefined) continue;
        const head = headAlignment.baseToSide.get(line) ?? [];
        const incoming = incomingAlignment.baseToSide.get(line) ?? [];
        if (containsPosition(unmarkedHead.get(text) ?? [], head)
            || containsPosition(unmarkedIncoming.get(text) ?? [], incoming)) {
            const positions = removed.get(marker.id) ?? new Set<number>();
            positions.add(line);
            removed.set(marker.id, positions);
        }
    }
    const removedLines = new Map([...removed].map(([id, positions]) => [id, [...positions].sort((a, b) => a - b)]));
    const baseOutputs = new Map<number, IdLineSpan[]>();
    const outputsForBase = (line: number): IdLineSpan[] => {
        const cached = baseOutputs.get(line);
        if (cached) return cached;
        const found = lookup.base([{ start: line, end: line + 1 }]);
        const head = headAlignment.baseToSide.get(line);
        const incoming = incomingAlignment.baseToSide.get(line);
        const result = combine([
            ...found,
            ...(head ? lookup.head(head) : []),
            ...(incoming ? lookup.incoming(incoming) : []),
        ]);
        baseOutputs.set(line, result);
        return result;
    };
    const result: IdProvenance = { base: new Map(), head: new Map(), incoming: new Map() };
    for (const source of ["base", "head", "incoming"] as const) {
        const mapped = result[source] as Map<number, readonly IdLineSpan[]>;
        for (const marker of sources[source].ids) {
            if (mapped.has(marker.line)) continue;
            const sourceLine = identityLine(tokens[source], marker);
            const baseSpans = source === "base" ? [{ start: sourceLine, end: sourceLine + 1 }]
                : (source === "head" ? headAlignment : incomingAlignment).sideToBase.get(sourceLine) ?? [];
            if (containsPosition(removedLines.get(marker.id) ?? [], baseSpans)) continue;
            let found = lookup[source]([{ start: sourceLine, end: sourceLine + 1 }]);
            if (found.length === 0) {
                const anchors = unique.get(marker.id) ?? [];
                found = combine(anchors.flatMap((anchor) => lookup[anchor.source]([{ start: anchor.line, end: anchor.line + 1 }])));
            }
            if (found.length === 0) {
                const derived: IdLineSpan[] = [];
                for (const span of baseSpans) {
                    for (let line = span.start; line < span.end; line++) derived.push(...outputsForBase(line));
                }
                found = combine(derived);
            }
            if (baseIds.has(marker.id)) {
                const owned: IdLineSpan[] = [];
                for (const span of found) {
                    for (let output = span.start; output < span.end; output++) {
                        const origin = origins[output]!;
                        if (origin.head !== undefined && !headIds.get(origin.head)?.has(marker.id)) continue;
                        if (origin.head === undefined && origin.incoming !== undefined && !incomingIds.get(origin.incoming)?.has(marker.id)) continue;
                        owned.push({ start: output, end: output + 1 });
                    }
                }
                found = combine(owned);
            }
            if (found.length) mapped.set(marker.line, found);
        }
    }
    return result;
}
