import type { Alignment, Table, TableCell, TableRow } from "./table-parse";
import { encodeTablePipes } from "./table-escaping";

export interface TextChange {
    from: number;
    to: number;
    insert: string;
}

function valid(index: number, length: number): boolean {
    return Number.isInteger(index) && index >= 0 && index < length;
}

export function editCell(table: Table, row: number, column: number, text: string): TextChange[] {
    if (!valid(row, table.rows.length) || !valid(column, table.alignments.length)) return [];
    const source = table.rows[row]!;
    const cell = source.cells[column]!;
    const content = encodeTablePipes(text.replace(/\r\n|\r|\n/g, " "));
    if (!cell.missing) {
        const trailingSlashes = /\\+$/.exec(content)?.[0].length ?? 0;
        const pad = trailingSlashes % 2 === 1 && cell.to === cell.segmentTo && cell.segmentTo < source.to ? " " : "";
        return [{ from: cell.from, to: cell.to, insert: content + pad }];
    }
    const existing = source.cells.findIndex(item => item.missing);
    const fill = column - existing;
    const insert = source.trailingPipe ? `${"  |".repeat(fill)} ${content} |` : `${" |".repeat(fill + 1)} ${content}`;
    return [{ from: source.to, to: source.to, insert }];
}

export function insertRow(table: Table, row: number): TextChange[] {
    if (!valid(row, table.rows.length)) return [];
    const anchor = row === 0 ? table.delimiter : table.rows[row]!;
    const contents = `|${"  |".repeat(table.alignments.length)}`;
    return [{ from: anchor.to, to: anchor.to, insert: table.lineEnding + contents }];
}

export function deleteRow(table: Table, row: number): TextChange[] {
    if (!valid(row, table.rows.length) || row === 0) return [];
    const target = table.rows[row]!;
    if (target.lineEnd > target.to) return [{ from: target.from, to: target.lineEnd, insert: "" }];
    const previous = row === 1 ? table.delimiter : table.rows[row - 1]!;
    return [{ from: previous.to, to: target.to, insert: "" }];
}

function insertInRow(row: TableRow, column: number, delimiter: boolean): TextChange | null {
    const cell = row.cells[column]!;
    const value = delimiter ? " --- " : "  ";
    if (cell.missing) return null;
    const closingPipe = !delimiter && !row.trailingPipe && column === row.cells.length - 1 ? "|" : "";
    return { from: cell.segmentTo, to: cell.segmentTo, insert: `|${value}${closingPipe}` };
}

export function insertColumn(table: Table, column: number): TextChange[] {
    if (!valid(column, table.alignments.length)) return [];
    return [insertInRow(table.rows[0]!, column, false), insertInRow(table.delimiter, column, true), ...table.rows.slice(1).map(row => insertInRow(row, column, false))].filter((change): change is TextChange => change !== null);
}

function removeInRow(row: TableRow, column: number): TextChange | null {
    const cell: TableCell = row.cells[column]!;
    if (cell.missing) return null;
    if (column < row.cells.length - 1 && !row.cells[column + 1]!.missing) return { from: cell.segmentFrom, to: cell.segmentTo + 1, insert: "" };
    if (column > 0) {
        const keepPipe = !row.leadingPipe && !row.trailingPipe && row.cells.filter(item => !item.missing).length === 2;
        return { from: cell.segmentFrom - 1, to: cell.segmentTo, insert: keepPipe ? "|" : "" };
    }
    return { from: row.from, to: row.to, insert: "|" };
}

export function deleteColumn(table: Table, column: number): TextChange[] {
    if (!valid(column, table.alignments.length) || table.alignments.length <= 1) return [];
    return [table.rows[0]!, table.delimiter, ...table.rows.slice(1)].map(row => removeInRow(row, column)).filter((change): change is TextChange => change !== null);
}

export function alignColumn(table: Table, column: number, alignment: Alignment): TextChange[] {
    if (!valid(column, table.alignments.length) || ![null, "left", "center", "right"].includes(alignment)) return [];
    const cell = table.delimiter.cells[column]!;
    const insert = alignment === "left" ? ":---" : alignment === "center" ? ":---:" : alignment === "right" ? "---:" : "---";
    return [{ from: cell.from, to: cell.to, insert }];
}
