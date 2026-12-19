import { GFM, parser } from "@lezer/markdown";

// Text where an image put at the wrong offset would be read as code, HTML or part of an address.
export const IMAGE_SAMPLES: Record<string, string> = {
    "inline code": "Mirror of the topic `PROJECTS/Vera Agent/Team.md`, which holds the evidence.",
    "a closed fence": "Before\n```ts\nconst a = 1;\n```\nAfter",
    "an unclosed fence": "Before\n\n```ts\nconst a = 1;",
    "indented code": "Before\n\n    const a = 1;\n\nAfter",
    "an HTML block": "Before\n\n<details>\n<summary>More</summary>\n</details>\n\nAfter",
    "links and images": "A [link](https://example.com/a) and ![alt](other.png) and https://example.com/b and <https://example.com/c> end",
    "a link definition": "See [docs][d].\n\n[d]: https://example.com/d\n",
    "a list with code": "- one `two` three\n- four\n  ```\n  five\n  ```\n- six",
    "a quote with code": "> quote `code`\n>\n> ```\n> x\n> ```\n\nAfter",
    "a table": "| a | b |\n| --- | --- |\n| `one` | two |\n",
    "emphasis and escapes": "Some **bold `x`** text \\* and &amp; done",
};

export const TABLE_SAMPLE = "Before\n\n| a | b |\n| --- | --- |\n| one | two |\n\nAfter";

// The number of cells in each row of every table, header first.
export function tableShape(text: string): number[] {
    const cells: number[] = [];
    parser.configure(GFM).parse(text).iterate({
        enter(node) {
            if (node.name === "TableHeader" || node.name === "TableRow") cells.push(node.node.getChildren("TableCell").length);
        },
    });
    return cells;
}
