import { GFM, parser } from "@lezer/markdown";

const markdown = parser.configure(GFM);

export interface WikiTableCell {
    readonly from: number;
    readonly to: number;
}

export function* wikiTableCells(text: string): Generator<WikiTableCell> {
    const normalized = text.replace(/\r\n/g, "\n");
    const cursor = markdown.parse(normalized).cursor();
    let originalOffset = 0;
    let normalizedOffset = 0;
    const originalPosition = (position: number) => {
        if (normalized.length === text.length) return position;
        while (normalizedOffset < position) {
            if (text[originalOffset] === "\r" && text[originalOffset + 1] === "\n") originalOffset++;
            originalOffset++;
            normalizedOffset++;
        }
        return originalOffset;
    };
    do {
        if (cursor.name === "TableCell") {
            yield { from: originalPosition(cursor.from), to: originalPosition(cursor.to) };
            if (!cursor.next(false)) return;
        } else if (!cursor.next()) return;
    } while (true);
}
