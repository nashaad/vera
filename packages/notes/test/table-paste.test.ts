import { expect, test } from "bun:test";
import { parseTable } from "../src/table-parse";
import { tablePaste } from "../src/table-paste";

function apply(text: string, changes: readonly { from: number; to: number; insert: string }[]): string {
    let result = text;
    for (const change of [...changes].sort((a, b) => b.from - a.from)) {
        result = result.slice(0, change.from) + change.insert + result.slice(change.to);
    }
    return result;
}

test("@core a tabular paste fills cells and adds rows without adding columns", () => {
    const source = "| a | b | c |\n| --- | --- | --- |\n| old |";
    const table = parseTable(source)!;
    const result = apply(source, tablePaste(table, 1, 1, "one\ttwo\textra\nthree\tfour"));
    expect(result).toContain("| old | one | two |");
    expect(result).toContain("|  | three | four |");
    expect(result).not.toContain("extra");
    expect(parseTable(result)?.rows).toHaveLength(3);
});
