import { expect, test } from "bun:test";
import { parseWikiLinks } from "../../../extensions/notes/store/link-parse.ts";

test("indexes wiki links and their source paragraphs", () => {
    expect(parseWikiLinks([
        "[[Anchor]] and ![[Anchor#^abc123]] ^source",
        "`[[ignored]]` and \\[[ignored]]",
        "```",
        "[[ignored]]",
        "```",
        "[ordinary](https://example.test)",
    ].join("\n"))).toEqual([
        { title: "Anchor", blockId: null, fromId: "source", line: 0, embed: false },
        { title: "Anchor", blockId: "abc123", fromId: "source", line: 0, embed: true },
    ]);
});

test("indexes links inside list items and standalone identified blocks", () => {
    const links = parseWikiLinks([
        "- List item ^listid",
        "  continuation [[Anchor#^abc123]]",
        "",
        "> Quote [[Anchor]]",
        "",
        "^quoteid",
    ].join("\n"));
    expect(links).toEqual([
        { title: "Anchor", blockId: "abc123", fromId: "listid", line: 1, embed: false },
        { title: "Anchor", blockId: null, fromId: "quoteid", line: 3, embed: false },
    ]);
});
