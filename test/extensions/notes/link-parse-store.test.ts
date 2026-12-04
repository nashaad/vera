import { expect, test } from "bun:test";
import { parseWikiLinks } from "../../../extensions/notes/store/link-parse.ts";
import { escapeWikiTitle, parseWikiTarget, wikiImageTarget } from "../../../extensions/notes/link-target.ts";
import { imageReferences } from "../../../extensions/notes/image-references.ts";

test("indexes wiki links and their source paragraphs", () => {
    expect(parseWikiLinks([
        "[[Anchor]] and ![[Anchor#^abc123]] ^source",
        "`[[ignored]]` and \\[[ignored]]",
        "```",
        "[[ignored]]",
        "```",
        "[ordinary](https://example.test) and [[1]](http://x) and [[1]](1)",
    ].join("\n"))).toEqual([
        { title: "Anchor", blockId: null, fromId: "source", line: 0, embed: false },
        { title: "Anchor", blockId: "abc123", fromId: "source", line: 0, embed: true },
    ]);
});

test("escaped titles round trip through target parsing and indexing", () => {
    for (const title of ["C#", "A]B", "A|B", "A\\B", "C#] | \\ chart"]) {
        const escaped = escapeWikiTitle(title);
        expect(parseWikiTarget(`${escaped}#^abc123`)).toMatchObject({ title, blockId: "abc123", heading: null, label: null });
        expect(parseWikiLinks(`[[${escaped}]] ![[${escaped}#^abc123]]`)).toEqual([
            { title, blockId: null, fromId: null, line: 0, embed: false },
            { title, blockId: "abc123", fromId: null, line: 0, embed: true },
        ]);
    }
    expect(parseWikiTarget("C#")).toMatchObject({ title: "C", blockId: null, heading: "" });
});

test("parses labels, headings, escapes and empty components", () => {
    const cases = [
        ["Crow|chart", "Crow", null, null, "chart"],
        ["Crow|", "Crow", null, null, ""],
        ["Crow|chart|more", "Crow", null, null, "chart|more"],
        ["Crow#Deck", "Crow", null, "Deck", null],
        ["Crow#Deck|chart", "Crow", null, "Deck", "chart"],
        ["Crow#", "Crow", null, "", null],
        ["Crow#Deck#Rigging", "Crow", null, "Rigging", null],
        ["Crow#Deck#^block|chart", "Crow", "block", null, "chart"],
        ["Crow\\#Deck\\|Chart#Rigging|label", "Crow#Deck|Chart", null, "Rigging", "label"],
        ["Crow\\|Chart|label\\|tail", "Crow|Chart", null, null, "label|tail"],
    ] as const;
    for (const [raw, title, blockId, heading, label] of cases) {
        expect(parseWikiTarget(raw)).toMatchObject({ title, blockId, heading, label });
    }
    for (const raw of ["", "#", "|", "#Deck", "|label", "Crow\n#Deck", "Crow\r#Deck", "Crow\\q", "Crow\\"]) {
        expect(parseWikiTarget(raw)).toBeNull();
    }
});

test("indexes new link forms and reports block ID offsets across CRLF", () => {
    const text = "[[Crow|chart]] [[Crow#Deck]] [[Crow#Deck|chart]]\r\n[[Crow#^old|chart]] [[Crow\\#Deck\\|Chart|label]]\r\n";
    const offsets: (number | null)[] = [];
    expect(parseWikiLinks(text, (_, offset) => offsets.push(offset))).toEqual([
        { title: "Crow", blockId: null, fromId: null, line: 0, embed: false },
        { title: "Crow", blockId: null, fromId: null, line: 0, embed: false },
        { title: "Crow", blockId: null, fromId: null, line: 0, embed: false },
        { title: "Crow", blockId: "old", fromId: null, line: 1, embed: false },
        { title: "Crow#Deck|Chart", blockId: null, fromId: null, line: 1, embed: false },
    ]);
    expect(offsets).toEqual([null, null, null, text.indexOf("old|"), null]);
});

test("wiki images and paragraph embeds remain distinct", () => {
    const text = "![[map.png]] ![[map.png|Chart]] ![[Map.png#^anchor]] [[map.png]]";
    expect(wikiImageTarget("map.png")).toEqual({ path: "map.png", alt: "map.png" });
    expect(wikiImageTarget("Map.png#^anchor")).toBeNull();
    expect(parseWikiLinks(text)).toEqual([
        { title: "Map.png", blockId: "anchor", fromId: null, line: 0, embed: true },
        { title: "map.png", blockId: null, fromId: null, line: 0, embed: false },
    ]);
    expect(imageReferences(text)).toEqual(["map.png"]);
});

test("@core sized images keep image references and wiki-link indexing unchanged", () => {
    const plain = "![map](./crow.svg) ![map](./crow.svg) ![[./crow.svg]] [[Harbor]]";
    const sized = "![map|300](./crow.svg) ![map|300x200](./crow.svg) ![[./crow.svg|400]] [[Harbor]]";
    expect(imageReferences(sized)).toEqual(imageReferences(plain));
    expect(parseWikiLinks(sized)).toEqual(parseWikiLinks(plain));
});

test("table encoding preserves sized image references", () => {
    for (const newline of ["\n", "\r\n"]) {
        const text = ["| Image |", "| --- |", "| ![[./crow.svg\\|400]] |"].join(newline);
        expect(imageReferences(text)).toEqual(["./crow.svg"]);
        expect(parseWikiLinks(text)).toEqual([]);
    }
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
