import { diffHunks, lines } from "./diff.ts";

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

export type PatchResult = PatchSuccess | AnchorNotFound | AnchorAmbiguous | ParagraphChanged;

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

export function applyAnchoredPatch(
    base: string,
    head: string,
    operations: readonly PatchOperation[],
    headRev: number,
): PatchResult {
    let currentBase = base;
    let currentHead = head;
    for (const operation of operations) {
        const matches = matchPositions(currentHead, operation.anchor);
        if (matches.count === 0) return { ok: false, error: "anchor_not_found", head_rev: headRev };
        if (matches.count > 1) return { ok: false, error: "anchor_ambiguous", matches: matches.count };
        const start = matches.first;
        const checked = staleParagraphs(currentBase, currentHead, start, start + operation.anchor.length);
        if (checked.paragraphs.length) {
            return { ok: false, error: "paragraph_changed", head_rev: headRev, paragraphs: checked.paragraphs };
        }
        if (checked.baseStart === undefined) {
            if (currentBase !== currentHead) {
                return { ok: false, error: "paragraph_changed", head_rev: headRev, paragraphs: [] };
            }
            currentBase = applyAt(currentBase, operation, start);
        } else {
            currentBase = applyAt(currentBase, operation, checked.baseStart);
        }
        currentHead = applyAt(currentHead, operation, start);
    }
    return { ok: true, text: currentHead };
}
