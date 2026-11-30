import { GFM, parser } from "@lezer/markdown";

const markdown = parser.configure(GFM);

export interface WikiTableCell {
    readonly from: number;
    readonly to: number;
}

export function* wikiTableCells(text: string, targets: Iterable<WikiTableCell>, mode: "regions" | "span" = "regions"): Generator<WikiTableCell> {
    const iterator = targets[Symbol.iterator]();
    let target = iterator.next().value as WikiTableCell | undefined;
    if (!target) return;
    let regionStart = 0;
    let lastTargetEnd = -1;
    let possibleTable = false;
    let unsafeBoundary = false;
    let previousBlank = false;
    let lineStart = 0;
    while (lineStart < text.length) {
        const newline = text.indexOf("\n", lineStart);
        const lineEnd = newline < 0 ? text.length : newline;
        const line = text.slice(lineStart, lineEnd);
        if (previousBlank && !unsafeBoundary && /^[A-Za-z|[!]/.test(line)) {
            if (lastTargetEnd < 0 || mode === "regions" || !target) {
                if (lastTargetEnd >= 0 && possibleTable) yield* parseCells(text, regionStart, lineStart, lastTargetEnd);
                if (!target) return;
                regionStart = lineStart;
                lastTargetEnd = -1;
                possibleTable = false;
            }
        }
        // Fences and HTML blocks can span blank lines, so later boundaries may not reset the parser.
        unsafeBoundary ||= line.includes("<") || /`{3,}|~{3,}/.test(line);
        possibleTable ||= line.includes("|") && line.includes("-");
        while (target && target.from <= lineEnd) {
            lastTargetEnd = target.to;
            target = iterator.next().value as WikiTableCell | undefined;
        }
        previousBlank = /^[ \t\r]*$/.test(line);
        if (newline < 0) break;
        lineStart = newline + 1;
    }
    if (lastTargetEnd >= 0 && possibleTable) yield* parseCells(text, regionStart, text.length, lastTargetEnd);
}

function* parseCells(text: string, from: number, to: number, lastTargetEnd: number): Generator<WikiTableCell> {
    const source = text.slice(from, to);
    const normalized = source.replace(/\r\n/g, "\n");
    let stop = lastTargetEnd - from;
    if (source.length !== normalized.length) {
        for (let position = source.indexOf("\r\n"); position >= 0 && position < lastTargetEnd - from; position = source.indexOf("\r\n", position + 2)) stop--;
    }
    const pending = markdown.startParse(normalized);
    pending.stopAt(stop);
    let tree = pending.advance();
    while (!tree) tree = pending.advance();
    const cursor = tree.cursor();
    let originalOffset = 0;
    let normalizedOffset = 0;
    const originalPosition = (position: number) => {
        if (normalized.length === source.length) return from + position;
        while (normalizedOffset < position) {
            if (source[originalOffset] === "\r" && source[originalOffset + 1] === "\n") originalOffset++;
            originalOffset++;
            normalizedOffset++;
        }
        return from + originalOffset;
    };
    do {
        if (cursor.name === "TableCell") {
            yield { from: originalPosition(cursor.from), to: originalPosition(cursor.to) };
            if (!cursor.next(false)) return;
        } else if (!cursor.next()) return;
    } while (true);
}
