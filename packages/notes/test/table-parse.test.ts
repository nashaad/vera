import { describe, expect, test } from "bun:test";
import { parseTable } from "../src/table-parse";
import { alignColumn, deleteColumn, deleteRow, editCell, insertColumn, insertRow } from "../src/table-edits";

function apply(text: string, changes: { from: number; to: number; insert: string }[], offset = 0): string {
    for (const change of [...changes].sort((a, b) => b.from - a.from)) {
        text = text.slice(0, change.from - offset) + change.insert + text.slice(change.to - offset);
    }
    return text;
}

function table(text: string, offset = 0) {
    const result = parseTable(text, offset);
    if (!result) throw new Error("expected table");
    return result;
}

describe("table parser and edits @core", () => {
    test("maps CRLF ranges, escaped pipes, padding, missing cells and block IDs", () => {
        const text = "| head | b | c |\r\n| :--- | :-: | ---: |\r\n| a \\| z | x |\r\n^id";
        const parsed = table(text, 21);
        expect(parsed.alignments).toEqual(["left", "center", "right"]);
        expect(parsed.rows.map(row => row.cells.map(cell => cell.content))).toEqual([["head", "b", "c"], ["a \\| z", "x", ""]]);
        expect(parsed.rows[1]!.cells[2]!.missing).toBe(true);
        expect(text.slice(parsed.rows[1]!.cells[0]!.from - 21, parsed.rows[1]!.cells[0]!.to - 21)).toBe("a \\| z");
        expect(parsed.to - 21).toBe(text.indexOf("\r\n^id"));
        expect(apply(text, editCell(parsed, 1, 2, "new"), 21)).toContain("| a \\| z | x | new |");
    });

    test("rejects invalid, excess and nested tables", () => {
        for (const text of ["a | b\n--- | ---\nx | y | z", "> a | b\n> --- | ---", "a | b\n--- | nope", "a | b\n---", "- a | b\n  --- | ---"]) expect(parseTable(text)).toBeNull();
        expect(parseTable(`${Array(31).fill("h").join("|")}\n${Array(31).fill("---").join("|")}`)).toBeNull();
        expect(parseTable(`a\n---\n${Array(200).fill("b").join("\n")}`)).toBeNull();
    });

    test("cell edits only replace their content and preserve other cells", () => {
        for (const source of ["a |  b  | c\n---|:---:|---:\nx | y | z", "| a | b |\r\n|---|---|\r\n| x | y |\r\n^id", "a\\|b | c\n---|---\nx | y"]) {
            const original = table(source, 7);
            for (let r = 0; r < original.rows.length; r++) for (let c = 0; c < original.alignments.length; c++) {
                const cell = original.rows[r]!.cells[c]!;
                const changes = editCell(original, r, c, "new | line\nnext");
                expect(changes).toEqual([{ from: cell.from, to: cell.to, insert: "new \\| line next" }]);
                const updated = table(apply(source, changes, 7), 7);
                for (let rr = 0; rr < original.rows.length; rr++) for (let cc = 0; cc < original.alignments.length; cc++) {
                    expect(updated.rows[rr]!.cells[cc]!.content).toBe(rr === r && cc === c ? "new \\| line next" : original.rows[rr]!.cells[cc]!.content);
                }
            }
        }
    });

    test("generated cell edits preserve every other cell", () => {
        for (let width = 1; width <= 8; width++) for (let height = 1; height <= 8; height++) {
            const line = (prefix: string) => `| ${Array.from({ length: width }, (_, i) => `${prefix}${i}`).join(" | ")} |`;
            const source = [line("h"), `| ${Array(width).fill("---").join(" | ")} |`, ...Array.from({ length: height }, (_, i) => line(`r${i}c`))].join("\n");
            const before = table(source);
            for (let r = 0; r < before.rows.length; r++) for (let c = 0; c < width; c++) {
                const change = editCell(before, r, c, "changed");
                const cell = before.rows[r]!.cells[c]!;
                expect(change).toEqual([{ from: cell.from, to: cell.to, insert: "changed" }]);
                const after = table(apply(source, change));
                expect(after.rows.map(row => row.cells.map(item => item.content))).toEqual(before.rows.map((row, rr) => row.cells.map((item, cc) => rr === r && cc === c ? "changed" : item.content)));
            }
        }
    });

    test("row operations preserve following text and newline style", () => {
        const source = "| a | b |\r\n|---|---|\r\n| x | y |\r\n^id";
        const parsed = table(source);
        const inserted = apply(source, insertRow(parsed, 0));
        expect(inserted).toBe("| a | b |\r\n|---|---|\r\n|  |  |\r\n| x | y |\r\n^id");
        expect(apply(source, deleteRow(parsed, 1))).toBe("| a | b |\r\n|---|---|\r\n^id");
        expect(deleteRow(parsed, 0)).toEqual([]);
    });

    test("accepts a body row without pipes and fills its missing cells", () => {
        const source = "| a | b | c |\n|---|---|---|\njust one cell";
        const parsed = table(source);
        expect(parsed.rows[1]!.cells.map(cell => cell.content)).toEqual(["just one cell", "", ""]);
        const updated = table(apply(source, editCell(parsed, 1, 2, "value")));
        expect(updated.rows[1]!.cells.map(cell => cell.content)).toEqual(["just one cell", "", "value"]);
    });

    test("column operations preserve uneven rows", () => {
        const source = "a | b | c\n---|---|---\nx | y";
        const parsed = table(source);
        const added = table(apply(source, insertColumn(parsed, 2)));
        expect(added.rows[1]!.cells.map(cell => cell.content)).toEqual(["x", "y", "", ""]);
        const removed = table(apply(source, deleteColumn(parsed, 1)));
        expect(removed.rows[1]!.cells.map(cell => cell.content)).toEqual(["x", ""]);
        const sole = table("a | b\n---|---\n| x |");
        expect(table(apply("a | b\n---|---\n| x |", deleteColumn(sole, 0))).rows[1]!.cells[0]!.content).toBe("");
    });

    test("adding at the grid limits keeps the new row or column in the source", () => {
        const tall = `| a |\n| --- |\n${Array(199).fill("| x |").join("\n")}`;
        const tallTable = table(tall);
        expect(apply(tall, insertRow(tallTable, 199))).toBe(`${tall}\n|  |`);
        expect(parseTable(apply(tall, insertRow(tallTable, 199)))).toBeNull();
        const wide = `| ${Array(30).fill("a").join(" | ")} |\n| ${Array(30).fill("---").join(" | ")} |`;
        const wideTable = table(wide);
        const wider = apply(wide, insertColumn(wideTable, 29));
        expect(wider).not.toBe(wide);
        expect(parseTable(wider)).toBeNull();
    });

    test("column operations and alignment affect only target syntax", () => {
        const source = "| a | b |\n|---|:---:|\n| x | y |\n^id";
        const parsed = table(source);
        const added = table(apply(source, insertColumn(parsed, 0)));
        expect(added.rows.map(row => row.cells.map(cell => cell.content))).toEqual([["a", "", "b"], ["x", "", "y"]]);
        expect(added.alignments).toEqual([null, null, "center"]);
        const removed = table(apply(source, deleteColumn(parsed, 0)));
        expect(removed.rows.map(row => row.cells.map(cell => cell.content))).toEqual([["b"], ["y"]]);
        expect(apply(source, alignColumn(parsed, 1, "right"))).toBe("| a | b |\n|---|---:|\n| x | y |\n^id");
        expect(deleteColumn(table("a\n---"), 0)).toEqual([]);
    });
});
