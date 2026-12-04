import { diffHunks, lines } from "./diff.ts";
import { escapeStrayCarets, liftIds, normalizePastedIds, restoreIds } from "./ids.ts";
import type { IdAlias, IdLineSpan, LiftedId } from "./ids.ts";
import { checkMergeReparse } from "./parse.ts";
import type { ReparseFailure } from "./parse.ts";

export type PatchKind = "replace" | "insert_before" | "insert_after";

export interface PatchOperation {
    op: PatchKind;
    anchor: string;
    text: string;
}

export interface ChangedParagraph {
    base_text: string;
    head_text: string;
}

export interface PatchSuccess {
    ok: true;
    text: string;
    kept_ids: string[];
    escaped: number;
    broken_links: string[];
    aliases: IdAlias[];
    deleted_ids: string[];
    stripped_ids: string[];
}

export interface AnchorNotFound {
    ok: false;
    error: "anchor_not_found";
    head_rev: number;
}

export interface AnchorAmbiguous {
    ok: false;
    error: "anchor_ambiguous";
    matches: number;
}

export interface ParagraphChanged {
    ok: false;
    error: "paragraph_changed";
    head_rev: number;
    paragraphs: ChangedParagraph[];
}

export interface InvalidPatch {
    ok: false;
    error: "invalid_merge";
    failures: ReparseFailure[];
}

export type PatchResult = PatchSuccess | AnchorNotFound | AnchorAmbiguous | ParagraphChanged | InvalidPatch;

interface LinePosition {
    text: string;
    start: number;
}

interface LineAlignment {
    baseIndex?: number;
    baseText?: string;
}

function positions(text: string): LinePosition[] {
    const result: LinePosition[] = [];
    let offset = 0;
    for (const line of lines(text)) {
        result.push({ text: line, start: offset });
        offset += line.length;
    }
    return result;
}

function matchPositions(text: string, anchor: string): { first: number; count: number } {
    if (!anchor) return { first: 0, count: text.length + 1 };
    let first = -1;
    let count = 0;
    let from = 0;
    while (from <= text.length - anchor.length) {
        const match = text.indexOf(anchor, from);
        if (match < 0) break;
        if (first < 0) first = match;
        count++;
        from = match + 1;
    }
    return { first, count };
}

function withoutEnding(text: string): string {
    return text.replace(/\r?\n$/, "");
}

function alignment(base: LinePosition[], head: LinePosition[]): LineAlignment[] {
    const result: LineAlignment[] = [];
    const hunks = diffHunks(base.map((line) => line.text), head.map((line) => line.text));
    let baseIndex = 0;
    for (const hunk of hunks) {
        while (baseIndex < hunk.start) result.push({ baseIndex: baseIndex++ });
        const removed = base.slice(hunk.start, hunk.end);
        for (let index = 0; index < hunk.replacement.length; index++) {
            result.push({ baseText: removed[index]?.text ?? "" });
        }
        baseIndex = hunk.end;
    }
    while (baseIndex < base.length) result.push({ baseIndex: baseIndex++ });
    return result;
}

function staleParagraphs(
    baseText: string,
    headText: string,
    start: number,
    end: number,
): { paragraphs: ChangedParagraph[]; baseStart?: number } {
    const base = positions(baseText);
    const head = positions(headText);
    const aligned = alignment(base, head);
    const paragraphs: ChangedParagraph[] = [];
    let firstBaseStart: number | undefined;

    for (let index = 0; index < head.length; index++) {
        const line = head[index]!;
        const lineEnd = line.start + line.text.length;
        if (lineEnd <= start || line.start >= end) continue;
        const match = aligned[index];
        if (match?.baseIndex === undefined) {
            paragraphs.push({ base_text: withoutEnding(match?.baseText ?? ""), head_text: withoutEnding(line.text) });
            continue;
        }
        if (firstBaseStart === undefined) {
            firstBaseStart = base[match.baseIndex]!.start + Math.max(0, start - line.start);
        }
    }

    if (paragraphs.length === 0 && firstBaseStart !== undefined
        && baseText.slice(firstBaseStart, firstBaseStart + end - start) !== headText.slice(start, end)) {
        const line = head.find((item) => item.start <= start && start < item.start + item.text.length);
        paragraphs.push({ base_text: "", head_text: withoutEnding(line?.text ?? "") });
    }
    return { paragraphs, baseStart: firstBaseStart };
}

function applyAt(text: string, operation: PatchOperation, start: number): string {
    const end = start + operation.anchor.length;
    if (operation.op === "replace") return text.slice(0, start) + operation.text + text.slice(end);
    if (operation.op === "insert_before") return text.slice(0, start) + operation.text + text.slice(start);
    return text.slice(0, end) + operation.text + text.slice(end);
}

interface TrackedLine {
    line: number;
    start: number;
    end: number;
    active: boolean;
}

function trackedLines(text: string, ids: readonly LiftedId[]): TrackedLine[] {
    const source = positions(text);
    const seen = new Set<number>();
    const tracked: TrackedLine[] = [];
    for (const item of ids) {
        if (seen.has(item.line)) continue;
        seen.add(item.line);
        const line = source[item.line];
        tracked.push({
            line: item.line,
            start: line?.start ?? text.length,
            end: line ? line.start + line.text.length : text.length,
            active: true,
        });
    }
    return tracked;
}

