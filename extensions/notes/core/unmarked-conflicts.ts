import type { MergeLine } from "./provenance.ts";

interface ContentLine {
    line: number;
    value: MergeLine;
    text: string;
}

interface Content {
    lines: ContentLine[];
    positions: Map<string, number>;
    ids: Map<string, number>;
}

interface Span {
    start: number;
    end: number;
}

export interface ConflictStep {
    base: Span;
    head: Span;
    incoming: Span;
    ambiguous: boolean;
    trimBoundary?: boolean;
}

interface Boundary {
    base: number;
    head: number;
    incoming: number;
    marked?: boolean;
}

function content(tokens: readonly MergeLine[]): Content {
    const lines: ContentLine[] = [];
    const positions = new Map<string, number>();
    const ids = new Map<string, number>();
    for (const [line, value] of tokens.entries()) {
        if (!value.text.trim()) continue;
        const text = value.text.replace(/\r?\n$/, "");
        const index = lines.length;
        lines.push({ line, value, text });
        positions.set(text, positions.has(text) ? -1 : index);
        if (value.id !== undefined) ids.set(value.id, ids.has(value.id) ? -1 : index);
    }
    return { lines, positions, ids };
}

function boundaries(
    base: Content, head: Content, incoming: Content,
    equal: (left: MergeLine, right: MergeLine) => boolean,
): Boundary[] | null {
    const result: Boundary[] = [{ base: -1, head: -1, incoming: -1 }];
    for (const [index, line] of base.lines.entries()) {
        const id = line.value.id;
        const headIdIndex = id !== undefined && base.ids.get(id) === index ? head.ids.get(id) : undefined;
        const mineIdIndex = id !== undefined && base.ids.get(id) === index ? incoming.ids.get(id) : undefined;
        const marked = headIdIndex !== undefined && headIdIndex >= 0 && mineIdIndex !== undefined && mineIdIndex >= 0;
        if (!marked && base.positions.get(line.text) !== index) continue;
        const headIndex = marked ? headIdIndex : head.positions.get(line.text);
        const incomingIndex = marked ? mineIdIndex : incoming.positions.get(line.text);
        if (headIndex === undefined || headIndex < 0 || incomingIndex === undefined || incomingIndex < 0) continue;
        const sameBoundary = (other: ContentLine) => equal(line.value, other.value)
            || (line.value.id === other.value.id && line.text === other.text
                && (!line.value.text.endsWith("\n") || !other.value.text.endsWith("\n")));
        if (!marked && (!sameBoundary(head.lines[headIndex]!) || !sameBoundary(incoming.lines[incomingIndex]!))) continue;
        const previous = result[result.length - 1]!;
        if (headIndex <= previous.head || incomingIndex <= previous.incoming) return null;
        result.push({ base: index, head: headIndex, incoming: incomingIndex, marked });
    }
    result.push({ base: base.lines.length, head: head.lines.length, incoming: incoming.lines.length });
    return result;
}

function sameContent(
    base: readonly ContentLine[], side: readonly ContentLine[],
    equal: (left: MergeLine, right: MergeLine) => boolean,
): boolean {
    return base.length === side.length && base.every((line, index) => equal(line.value, side[index]!.value));
}

function sameIdentities(base: readonly ContentLine[], side: readonly ContentLine[]): boolean {
    return base.length === side.length && base.every((line, index) => line.value.id === side[index]!.value.id);
}

function unchangedRepeats(
    originals: readonly ContentLine[], side: readonly ContentLine[], positions: ReadonlyMap<string, number>,
): boolean {
    const counts = new Map<string, number>();
    for (const line of originals) {
        if (positions.get(line.text) === -1) counts.set(line.text, (counts.get(line.text) ?? 0) + 1);
    }
    for (const line of side) {
        const count = counts.get(line.text);
        if (count !== undefined) counts.set(line.text, count - 1);
    }
    return [...counts.values()].every((count) => count === 0);
}

function wordCounts(text: string): Map<string, number> {
    const result = new Map<string, number>();
    for (const word of text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
        result.set(word, (result.get(word) ?? 0) + 1);
    }
    return result;
}

function balancedAmbiguity(
    base: readonly ContentLine[], head: readonly ContentLine[], incoming: readonly ContentLine[],
    equal: (left: MergeLine, right: MergeLine) => boolean,
): boolean {
    if (base.length < 2 || base.length !== head.length || base.length !== incoming.length) return false;
    const overlaps = base.reduce((count, line, index) => count
        + Number(!equal(line.value, head[index]!.value) && !equal(line.value, incoming[index]!.value)), 0);
    if (overlaps === 0) return false;
    let work = 0;
    for (const [index, line] of base.entries()) {
        const headChanged = !equal(line.value, head[index]!.value);
        const mineChanged = !equal(line.value, incoming[index]!.value);
        const changed = headChanged && mineChanged && overlaps > 1 ? [head[index]!, incoming[index]!]
            : headChanged !== mineChanged ? [headChanged ? head[index]! : incoming[index]!] : [];
        for (const candidateLine of changed) {
            work += line.text.length + candidateLine.text.length;
            if (work > 250000) return true;
            const original = wordCounts(line.text);
            const candidate = wordCounts(candidateLine.text);
            const [smaller, larger] = original.size < candidate.size ? [original, candidate] : [candidate, original];
            let shared = false;
            for (const word of smaller.keys()) {
                if (larger.has(word)) {
                    shared = true;
                    break;
                }
            }
            if (!shared) return true;
        }
    }
    return false;
}

