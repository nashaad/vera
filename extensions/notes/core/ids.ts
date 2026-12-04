import { diffHunks, lines } from "./diff.ts";

export interface LiftedId {
    id: string;
    line: number;
    start: number;
    end: number;
    standalone: boolean;
    leftover: boolean;
    marker: string;
}

export interface LiftedIds {
    text: string;
    ids: LiftedId[];
}

export interface IdAlias {
    id: string;
    target: string;
}

export interface RestoredIds {
    text: string;
    aliases: IdAlias[];
    deletedIds: string[];
    duplicates: string[];
}

interface ScannedLine {
    raw: string;
    body: string;
    start: number;
    code: boolean;
}

function scan(text: string): ScannedLine[] {
    let fence: { marker: string; length: number } | undefined;
    let offset = 0;
    return lines(text).map((raw) => {
        const body = raw.replace(/\r?\n$/, "");
        const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(body);
        let code = fence !== undefined;
        if (match) {
            const marker = match[1]!;
            if (!fence && (marker[0] !== "`" || !match[2]!.includes("`"))) {
                fence = { marker: marker[0]!, length: marker.length };
                code = true;
            } else if (fence && marker[0] === fence.marker && marker.length >= fence.length && /^\s*$/.test(match[2]!)) {
                fence = undefined;
                code = true;
            }
        }
        const result = { raw, body, start: offset, code };
        offset += raw.length;
        return result;
    });
}

