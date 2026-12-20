import { expect, test } from "bun:test";
import { arcInsertItems, markdownTable } from "./insert-items";

test("a table has a header, a separator and the asked number of body rows", () => {
    expect(markdownTable(2, 1).text).toBe(
        "| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |",
    );
    const three = markdownTable(3, 2).text.split("\n");
    expect(three).toHaveLength(4);
    expect(three[0]).toBe("| Column 1 | Column 2 | Column 3 |");
    expect(three[1]).toBe("| -------- | -------- | -------- |");
    expect(markdownTable(1, 5).text.split("\n")).toHaveLength(7);
});

test("the caret starts the first header cell", () => {
    const table = markdownTable(4, 3);
    expect(table.text.slice(table.caret)).toStartWith("Column 1");
});

test("the Arc item set lists the nine items in order", () => {
    expect(arcInsertItems.map((item) => item.label)).toEqual([
        "Heading 1", "Heading 2", "Heading 3", "Bullet list", "Numbered list",
        "Checklist", "Table", "Link", "Code block",
    ]);
});
