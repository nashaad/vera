import {expect, test} from "bun:test";
import {EditorState} from "@codemirror/state";
import {parser, Table} from "@lezer/markdown";
import {tablePreviewEnd} from "./table-range";

const table = "| Lookout | Bearing |\n| --- | --- |\n| Crow 01 | 045 |";
for (const tail of ["", "\nn", "\nnorth\nnext", "\n\nnorth"]) {
    test("preview ends at the last table row for " + JSON.stringify(tail), () => {
        const doc = table + tail;
        const node = parser.configure(Table).parse(doc).topNode.firstChild!;
        expect(tablePreviewEnd(EditorState.create({doc}), node)).toBe(table.length);
    });
}
