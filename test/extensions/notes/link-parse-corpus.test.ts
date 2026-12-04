import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { getDefaults, Lexer, marked, Tokenizer } from "marked";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blocks, restoreText } from "../../../extensions/notes/blocks.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { parseWikiLinks, type ParsedWikiLink } from "../../../extensions/notes/store/link-parse.ts";
import { indexSource } from "../../../extensions/notes/store/refs.ts";
import { WikiMarkdownLine } from "../../../extensions/notes/store/wiki-markdown.ts";

const corpus = [
    "[[Harbor]] ![[Harbor#^pier]] [[Harbor#^dock]] ^first",
    "[label [[Harbor]]](https://example.test) ![image [[Harbor]]](image.png)",
    "[[Harbor]](https://example.test) ![[Harbor]](image.png) [[Harbor]](Harbor)",
    String.raw`\[[Harbor]] \\[[Harbor]] [[C\#]] [[A\]B]] [[A\|B]] [[A\\B]]`,
    "![[map.png]] ![[map.png|Chart]] ![[map.png#^pier]] [[map.png]]",
    "`[[Hidden]]` and ``![[Hidden]]`` and **[[Harbor]]**",
    "```md",
    "[[Hidden]] ![[Hidden#^lost]]",
    "```",
    "- First [[Harbor]] ^item",
    "  continuation ![[Harbor#^pier]]",
    "- Second [[Missing#^other]]",
    "",
    "> [!note] Heading [[Harbor]]",
    "> body [[Harbor#^pier]]",
    "",
    "^callout",
    "",
    "[[Harbor]] [[Harbor]]",
    "[[Harbor]](Harbor]]more) [[Harbor#^pier]]",
].join("\n");

const corpusLinks: ParsedWikiLink[] = [
    { title: "Harbor", blockId: null, fromId: "first", line: 0, embed: false },
    { title: "Harbor", blockId: "pier", fromId: "first", line: 0, embed: true },
    { title: "Harbor", blockId: "dock", fromId: "first", line: 0, embed: false },
    { title: "Harbor", blockId: null, fromId: null, line: 1, embed: false },
    { title: "Harbor", blockId: null, fromId: null, line: 1, embed: false },
    { title: "Harbor", blockId: null, fromId: null, line: 3, embed: false },
    { title: "C#", blockId: null, fromId: null, line: 3, embed: false },
    { title: "A]B", blockId: null, fromId: null, line: 3, embed: false },
    { title: "A|B", blockId: null, fromId: null, line: 3, embed: false },
    { title: "A\\B", blockId: null, fromId: null, line: 3, embed: false },
    { title: "map.png", blockId: "pier", fromId: null, line: 4, embed: true },
    { title: "map.png", blockId: null, fromId: null, line: 4, embed: false },
    { title: "Harbor", blockId: null, fromId: null, line: 5, embed: false },
    { title: "Harbor", blockId: null, fromId: "item", line: 9, embed: false },
    { title: "Harbor", blockId: "pier", fromId: "item", line: 10, embed: true },
    { title: "Missing", blockId: "other", fromId: null, line: 11, embed: false },
    { title: "Harbor", blockId: null, fromId: "callout", line: 13, embed: false },
    { title: "Harbor", blockId: "pier", fromId: "callout", line: 14, embed: false },
    { title: "Harbor", blockId: null, fromId: null, line: 18, embed: false },
    { title: "Harbor", blockId: null, fromId: null, line: 18, embed: false },
    { title: "Harbor", blockId: "pier", fromId: null, line: 19, embed: false },
];

const corpusOffsets = [null, 22, 39, null, null, null, null, null, null, null, 304, null, null, null, 465, 492, null, 547, null, null, 622];

function longFixture(): string {
    const paragraph = `A raven watches [[Harbor]]. ${"A quiet tide carries the ship outward. ".repeat(12)}\n\n`;
    return paragraph.repeat(Math.ceil(700 * 1024 / paragraph.length)).slice(0, 700 * 1024);
}

function longLinks(): ParsedWikiLink[] {
    return Array.from({ length: 1440 }, (_, index) => ({
        title: "Harbor", blockId: null, fromId: null, line: index * 2, embed: false,
    }));
}

