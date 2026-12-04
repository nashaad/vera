export type Alignment = "left" | "center" | "right" | null;

export interface TableCell {
    from: number;
    to: number;
    content: string;
    missing: boolean;
    segmentFrom: number;
    segmentTo: number;
}

export interface TableRow {
    from: number;
    to: number;
    lineEnd: number;
    cells: TableCell[];
    leadingPipe: boolean;
    trailingPipe: boolean;
}

export interface Table {
    from: number;
    to: number;
    rows: TableRow[];
    delimiter: TableRow;
    alignments: Alignment[];
    lineEnding: string;
}

function splitRow(line: string, from: number, lineEnd: number): TableRow {
    const pipes: number[] = [];
    let slashes = 0;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === "|" && slashes % 2 === 0) pipes.push(i);
        slashes = ch === "\\" ? slashes + 1 : 0;
    }
    const leadingPipe = pipes[0] !== undefined && /^\s*$/.test(line.slice(0, pipes[0]));
    const last = pipes[pipes.length - 1];
    const trailingPipe = last !== undefined && /^\s*$/.test(line.slice(last + 1)) && (!leadingPipe || pipes.length > 1);
    const boundaries = pipes.filter((_, i) => !(leadingPipe && i === 0) && !(trailingPipe && i === pipes.length - 1));
    const start = leadingPipe ? pipes[0]! + 1 : 0;
    const end = trailingPipe ? last! : line.length;
    const points = [start, ...boundaries.map(i => i + 1)];
    const ends = [...boundaries, end];
    const cells = points.map((point, i): TableCell => {
        const segment = line.slice(point, ends[i]);
        const left = segment.match(/^[ \t]*/)?.[0].length ?? 0;
        const right = segment.match(/[ \t]*$/)?.[0].length ?? 0;
        const contentEnd = Math.max(left, segment.length - right);
        return { from: from + point + left, to: from + point + contentEnd, content: segment.slice(left, contentEnd), missing: false, segmentFrom: from + point, segmentTo: from + ends[i]! };
    });
    return { from, to: from + line.length, lineEnd, cells, leadingPipe, trailingPipe };
}

export function parseTable(text: string, offset = 0): Table | null {
    const lines: { text: string; from: number; to: number; end: number; ending: string }[] = [];
    let pos = 0;
    while (pos < text.length && lines.length <= 202) {
        const newline = text.indexOf("\n", pos);
        const end = newline < 0 ? text.length : newline + 1;
        const to = newline < 0 ? text.length : newline > pos && text[newline - 1] === "\r" ? newline - 1 : newline;
        lines.push({ text: text.slice(pos, to), from: offset + pos, to: offset + to, end: offset + end, ending: text.slice(to, end) });
        pos = end;
    }
    if (lines.length < 2 || /^(?: {0,3}>|\s*(?:[-+*]|\d+[.)])\s)/.test(lines[0]!.text)) return null;
    const header = splitRow(lines[0]!.text, lines[0]!.from, lines[0]!.end);
    const delimiter = splitRow(lines[1]!.text, lines[1]!.from, lines[1]!.end);
    if (header.cells.length > 30 || delimiter.cells.length !== header.cells.length || !delimiter.cells.every(cell => /^:?-+:?$/.test(cell.content))) return null;
    const alignments = delimiter.cells.map((cell): Alignment => cell.content.startsWith(":") ? cell.content.endsWith(":") ? "center" : "left" : cell.content.endsWith(":") ? "right" : null);
    const rows = [header];
    for (let i = 2; i < lines.length; i++) {
        const line = lines[i]!;
        if (!line.text.trim() || /^\s*(?:\^\S+|>|(?:[-+*]|\d+[.)])\s)/.test(line.text)) break;
        const row = splitRow(line.text, line.from, line.end);
        if (row.cells.length > header.cells.length || rows.length >= 200) return null;
        while (row.cells.length < header.cells.length) row.cells.push({ from: row.to, to: row.to, segmentFrom: row.to, segmentTo: row.to, content: "", missing: true });
        rows.push(row);
    }
    return { from: header.from, to: rows.length > 1 ? rows[rows.length - 1]!.to : delimiter.to, rows, delimiter, alignments, lineEnding: lines[0]!.ending || "\n" };
}
