import { editCell, type TextChange } from "./table-edits";
import type { Table } from "./table-parse";

function escape(value: string): string {
    return value.replace(/\r\n|\r|\n/g, " ").replace(/(^|[^\\])(\\\\)*\|/g, "$1$2\\|");
}

export function tablePaste(table: Table, startRow: number, startColumn: number, text: string): TextChange[] {
    const lines = text.split(/\r\n|\r|\n/);
    if (lines.length > 1 && lines.at(-1) === "") lines.pop();
    const changes: TextChange[] = [];
    let appended = "";
    for (let i = 0; i < lines.length; i++) {
        const values = lines[i]!.split("\t").slice(0, table.alignments.length - startColumn);
        const rowIndex = startRow + i;
        const row = table.rows[rowIndex];
        if (!row) {
            const cells = Array.from({ length: table.alignments.length }, (_, column) => {
                const value = values[column - startColumn];
                return value === undefined ? "" : escape(value);
            });
            appended += `${table.lineEnding}| ${cells.join(" | ")} |`;
            continue;
        }
        let missing = "";
        let firstMissing = row.cells.findIndex(cell => cell.missing);
        if (firstMissing < 0) firstMissing = row.cells.length;
        const last = Math.min(table.alignments.length - 1, startColumn + values.length - 1);
        for (let column = startColumn; column <= last; column++) {
            const value = values[column - startColumn]!;
            if (!row.cells[column]!.missing) changes.push(...editCell(table, rowIndex, column, value));
        }
        if (last >= firstMissing) {
            for (let column = firstMissing; column <= last; column++) {
                const value = column < startColumn ? "" : escape(values[column - startColumn] ?? "");
                missing += row.trailingPipe ? ` ${value} |` : ` | ${value}`;
            }
            changes.push({ from: row.to, to: row.to, insert: missing });
        }
    }
    if (appended) {
        const suffix = changes.find(change => change.from === table.to && change.to === table.to);
        if (suffix) suffix.insert += appended;
        else changes.push({ from: table.to, to: table.to, insert: appended });
    }
    return changes;
}