function assertIndex(database: Database, doc: string, links: ParsedWikiLink[], targets: Map<string, string>): void {
    const rows = database.query<{
        from_id: string | null; from_line: number; ordinal: number; to_id: string | null; target_title: string; to_doc: string | null;
    }, [string]>(`SELECT target.from_id, target.from_line, target.ordinal, target.to_id, target.target_title, refs.to_doc
        FROM ref_targets target LEFT JOIN refs ON refs.source_ref = target.id
        WHERE target.from_doc = ? ORDER BY target.ordinal`).all(doc);
    expect(rows).toEqual(links.map((link, ordinal) => ({
        from_id: link.fromId,
        from_line: link.line,
        ordinal,
        to_id: link.blockId,
        target_title: link.title.normalize("NFC").toLowerCase(),
        to_doc: targets.get(link.title) ?? null,
    })));
}

test("@core preserves wiki link parsing, source IDs and block ID offsets", () => {
    const offsets: (number | null)[] = [];
    const callbacks: ParsedWikiLink[] = [];
    expect(parseWikiLinks(corpus, (link, offset) => {
        callbacks.push(link);
        offsets.push(offset);
    })).toEqual(corpusLinks);
    expect(callbacks).toEqual(corpusLinks);
    expect(offsets).toEqual(corpusOffsets);
});

test("@core lexes each source line once regardless of link count", () => {
    const lexer = spyOn(Lexer, "lexInline");
    try {
        const text = `${"[[A]] ".repeat(100)}\n![[A]]~a[[A#^id]](~)`;
        expect(parseWikiLinks(text)).toHaveLength(101);
        expect(lexer).toHaveBeenCalledTimes(2);
    } finally {
        lexer.mockRestore();
    }
});

test("preserves Unicode targets and UTF-16 offsets across CRLF", () => {
    const offsets: (number | null)[] = [];
    expect(parseWikiLinks("😀 [[Cafe\u0301#^blue]]\r\n![[Café#^red]]\r\n", (_, offset) => offsets.push(offset))).toEqual([
        { title: "Cafe\u0301", blockId: "blue", fromId: null, line: 0, embed: false },
        { title: "Café", blockId: "red", fromId: null, line: 1, embed: true },
    ]);
    expect(offsets).toEqual([12, 29]);
});

test("ignores wiki syntax inside Markdown destinations", () => {
    expect(parseWikiLinks([
        "[link]([[Harbor]]) ![image]([[Harbor]])",
        "[link](https://example.test/[[Harbor]]) ![image](https://example.test/[[Harbor]])",
        "**[[Harbor]](Harbor)** [[Harbor]]",
    ].join("\n"))).toEqual([
        { title: "Harbor", blockId: null, fromId: null, line: 2, embed: false },
    ]);
});

test("preserves link classification across overlapping Markdown delimiters", () => {
    const cases: [string, ParsedWikiLink[]][] = [
        ["*|#[[A]](!*[[x]](x)[[A]]", [
            { title: "A", blockId: null, fromId: null, line: 0, embed: false },
        ]],
        ["~[[A]]([[A#^id]]http://x/<~[[x]](x)", [
            { title: "A", blockId: "id", fromId: null, line: 0, embed: false },
        ]],
        ["![[A]]~a[[A#^id]](~)", [
            { title: "A", blockId: null, fromId: null, line: 0, embed: true },
        ]],
        [" _http://x([[A]](_[[x]](x)", []],
    ];
    for (const [text, links] of cases) expect(parseWikiLinks(text)).toEqual(links);
});

test("preserves a matrix of Markdown and wiki delimiter combinations", () => {
    const prefixes = ["", "!", "[", "![", "[label ", "![label ", "\\", "\\\\", "`", "**", "*", "__", "~~", "<a href=\"", "x ", "[[", "[outer](/url?", "<", "foo_"];
    const links = ["[[A]]", "![[A]]", "[[A#^id]]", "[[A\\]B]]", "[[x]](x)", "![[x]](x)", "[[x]](x]]more)", "[[map.png]]"];
    const suffixes = ["", "!", "]", "]]", "](url)", "](x)", "(x)", "(A)", "(A]]more)", "`", "**", "*", "__", "~~", "\">", " [[B]]", "<", "\\", "foo_"];
    const hash = createHash("sha256");
    let count = 0;
    for (const prefix of prefixes) for (const link of links) for (const suffix of suffixes) {
        for (const tail of ["", " [[C]]", " [label](url)"]) {
            const offsets: (number | null)[] = [];
            const found = parseWikiLinks(prefix + link + suffix + tail, (_, offset) => offsets.push(offset));
            hash.update(JSON.stringify([found, offsets]));
            count++;
        }
    }
    expect(count).toBe(8664);
    expect(hash.digest("hex")).toBe("fe364acb852b590568c7e3a76640f0c439b63b51c05e0b0604b87e43da556dff");
});