function inlineCodeCursor(text: string): (position: number) => boolean {
    const ticks = text.matchAll(/`+/g);
    let next = ticks.next();
    let open = 0;
    return (position) => {
        while (!next.done && next.value.index! < position) {
            const length = next.value[0].length;
            if (!open) open = length;
            else if (open === length) open = 0;
            next = ticks.next();
        }
        return open !== 0;
    };
}

export function liftIds(text: string, knownIds: readonly string[] = []): LiftedIds {
    return liftIdsWithKnown(text, new Set(knownIds));
}

export function liftIdsWithKnown(text: string, known: ReadonlySet<string>): LiftedIds {
    const scanned = scan(text);
    const ids: LiftedId[] = [];
    for (let index = 0; index < scanned.length; index++) {
        const line = scanned[index]!;
        if (line.code || /^(?: {4}|\t)/.test(line.body) && !/^\s*(?:[-+*]|\d+[.)])\s/.test(line.body)) continue;
        const inlineCode = inlineCodeCursor(line.body);
        for (const embedded of line.body.matchAll(/[ \t]\^([A-Za-z0-9-]+)(?=[ \t])/g)) {
            const caret = embedded.index! + 1;
            if (!known.has(embedded[1]!) || inlineCode(caret)) continue;
            const start = line.start + embedded.index!;
            const end = start + embedded[0].length;
            ids.push({ id: embedded[1]!, line: index, start, end, standalone: false, leftover: true, marker: embedded[0] });
        }
        const match = /(?:^|[ \t])\^([A-Za-z0-9-]+)$/.exec(line.body);
        if (!match) continue;
        const caret = line.body.length - match[1]!.length - 1;
        if (inlineCode(caret)) continue;
        const standalone = line.body.slice(0, caret).trim() === "";
        if (standalone && (!scanned[index - 1] || scanned[index - 1]!.body.trim() !== "" || (scanned[index + 1] && scanned[index + 1]!.body.trim() !== ""))) continue;
        const start = line.start + (standalone ? caret : match.index);
        const end = line.start + line.body.length;
        ids.push({ id: match[1]!, line: index, start, end, standalone, leftover: false, marker: text.slice(start, end) });
    }
    const pieces: string[] = [];
    let cursor = 0;
    for (const id of ids) {
        pieces.push(text.slice(cursor, id.start));
        cursor = id.end;
    }
    pieces.push(text.slice(cursor));
    return { text: pieces.join(""), ids };
}

export interface IdLineSpan {
    start: number;
    end: number;
}

export interface IdProvenance {
    base: ReadonlyMap<number, readonly IdLineSpan[]>;
    head: ReadonlyMap<number, readonly IdLineSpan[]>;
    incoming: ReadonlyMap<number, readonly IdLineSpan[]>;
}

function alignment(before: string[], after: string[]): Map<number, IdLineSpan> {
    const result = new Map<number, IdLineSpan>();
    let source = 0;
    let target = 0;
    for (const hunk of diffHunks(before, after)) {
        while (source < hunk.start) {
            result.set(source++, { start: target, end: target + 1 });
            target++;
        }
        const removed = hunk.end - hunk.start;
        const added = hunk.replacement.length;
        const shared = { start: target, end: target + added };
        for (let i = 0; i < removed; i++) {
            if (added === 0) continue;
            result.set(source + i, removed === added ? { start: target + i, end: target + i + 1 } : shared);
        }
        source = hunk.end;
        target += added;
    }
    while (source < before.length && target < after.length) {
        result.set(source++, { start: target, end: target + 1 });
        target++;
    }
    return result;
}

function overlap(left: string, right: string): number {
    const counts = new Map<string, number>();
    for (const word of left.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) counts.set(word, (counts.get(word) ?? 0) + 1);
    let score = 0;
    for (const word of right.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
        const count = counts.get(word) ?? 0;
        if (count > 0) { score++; counts.set(word, count - 1); }
    }
    return score;
}

function bestLine(source: string, candidates: readonly IdLineSpan[] | undefined, target: string[]): number | undefined {
    if (!candidates) return undefined;
    let best: number | undefined;
    let score = -1;
    for (const span of candidates) {
        for (let index = span.start; index < span.end; index++) {
            if (!target[index]?.trim()) continue;
            const next = overlap(source, target[index]!);
            if (next > score) { best = index; score = next; }
        }
    }
    return best;
}

export function normalizePastedIds(head: string, incoming: string): { text: string; strippedIds: string[]; duplicates: string[] } {
    const pasted = liftIds(incoming);
    if (new Set(pasted.ids.map((item) => item.id)).size === pasted.ids.length) {
        return { text: incoming, strippedIds: [], duplicates: [] };
    }
    const existing = liftIds(head);
    const headCounts = new Map<string, number>();
    for (const item of existing.ids) headCounts.set(item.id, (headCounts.get(item.id) ?? 0) + 1);
    const positions = alignment(lines(existing.text), lines(pasted.text));
    const byId = new Map<string, LiftedId[]>();
    for (const item of pasted.ids) {
        const group = byId.get(item.id) ?? [];
        group.push(item);
        byId.set(item.id, group);
    }
    const keep = new Set<LiftedId>();
    const keptCounts = new Map<string, number>();
    const cursors = new Map<string, number>();
    for (const item of existing.ids) {
        const span = positions.get(item.line);
        const group = byId.get(item.id);
        if (!span || !group) continue;
        const key = `${item.id}\0${span.start}\0${span.end}`;
        let index = cursors.get(key);
        if (index === undefined) {
            let low = 0;
            let high = group.length;
            while (low < high) {
                const middle = Math.floor((low + high) / 2);
                if (group[middle]!.line < span.start) low = middle + 1;
                else high = middle;
            }
            index = low;
        }
        while (index < group.length && group[index]!.line < span.end && keep.has(group[index]!)) index++;
        const match = index < group.length && group[index]!.line < span.end ? group[index] : undefined;
        cursors.set(key, index + 1);
        if (match) {
            keep.add(match);
            keptCounts.set(item.id, (keptCounts.get(item.id) ?? 0) + 1);
        }
    }
    for (const [id, group] of byId) {
        let left = (headCounts.get(id) ?? 1) - (keptCounts.get(id) ?? 0);
        for (const item of group) {
            if (left <= 0) break;
            if (!keep.has(item)) { keep.add(item); left--; }
        }
    }
    const removed = pasted.ids.filter((item) => !keep.has(item));
    const pieces: string[] = [];
    let cursor = 0;
    for (const item of removed) {
        pieces.push(incoming.slice(cursor, item.start));
        cursor = item.end;
    }
    pieces.push(incoming.slice(cursor));
    const counts = new Map<string, number>();
    for (const item of keep) counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
    return { text: pieces.join(""), strippedIds: removed.map((item) => item.id), duplicates: [...counts].filter(([, count]) => count > 1).map(([id]) => id) };
}

export class MissingIdProvenanceError extends Error {
    constructor() {
        super("Paragraph ID restoration needs source provenance for repeated text");
        this.name = "MissingIdProvenanceError";
    }
}

function hasRepeatedIdText(source: LiftedIds): boolean {
    const sourceLines = lines(source.text);
    const counts = new Map<string, number>();
    const blocks = new Map<string, number>();
    const preceding = new Map<number, string>();
    let current: string[] = [];
    let previous = "";
    for (let index = 0; index < sourceLines.length; index++) {
        const line = sourceLines[index]!;
        if (line.trim()) {
            counts.set(line, (counts.get(line) ?? 0) + 1);
            current.push(line);
        } else {
            if (current.length) {
                previous = current.join("");
                blocks.set(previous, (blocks.get(previous) ?? 0) + 1);
                current = [];
            }
            preceding.set(index, previous);
        }
    }
    if (current.length) {
        previous = current.join("");
        blocks.set(previous, (blocks.get(previous) ?? 0) + 1);
    }
    return source.ids.some((item) => item.standalone
        ? (blocks.get(preceding.get(item.line) ?? previous) ?? 0) > 1
        : (counts.get(sourceLines[item.line] ?? "") ?? 0) > 1);
}

interface IdInsertion {
    position: number;
    text: string;
}

function standaloneInsertion(scanned: readonly ScannedLine[], ownerIndex: number, marker: string, fallbackNewline: string): IdInsertion {
    const owner = scanned[ownerIndex]!;
    const newline = owner.raw.endsWith("\r\n") ? "\r\n" : owner.raw.endsWith("\n") ? "\n" : fallbackNewline;
    const next = scanned[ownerIndex + 1];
    if (!next) {
        return {
            position: owner.start + owner.raw.length,
            text: (owner.raw.endsWith("\n") ? newline : newline + newline) + marker,
        };
    }
    if (next.body.trim()) {
        return { position: next.start, text: `${newline}${marker}${newline}${newline}` };
    }
    const second = scanned[ownerIndex + 2];
    if (!second) return { position: next.start + next.raw.length, text: marker };
    if (second.body.trim()) return { position: second.start, text: `${marker}${newline}${newline}` };
    const following = scanned[ownerIndex + 3];
    return {
        position: second.start + second.body.length,
        text: marker + (following && following.body.trim() ? newline : ""),
    };
}

export function restoreIds(base: string, head: string, incoming: string, merged: string, provenance?: IdProvenance): RestoredIds {
    const { strippedIds: _, linePositions: __, ...restored } = restoreIdsForMerge(base, head, incoming, merged, provenance);
    return restored;
}

interface RestorationSources {
    base: LiftedIds;
    head: LiftedIds;
    incoming: LiftedIds;
}

interface MergeRestoredIds extends RestoredIds {
    strippedIds: string[];
    linePositions: number[];
}

function restoredLinePositions(
    anchors: readonly number[], scanned: readonly ScannedLine[], insertions: readonly IdInsertion[],
    original: string, restored: string, originalLineCount: number,
): number[] {
    const ordered = anchors.map((line, index) => ({ line, index, offset: scanned[line]?.start ?? original.length }))
        .sort((left, right) => left.offset - right.offset);
    const result = new Array<number>(anchors.length);
    const endsInLine = (text: string) => text.length > 0 && !text.endsWith("\n") ? 1 : 0;
    const trailingAdjustment = endsInLine(restored) - endsInLine(original);
    let insertionIndex = 0;
    let addedLines = 0;
    for (const anchor of ordered) {
        while (insertionIndex < insertions.length && insertions[insertionIndex]!.position <= anchor.offset) {
            const text = insertions[insertionIndex++]!.text;
            for (let index = 0; index < text.length; index++) if (text[index] === "\n") addedLines++;
        }
        result[anchor.index] = anchor.line + addedLines
            + (anchor.line >= originalLineCount ? trailingAdjustment : 0);
    }
    return result;
}

export function restoreIdsForMerge(
    base: string, head: string, incoming: string, merged: string, provenance?: IdProvenance,
    lifted?: RestorationSources, anchors: readonly number[] = [],
): MergeRestoredIds {
    const original = lifted?.base ?? liftIds(base);
    const originalIds = new Set(original.ids.map((item) => item.id));
    const strippedIds: string[] = [];
    const known = original.ids.map((item) => item.id);
    const sources = [lifted?.head ?? liftIds(head, known), lifted?.incoming ?? liftIds(incoming, known), original];
    const output = merged.includes("^") ? liftIds(merged, known) : { text: merged, ids: [] };
    if (sources.every((source) => source.ids.length === 0) && output.ids.length === 0) {
        return { text: merged, aliases: [], deletedIds: [], duplicates: [], strippedIds, linePositions: [...anchors] };
    }
    if (head === incoming && output.text === sources[0]!.text && new Set(sources[0]!.ids.map((item) => item.line)).size === sources[0]!.ids.length) {
        const counts = new Map<string, number>();
        for (const item of sources[0]!.ids) counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
        return { text: head, aliases: [], deletedIds: [...new Set(original.ids.map((item) => item.id))].filter((id) => !counts.has(id)), duplicates: [...counts].filter(([, count]) => count > 1).map(([id]) => id), strippedIds, linePositions: [...anchors] };
    }
    if (!provenance && sources.some(hasRepeatedIdText)) throw new MissingIdProvenanceError();
    const target = lines(output.text);
    const incomingLines = lines(sources[1]!.text);
    const incomingMap = provenance?.incoming
        ?? new Map([...alignment(incomingLines, target)].map(([line, span]) => [line, [span]]));
    const assignments = new Map<number, { id: string; marker: string; standalone: boolean; newline: string }>();
    const aliases: IdAlias[] = [];
    const placed = new Set<string>();
    const placedLines = new Map<string, Set<number>>();
    const limits = new Map<string, number>();
    for (const source of sources.slice(0, 2)) {
        const counts = new Map<string, number>();
        for (const item of source.ids) counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
        for (const [id, count] of counts) limits.set(id, Math.max(limits.get(id) ?? 0, count));
    }
    const all = new Set(provenance ? [...sources[0]!.ids, ...original.ids].map((item) => item.id) : []);
    const incomingIds = new Map<string, LiftedId[]>();
    for (const item of sources[1]!.ids) {
        const group = incomingIds.get(item.id) ?? [];
        group.push(item);
        incomingIds.set(item.id, group);
    }
    const incomingTerminalIds = new Set(sources[1]!.ids.filter((item) => !item.leftover).map((item) => item.id));
    const consumedIncoming = new Set<LiftedId>();
    const incomingOffsets = new Map<string, number>();
    for (const [sourceIndex, source] of sources.entries()) {
        const sourceLines = lines(source.text);
        const newline = source.text.includes("\r\n") ? "\r\n" : "\n";
        const sourceAlignment = provenance ? undefined : alignment(sourceLines, target);
        const mapped = provenance
            ? [provenance.head, provenance.incoming, provenance.base][sourceIndex]!
            : new Map([...sourceAlignment!].map(([line, span]) => [line, [span]]));
        const ordered = [...source.ids].sort((a, b) => {
            const priority = (item: LiftedId) => item.leftover ? 2 : incomingTerminalIds.has(item.id) ? 0 : 1;
            return priority(a) - priority(b);
        });
        for (const item of ordered) {
            if (!provenance) all.add(item.id);
            const candidates = mapped.get(item.line);
            if (provenance && !candidates) continue;
            const group = incomingIds.get(item.id) ?? [];
            let offset = incomingOffsets.get(item.id) ?? 0;
            while (offset < group.length && consumedIncoming.has(group[offset]!)) offset++;
            incomingOffsets.set(item.id, offset);
            const carried = sourceIndex === 1 ? item : group[offset];
            const carriedCandidates = carried ? incomingMap.get(carried.line) : undefined;
            const carriedLine = carried?.standalone ? carriedCandidates?.[0]?.start : carried ? bestLine(incomingLines[carried.line] ?? "", carriedCandidates, target) : undefined;
            let unchangedHead: number | undefined;
            if (source === sources[0] && candidates) {
                for (const span of candidates) {
                    for (let index = span.start; index < span.end; index++) {
                        if (target[index] === sourceLines[item.line]) { unchangedHead = index; break; }
                    }
                    if (unchangedHead !== undefined) break;
                }
            }
            const carriedWithin = carriedLine !== undefined && (!provenance || !candidates
                || candidates.some((span) => span.start <= carriedLine && carriedLine < span.end)) ? carriedLine : undefined;
            const fallback = item.standalone ? candidates?.[0]?.start : bestLine(sourceLines[item.line] ?? "", candidates, target);
            const targetLine = provenance
                ? carriedWithin ?? unchangedHead ?? fallback
                : unchangedHead ?? carriedWithin ?? fallback;
            if (targetLine === undefined) continue;
            if (carried && carriedLine === targetLine) consumedIncoming.add(carried);
            const existingLines = placedLines.get(item.id) ?? new Set<number>();
            if (existingLines.has(targetLine)) continue;
            if (existingLines.size >= (limits.get(item.id) ?? 1)) {
                if (sourceIndex === 1 && !originalIds.has(item.id)) strippedIds.push(item.id);
                continue;
            }
            existingLines.add(targetLine);
            placedLines.set(item.id, existingLines);
            const previous = assignments.get(targetLine);
            if (previous && previous.id !== item.id) aliases.push({ id: item.id, target: previous.id });
            else assignments.set(targetLine, { ...item, newline });
            placed.add(item.id);
        }
    }
    const outputNewline = output.text.includes("\r\n") ? "\r\n" : "\n";
    for (const item of output.ids) {
        if (!placed.has(item.id)) {
            assignments.set(item.line, { ...item, newline: outputNewline });
            placed.add(item.id);
        }
    }
    const scanned = scan(output.text);
    if (assignments.has(scanned.length) && (output.text === "" || output.text.endsWith("\n"))) {
        scanned.push({ raw: "", body: "", start: output.text.length, code: false });
    }
    const insertions: IdInsertion[] = [];
    for (const [index, item] of assignments) {
        const line = scanned[index];
        if (!line) continue;
        insertions.push(item.standalone && line.body.trim()
            ? standaloneInsertion(scanned, index, item.marker, item.newline)
            : { position: line.start + line.body.length, text: item.marker });
    }
    insertions.sort((left, right) => left.position - right.position);
    const pieces: string[] = [];
    let cursor = 0;
    for (const insertion of insertions) {
        pieces.push(output.text.slice(cursor, insertion.position), insertion.text);
        cursor = insertion.position;
    }
    pieces.push(output.text.slice(cursor));
    const text = pieces.join("");
    const linePositions = restoredLinePositions(anchors, scanned, insertions, output.text, text, target.length);
    const counts = new Map<string, number>();
    for (const item of liftIds(text).ids) counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
    return { text, aliases, deletedIds: [...all].filter((id) => !placed.has(id)), duplicates: [...counts].filter(([, count]) => count > 1).map(([id]) => id), strippedIds, linePositions };
}

export interface TextRange {
    start: number;
    end: number;
}

function* linkRanges(text: string): Generator<TextRange> {
    let position = 0;
    let closeBracket = -1;
    let closeParen = -1;
    let noMoreParens = false;
    while (position < text.length) {
        if (text[position] !== "[") {
            position++;
            continue;
        }
        if (closeBracket < position + 1) closeBracket = text.indexOf("]", position + 1);
        if (closeBracket < 0) return;
        if (text[position + 1] === "[" && closeBracket > position + 2 && text[closeBracket + 1] === "]") {
            yield { start: position, end: closeBracket + 2 };
            position = closeBracket + 2;
            continue;
        }
        if (text[closeBracket + 1] === "(") {
            if (!noMoreParens && closeParen < closeBracket + 2) {
                closeParen = text.indexOf(")", closeBracket + 2);
                noMoreParens = closeParen < 0;
            }
            if (closeParen >= 0) {
                yield { start: position, end: closeParen + 1 };
                position = closeParen + 1;
                continue;
            }
        }
        position++;
    }
}

export function escapeStrayCarets(text: string, knownIds: readonly string[] = [], range?: TextRange): { text: string; escaped: number } {
    const known = new Set(knownIds);
    const valid = new Set(liftIds(text, knownIds).ids.filter((item) => known.has(item.id)).map((item) => item.end - item.id.length - 1));
    const parts: string[] = [];
    let escaped = 0;
    for (const line of scan(text)) {
        if (line.code) {
            parts.push(line.raw);
            continue;
        }
        const inlineCode = inlineCodeCursor(line.body);
        const links = linkRanges(line.body);
        let link = links.next();
        let last = 0;
        for (let index = 0; index < line.body.length; index++) {
            const absolute = line.start + index;
            if (line.body[index] !== "^" || (range && (absolute < range.start || absolute >= range.end))
                || valid.has(absolute) || inlineCode(index)) continue;
            while (!link.done && link.value.end <= index) link = links.next();
            if (!link.done && link.value.start <= index && index < link.value.end) continue;
            let slashes = 0;
            for (let j = index - 1; j >= 0 && line.body[j] === "\\"; j--) slashes++;
            if (slashes % 2 === 0) {
                parts.push(line.raw.slice(last, index), "\\");
                last = index;
                escaped++;
            }
        }
        parts.push(line.raw.slice(last));
    }
    return { text: parts.join(""), escaped };
}

export function generateId(existing: Iterable<string>, random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
    const used = new Set(existing);
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (let attempt = 0; attempt < 1024; attempt++) {
        let id = "";
        for (const byte of random(new Uint8Array(12))) {
            if (byte < 252) id += alphabet[byte % 36];
            if (id.length === 6) break;
        }
        if (id.length === 6 && !used.has(id)) return id;
    }
    throw new Error("Unable to generate a unique paragraph ID");
}
