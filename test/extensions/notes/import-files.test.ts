import { expect, test } from "bun:test";
import { imageReferences } from "../../../extensions/notes/image-references.ts";

test("finds Markdown and wiki image references, not examples in code", () => {
    const text = [
        "![One](./map.png)",
        "![Two](<images/north coast.jpg> \"Coast\")",
        "![Three][coast] ![four][] ![five]",
        "![[images/crow.png|Crow]]",
        "`![example](not-inline.png)`",
        "```md",
        "![example](not-fenced.png)",
        "```",
        "[coast]: ./images/south.png",
        "[four]: ./images/four.png",
        "[five]: ./images/five.png",
    ].join("\n");
    expect(imageReferences(text)).toEqual([
        "./map.png", "images/north coast.jpg", "./images/south.png",
        "./images/four.png", "./images/five.png", "images/crow.png",
    ]);
});