function trackEdit(tracked: TrackedLine[], start: number, end: number, inserted: number): void {
    const delta = inserted - (end - start);
    for (const line of tracked) {
        if (!line.active) continue;
        if (start === end) {
            if (start <= line.start) { line.start += inserted; line.end += inserted; }
            else if (start < line.end) line.end += inserted;
        } else if (line.end <= start) {
            continue;
        } else if (line.start >= end) {
            line.start += delta;
            line.end += delta;
        } else {
            const keptBefore = line.start < start;
            const keptAfter = line.end > end;
            if (!keptBefore && !keptAfter && inserted === 0) {
                line.active = false;
                continue;
            }
            line.start = keptBefore ? line.start : start;
            line.end = keptAfter ? line.end + delta : start + inserted;
            if (line.end <= line.start) line.active = false;
        }
    }
}

function tracedAlignment(tracked: readonly TrackedLine[], text: string): Map<number, IdLineSpan[]> {
    const target = positions(text);
    const lineAt = (offset: number): number => {
        let low = 0;
        let high = target.length;
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (target[middle]!.start <= offset) low = middle + 1;
            else high = middle;
        }
        if (offset === text.length && (target.length === 0 || text.endsWith("\n"))) return target.length;
        return Math.max(0, low - 1);
    };
    const result = new Map<number, IdLineSpan[]>();
    for (const line of tracked) {
        if (!line.active) continue;
        const start = lineAt(line.start);
        const end = line.end > line.start ? lineAt(line.end - 1) + 1 : start + 1;
        result.set(line.line, [{ start, end }]);
    }
    return result;
}

function liftedOffset(offset: number, ids: readonly LiftedId[]): number {
    let removed = 0;
    for (const id of ids) {
        if (offset <= id.start) break;
        removed += Math.min(offset, id.end) - id.start;
    }
    return offset - removed;
}

export function applyAnchoredPatch(
    base: string,
    head: string,
    operations: readonly PatchOperation[],
    headRev: number,
    linkedIds: readonly string[] = [],
): PatchResult {
    const known = [...new Set([...liftIds(base).ids, ...liftIds(head).ids].map((id) => id.id))];
    let currentBase = liftIds(base, known).text;
    const originalHead = liftIds(head, known);
    const tracked = trackedLines(originalHead.text, originalHead.ids);
    let currentHead = head;
    let escaped = 0;
    for (const operation of operations) {
        const matches = matchPositions(currentHead, operation.anchor);
        if (matches.count === 0) return { ok: false, error: "anchor_not_found", head_rev: headRev };
        if (matches.count > 1) return { ok: false, error: "anchor_ambiguous", matches: matches.count };
        const start = matches.first;
        const liftedHead = liftIds(currentHead, known);
        const anchorStart = liftedOffset(start, liftedHead.ids);
        const anchorEnd = liftedOffset(start + operation.anchor.length, liftedHead.ids);
        const checkStart = anchorStart === anchorEnd && anchorStart > 0 ? anchorStart - 1 : anchorStart;
        const checkEnd = anchorStart === anchorEnd ? Math.min(liftedHead.text.length, anchorEnd + 1) : anchorEnd;
        const checked = staleParagraphs(currentBase, liftedHead.text, checkStart, checkEnd);
        if (checked.paragraphs.length) {
            return { ok: false, error: "paragraph_changed", head_rev: headRev, paragraphs: checked.paragraphs };
        }
        let baseStart = checked.baseStart;
        if (baseStart === undefined) {
            if (currentBase !== liftedHead.text) {
                return { ok: false, error: "paragraph_changed", head_rev: headRev, paragraphs: [] };
            }
            baseStart = checkStart;
        }
        baseStart += anchorStart - checkStart;
        const editStart = operation.op === "insert_after" ? anchorEnd : anchorStart;
        const removed = operation.op === "replace" ? anchorEnd - anchorStart : 0;
        const insertedAt = operation.op === "insert_after" ? start + operation.anchor.length : start;
        const candidate = applyAt(currentHead, operation, start);
        const safe = escapeStrayCarets(candidate, known, { start: insertedAt, end: insertedAt + operation.text.length });
        escaped += safe.escaped;
        const nextLifted = liftIds(safe.text, known).text;
        const prefix = liftedHead.text.slice(0, editStart);
        const suffix = liftedHead.text.slice(editStart + removed);
        if (!nextLifted.startsWith(prefix) || !nextLifted.endsWith(suffix)
            || nextLifted.length < prefix.length + suffix.length) {
            return { ok: false, error: "paragraph_changed", head_rev: headRev, paragraphs: [] };
        }
        const replacement = nextLifted.slice(prefix.length, nextLifted.length - suffix.length);
        trackEdit(tracked, editStart, editStart + removed, replacement.length);
        const baseEditStart = baseStart + editStart - anchorStart;
        currentBase = currentBase.slice(0, baseEditStart) + replacement + currentBase.slice(baseEditStart + removed);
        currentHead = safe.text;
    }
    const normalized = normalizePastedIds(head, currentHead);
    const lifted = liftIds(normalized.text, known);
    const incoming = new Map<number, IdLineSpan[]>();
    for (const id of lifted.ids) incoming.set(id.line, [{ start: id.line, end: id.line + 1 }]);
    const restored = restoreIds(base, head, normalized.text, lifted.text, {
        base: new Map(),
        head: tracedAlignment(tracked, lifted.text),
        incoming,
    });
    const failures = checkMergeReparse(restored.text, head, normalized.text);
    if (failures.length) return { ok: false, error: "invalid_merge", failures };
    const present = new Set(lifted.ids.map((id) => id.id));
    const kept = [...new Set(liftIds(restored.text, known).ids.map((id) => id.id).filter((id) => !present.has(id)))];
    const linked = new Set(linkedIds);
    return {
        ok: true,
        text: restored.text,
        kept_ids: kept,
        escaped,
        broken_links: restored.deletedIds.filter((id) => linked.has(id)),
        aliases: restored.aliases,
        deleted_ids: restored.deletedIds,
        stripped_ids: normalized.strippedIds,
    };
}