test("@core classifies Markdown destinations like the live inline lexer", () => {
    const parts = ["a", " ", "\t", "\u00a0", "\0", "(", ")", "\\", "<", ">", "'", '"'];
    let count = 0;
    for (const [target, embed] of [["a", false], ["a", true], ["\\[a", false]] as const) {
        for (let length = 0; length <= 4; length++) {
            for (let value = 0; value < parts.length ** length; value++) {
                let remainder = value;
                let tail = "";
                for (let index = 0; index < length; index++) {
                    tail += parts[remainder % parts.length];
                    remainder = Math.floor(remainder / parts.length);
                }
                const text = `${embed ? "![[" : "[["}${target}]](${tail}`.replace(/\\[\\#\]|]/g, "aa");
                const token = Lexer.lexInline(text, getDefaults())[0];
                const expected = token?.type === "link" || token?.type === "image";
                const actual = new WikiMarkdownLine(text).matches(0, target, embed);
                if (actual !== expected) expect({ text, actual }).toEqual({ text, actual: expected });
                count++;
            }
        }
    }
    expect(count).toBe(67863);
});

test("@core classifies an overlapping link on a 700 KiB line", () => {
    const prefix = "![[A]]~a[[A#^id]](~) ";
    const text = prefix + "x".repeat(700 * 1024 - prefix.length);
    expect(parseWikiLinks(text)).toEqual([
        { title: "A", blockId: null, fromId: null, line: 0, embed: true },
    ]);
});

test("@core Notes parsing ignores global Marked options and tokenizers", () => {
    const saved = { ...marked.defaults };
    const historical = "before\n\n| A | B |\n| --- | --- |\n| x | y |\n\nafter\n";
    const head = "| A | B |\n| --- | --- |\n| x | y |\n\nafter\n";
    const target = blocks(historical)[0]!;
    const expectedBlocks = blocks(historical);
    const expectedRestore = restoreText(historical, head, target);
    expect(Lexer.lex(historical, getDefaults())[2]?.type).toBe("table");
    try {
        marked.setOptions({ pedantic: true, gfm: false });
        expect(Lexer.lex(historical)[2]?.type).not.toBe("table");
        expect(parseWikiLinks(corpus)).toEqual(corpusLinks);
        expect(blocks(historical)).toEqual(expectedBlocks);
        expect(restoreText(historical, head, target)).toBe(expectedRestore);

        const tokenizer = new Tokenizer();
        tokenizer.link = () => undefined;
        marked.setOptions({ pedantic: false, gfm: true, tokenizer });
        expect(Lexer.lexInline("[[A]](A)")[0]?.type).not.toBe("link");
        expect(parseWikiLinks("[[A]](A)")).toEqual([]);
        expect(parseWikiLinks(corpus)).toEqual(corpusLinks);
    } finally {
        marked.setOptions(saved);
    }
});

test("indexes the wiki corpus and the large fixture in a file-backed store", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-parse-corpus-"));
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    let database: Database | undefined;
    try {
        const targets = new Map<string, string>();
        for (const title of ["Harbor", "C#", "A]B", "A|B", "A\\B", "map.png"]) {
            targets.set(title, store.create({ title, text: "target", author: "person" }).id);
        }
        const source = store.create({ title: "Source", text: corpus, author: "person" });
        const large = longFixture();
        const largeSource = store.create({ title: "Long source", text: large, author: "person" });
        database = new Database(path);
        database.exec("PRAGMA foreign_keys = ON");
        expect(Buffer.byteLength(large)).toBe(700 * 1024);
        expect(parseWikiLinks(large)).toEqual(longLinks());
        for (const [doc, text, expected] of [[source.id, corpus, corpusLinks], [largeSource.id, large, longLinks()]] as const) {
            assertIndex(database, doc, expected, targets);
            const ids = database.query<{ id: number }, [string]>("SELECT id FROM ref_targets WHERE from_doc = ? ORDER BY ordinal").all(doc);
            indexSource(database, doc, text, true);
            assertIndex(database, doc, expected, targets);
            expect(database.query<{ id: number }, [string]>("SELECT id FROM ref_targets WHERE from_doc = ? ORDER BY ordinal").all(doc)).toEqual(ids);
        }
        database.close();
        database = new Database(path);
        assertIndex(database, source.id, corpusLinks, targets);
        assertIndex(database, largeSource.id, longLinks(), targets);
    } finally {
        database?.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
