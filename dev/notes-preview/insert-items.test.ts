import {expect, test} from "bun:test";
import {notesInsertItems} from "./insert-items";

test("the items keep the Text, List, Advanced order with their groups together", () => {
    expect(notesInsertItems.map(item => item.label)).toEqual([
        "Heading 1", "Heading 2", "Heading 3", "Quote", "Divider",
        "Bullet list", "Numbered list", "Checklist",
        "Image", "Link", "Code block", "Table", "Columns",
    ]);
    const groups = notesInsertItems.map(item => item.group);
    expect(groups.filter((group, index) => group !== groups[index - 1])).toEqual(["Text", "List", "Advanced"]);
});

test("Table opens the grid and a code block puts the caret between the fences", () => {
    expect(notesInsertItems.find(item => item.label === "Table")).toMatchObject({table: true});
    expect(notesInsertItems.find(item => item.label === "Code block")).toMatchObject({caret: 4});
});