function matches(
    base: readonly ContentLine[], side: readonly ContentLine[], positions: ReadonlyMap<string, number>,
    budget: { work: number },
): number[] | null {
    if (base.length * side.length > 8192) return null;
    let characters = 0;
    for (const line of base) characters += line.text.length;
    for (const line of side) characters += line.text.length;
    if (characters > 250000) return null;
    const originals = base.map((line) => wordCounts(line.text));
    const candidates = side.map((line) => wordCounts(line.text));
    const selected: number[] = [];
    let previous = -1;
    for (const words of originals) {
        let best = 0;
        let winner = -1;
        let tied = false;
        for (const [index, candidate] of candidates.entries()) {
            const [smaller, larger] = words.size < candidate.size ? [words, candidate] : [candidate, words];
            budget.work += smaller.size;
            if (budget.work > 50000) return null;
            let score = 0;
            for (const [word, count] of smaller) score += Math.min(count, larger.get(word) ?? 0);
            if (score > best) {
                best = score;
                winner = index;
                tied = false;
            } else if (score > 0 && score === best) {
                tied = true;
            }
        }
        if (winner <= previous || tied || positions.get(side[winner]!.text) === -1) return null;
        selected.push(winner);
        previous = winner;
    }
    return selected;
}

function span(lines: readonly ContentLine[], emptyAt: number): Span {
    if (lines.length === 0) return { start: emptyAt, end: emptyAt };
    return { start: lines[0]!.line, end: lines[lines.length - 1]!.line + 1 };
}

export function unmarkedConflictSteps(
    sources: { base: readonly MergeLine[]; head: readonly MergeLine[]; incoming: readonly MergeLine[] },
    equal: (left: MergeLine, right: MergeLine) => boolean,
): ConflictStep[] {
    const base = content(sources.base);
    const head = content(sources.head);
    const incoming = content(sources.incoming);
    const bounds = boundaries(base, head, incoming, equal);
    if (!bounds) return [];
    const result: ConflictStep[] = [];
    for (let index = 1; index < bounds.length; index++) {
        const previous = bounds[index - 1]!;
        const next = bounds[index]!;
        const originals = base.lines.slice(previous.base + 1, next.base);
        const heads = head.lines.slice(previous.head + 1, next.head);
        const mines = incoming.lines.slice(previous.incoming + 1, next.incoming);
        if (originals.length === 0) continue;
        if (originals.some((line) => line.value.id !== undefined)) continue;
        const sameHead = sameContent(originals, heads, equal);
        const sameMine = sameContent(originals, mines, equal);
        if ((sameHead && sameIdentities(originals, heads)) || (sameMine && sameIdentities(originals, mines))) continue;
        const repeated = originals.some((line) => base.positions.get(line.text) === -1);
        if (repeated && ((sameHead && unchangedRepeats(originals, mines, base.positions))
            || (sameMine && unchangedRepeats(originals, heads, base.positions)))) continue;
        const hasInsert = heads.length > originals.length || mines.length > originals.length;
        const balanced = !hasInsert && !repeated && balancedAmbiguity(originals, heads, mines, equal);
        if (!hasInsert && !balanced && (!repeated || sameHead || sameMine)) continue;
        const budget = { work: 0 };
        const headMatches = repeated || heads.length === 0 ? null : matches(originals, heads, head.positions, budget);
        const mineMatches = headMatches && mines.length > 0 ? matches(originals, mines, incoming.positions, budget) : null;
        if (!headMatches || !mineMatches) {
            const baseSpan = span(originals, sources.base.length);
            const headSpan = span(heads, head.lines[next.head]?.line ?? sources.head.length);
            const mineSpan = span(mines, incoming.lines[next.incoming]?.line ?? sources.incoming.length);
            const trimBoundary = heads.length === 0 || mines.length === 0;
            if (trimBoundary) {
                baseSpan.end = base.lines[next.base]?.line ?? sources.base.length;
                headSpan.end = head.lines[next.head]?.line ?? sources.head.length;
                mineSpan.end = incoming.lines[next.incoming]?.line ?? sources.incoming.length;
                if (next.base === base.lines.length) {
                    baseSpan.start = previous.base < 0 ? 0 : base.lines[previous.base]!.line + 1;
                    headSpan.start = previous.head < 0 ? 0 : head.lines[previous.head]!.line + 1;
                    mineSpan.start = previous.incoming < 0 ? 0 : incoming.lines[previous.incoming]!.line + 1;
                }
            }
            result.push({ base: baseSpan, head: headSpan, incoming: mineSpan, ambiguous: true, trimBoundary });
            continue;
        }
        for (const [original, line] of originals.entries()) {
            result.push({
                base: { start: line.line, end: line.line + 1 },
                head: { start: heads[headMatches[original]!]!.line, end: heads[headMatches[original]!]!.line + 1 },
                incoming: { start: mines[mineMatches[original]!]!.line, end: mines[mineMatches[original]!]!.line + 1 },
                ambiguous: false,
            });
        }
    }
    if (result.length === 0) return result;
    for (const boundary of bounds) {
        if (!boundary.marked) continue;
        const baseLine = base.lines[boundary.base]!.line;
        const headLine = head.lines[boundary.head]!.line;
        const mineLine = incoming.lines[boundary.incoming]!.line;
        result.push({
            base: { start: baseLine, end: baseLine + 1 },
            head: { start: headLine, end: headLine + 1 },
            incoming: { start: mineLine, end: mineLine + 1 },
            ambiguous: false,
        });
    }
    return result.sort((left, right) => left.base.start - right.base.start);
}
