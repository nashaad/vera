import { expect, spyOn, test } from "bun:test";
import { GFM, parser } from "@lezer/markdown";
import { blocks } from "../../../extensions/notes/blocks.ts";
import { liftIds } from "../../../extensions/notes/core/ids.ts";
import { parseLinks } from "../../../extensions/notes/core/parse.ts";
import { imageReferences } from "../../../extensions/notes/image-references.ts";
import { parseWikiTarget, wikiImageTarget } from "../../../extensions/notes/link-target.ts";
import { parseWikiLinks, type ParsedWikiLink } from "../../../extensions/notes/store/link-parse.ts";
import { WikiMarkdownLine } from "../../../extensions/notes/store/wiki-markdown.ts";
import { wikiTableCells } from "../../../extensions/notes/store/wiki-table-cells.ts";
import { decodeTablePipes, encodeTablePipes } from "../../../packages/notes/src/table-escaping.ts";

interface Cell {
    from: number;
    to: number;
}

interface LinkResult {
    links: ParsedWikiLink[];
    offsets: (number | null)[];
}

function tableCells(text: string): Cell[] {
    const normalized = text.replace(/\r\n/g, "\n");
    const positions: number[] = [0];
    for (let index = 0; index < text.length; index++) {
        if (text[index] === "\r" && text[index + 1] === "\n") index++;
        positions.push(index + 1);
    }
    const cells: Cell[] = [];
    parser.configure(GFM).parse(normalized).iterate({
        enter(node) {
            if (node.name === "TableCell") cells.push({ from: positions[node.from]!, to: positions[node.to]! });
        },
    });
    return cells;
}

function baselineLinks(text: string, cells: Cell[]): LinkResult {
    const sourceBlocks = liftIds(text).ids.some(id => !id.leftover) ? blocks(text) : [];
    const masked = text.replace(/\\[\\#\]|]/g, "aa");
    const links: ParsedWikiLink[] = [];
    const offsets: (number | null)[] = [];
    for (const link of parseLinks(masked)) {
        const prefix = link.embed ? "![[" : "[[";
        if (!masked.startsWith(prefix, link.start) || !masked.startsWith(`${link.target}]]`, link.start + prefix.length) || link.target.includes("]")) continue;
        const after = link.start + prefix.length + link.target.length + 2;
        if (masked[after] === "(") {
            const start = masked.lastIndexOf("\n", link.start - 1) + 1;
            const end = masked.indexOf("\n", link.start);
            const source = masked.slice(start, end < 0 ? undefined : end);
            if (source.includes(")") && new WikiMarkdownLine(source).matches(link.start - start, link.target, link.embed)) continue;
        }
        const raw = text.slice(link.start + prefix.length, after - 2);
        const inCell = cells.some(cell => cell.from <= link.start && after <= cell.to);
        const decoded = inCell ? decodeTablePipes(raw) : raw;
        if (link.embed && wikiImageTarget(decoded)) continue;
        const target = parseWikiTarget(decoded);
        if (!target) continue;
        const line = text.slice(0, link.start).split("\n").length - 1;
        const preceding = sourceBlocks.filter(block => block.start <= line);
        const active = preceding.filter(block => !block.list).at(-1);
        const list = preceding.filter(block => block.list).at(-1);
        const source = active && line < active.end ? active : list && line < list.end ? list : undefined;
        links.push({ title: target.title, blockId: target.blockId, fromId: source?.id ?? null, line, embed: link.embed });
        const beforeId = target.blockIdStart === null ? null : decoded.slice(0, target.blockIdStart);
        offsets.push(beforeId === null ? null : link.start + prefix.length + (inCell ? encodeTablePipes(beforeId).length : beforeId.length));
    }
    return { links, offsets };
}

function baselineImages(text: string, cells: Cell[]): string[] {
    const tree = parser.configure(GFM).parse(text);
    const definitions = new Map<string, string>();
    const refs: string[] = [];
    const unescape = (value: string) => value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1");
    const label = (value: string) => unescape(value).trim().replace(/\s+/g, " ").toLowerCase();
    const destination = (value: string) => unescape(value.startsWith("<") && value.endsWith(">") ? value.slice(1, -1) : value);
    tree.iterate({ enter(node) {
        if (node.name !== "LinkReference") return;
        const name = node.node.getChild("LinkLabel");
        const url = node.node.getChild("URL");
        if (name && url && !definitions.has(label(text.slice(name.from + 1, name.to - 1)))) {
            definitions.set(label(text.slice(name.from + 1, name.to - 1)), destination(text.slice(url.from, url.to)));
        }
    } });
    tree.iterate({ enter(node) {
        if (node.name !== "Image") return;
        const wiki = /^!\[\[([^\]\r\n]+)\]\]$/.exec(text.slice(node.from, node.to));
        if (wiki?.[1]) {
            const inCell = cells.some(cell => cell.from <= node.from && node.to <= cell.to);
            const target = inCell ? decodeTablePipes(wiki[1]) : wiki[1];
            const path = target.split("|")[0]?.trim();
            if (path && !parseWikiTarget(target)?.blockId) refs.push(path);
            return false;
        }
        const url = node.node.getChild("URL");
        if (url) {
            refs.push(destination(text.slice(url.from, url.to)));
            return false;
        }
        const close = node.node.getChildren("LinkMark").find(mark => text.slice(mark.from, mark.to) === "]");
        if (!close) return false;
        const reference = node.node.getChild("LinkLabel");
        const explicit = reference ? text.slice(reference.from + 1, reference.to - 1) : "";
        const target = definitions.get(label(explicit || text.slice(node.from + 2, close.from)));
        if (target !== undefined) refs.push(target);
        return false;
    } });
    return [...new Set(refs)];
}

function check(text: string, name: string): void {
    const cells = tableCells(text);
    const offsets: (number | null)[] = [];
    const callbacks: ParsedWikiLink[] = [];
    const links = parseWikiLinks(text, (link, offset) => { callbacks.push(link); offsets.push(offset); });
    const actual = { links, callbacks, offsets, images: imageReferences(text) };
    const expectedLinks = baselineLinks(text, cells);
    const expected = { links: expectedLinks.links, callbacks: expectedLinks.links, offsets: expectedLinks.offsets, images: baselineImages(text, cells) };
    expect(actual, `${name}\n${JSON.stringify(text)}\ncells: ${JSON.stringify(cells)}`).toEqual(expected);
}

const edgeCases = [
    String.raw`[[A\|B#^id]] ![[map.png\|alt]]`,
    [String.raw`| [[A\|B#^id]] | ![[map.png\|alt]] |`, "| --- | --- |", String.raw`| [[C\\\|D#^dock]] | ![[chart.svg\|wide]] |`].join("\n"),
    ["> | A | B |", "> | --- | --- |", String.raw`> | [[A\|B#^id]] | ![[map.png\|alt]] |`, "lazy [[Tail#^id]]"].join("\r\n"),
    ["- outer", "  - inner", "    | A | B |", "    | --- | --- |", String.raw`    | [[A\|B#^id]] | ![[map.png\|alt]] |`].join("\n"),
    ["    | A | B |", "    | --- | --- |", String.raw`    | [[A\|B#^id]] | ![[map.png\|alt]] |`, "", "```", String.raw`[[A\|B#^id]] ![[map.png\|alt]]`, "```"].join("\n"),
    "![r][crow] ![r][] ![crow] ![inline](<map%20one.png>)\n\n[crow]: <chart.png>\n[r]: /image.png\n![r][crow]",
    "😀 [[A#^dock]]\r\n| A | B |\r\n| - | - |\r\n| [[B#^pier]] | ![[map.png]] |\r\n",
    "| H |\r\n| --- |\r\n| ![[map.png|300]] |\r\n",
    "| H |\r\n| --- |\r\n| ![[map.png\\|300]] |\r\n",
    ["| H |", "| --- |", String.raw`| ![[map.png\\\|300]] |`].join("\r\n"),
    ["| H |", "| --- |", String.raw`| ![[map.png\\|300]] |`].join("\r\n"),
    "| H |\n| --- |\r\n| ![[map.png\\|300]] |\n\n> | H |\r\n> | --- |\n> | ![[chart.png\\|300]] |\r\n",
    "before\n\n```\n\n| H |\n| --- |\n| [[A\\|B]] |\n```\n\nafter",
    "- item\n\n  | H |\n  | --- |\n  | [[A\\|B]] |\n\nplain [[A\\|B]]",
    "> quote\nlazy\n\n| H |\n| --- |\n| [[A\\|B]] |\n",
    "<pre>\n\n| H |\n| --- |\n| [[A\\|B]] |\n</pre>\n\nplain [[A\\|B]]",
    "| [[A\\|B]] | tail |\n| --- | --- |\n---\n> quote",
];

test("table-cell escapes change aliases, image paths and source offsets", () => {
    const text = [
        String.raw`| [[A\|B#^id]] | ![[map.png\|wide]] |`,
        "| --- | --- |",
        String.raw`| [[A\\\|B#^id]] | ![[map.png\|wide]] |`,
        "",
        String.raw`[[A\|B#^id]] ![[map.png\|wide]]`,
    ].join("\n");
    const cells = tableCells(text);
    const expected = baselineLinks(text, cells);
    expect(expected.links.map(link => [link.title, link.blockId])).toEqual([
        ["A", null], ["A|B", "id"], ["A|B", "id"], ["map.png|wide", null],
    ]);
    expect(expected.offsets).toEqual([null, text.indexOf("id]]", text.indexOf("| ---")), text.lastIndexOf("id]]"), null]);
    expect(baselineImages(text, cells)).toEqual(["map.png", "map.png\\"]);
    check(text, "explicit table and non-table escapes");
});

test("@core table parsing only runs for relevant pipe targets", () => {
    const startParse = spyOn(Object.getPrototypeOf(Object.getPrototypeOf(parser)), "startParse");
    try {
        parseWikiLinks("A | separator and [[Crow]]\n\n| Cell |\n| --- |\n| [[Crow]] |\n");
        expect(startParse).toHaveBeenCalledTimes(0);

        parseWikiLinks("Outside [[Crow|label]] and ordinary | prose\n");
        expect(startParse).toHaveBeenCalledTimes(0);

        const links = ["| H |", "| --- |", String.raw`| [[A\|label]] |`, "", "prose", "", "| H |", "| --- |", String.raw`| [[B\|label]] |`].join("\n");
        parseWikiLinks(links);
        expect(startParse).toHaveBeenCalledTimes(2);

        const images = ["| H |", "| --- |", String.raw`| ![[map.png\|300]] |`, "", "prose", "", "| H |", "| --- |", String.raw`| ![[chart.png\|300]] |`].join("\n");
        startParse.mockClear();
        expect(imageReferences(images)).toEqual(["map.png", "chart.png"]);
        expect(startParse).toHaveBeenCalledTimes(1);

        startParse.mockClear();
        expect(imageReferences(images.replace(/\n/g, "\r\n"))).toEqual(["map.png", "chart.png"]);
        expect(startParse).toHaveBeenCalledTimes(2);

        startParse.mockClear();
        imageReferences("| H |\r\n| --- |\r\n| ![[map.png|300]] |\r\n");
        expect(startParse).toHaveBeenCalledTimes(1);
    } finally {
        startParse.mockRestore();
    }
});

test("@core table contexts preserve CRLF image and fence behavior", () => {
    for (const [index, text] of edgeCases.entries()) check(text, `edge ${index}`);
});

test("table-cell link interpretation matches whole-document GFM", () => {
    const seed = 0x51a7cafe;
    let state = seed;
    const next = (count: number) => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) % count;
    };
    const targets = ["[[Harbor]]", "[[Harbor#^dock]]", String.raw`[[A\|B#^pier]]`, String.raw`[[A\\\|B#^pier]]`, "[[A|label]]", "![[map.png]]", String.raw`![[map.png\|wide]]`, "![[map.png#^part]]", "![crow](chart.png)", "![crow][map]"];
    const wrappers = [
        (a: string, b: string) => `| ${a} | ${b} |\n| --- | --- |\n| ${b} | ${a} |`,
        (a: string, b: string) => `> | ${a} | ${b} |\n> | --- | --- |\n> | ${b} | ${a} |\nlazy ${a}`,
        (a: string, b: string) => `- outer\n  - nested\n    | ${a} | ${b} |\n    | --- | --- |\n    | ${b} | ${a} |`,
        (a: string, b: string) => `    | ${a} | ${b} |\n    | --- | --- |\n    | ${b} | ${a} |`,
        (a: string, b: string) => `\`\`\`md\n| ${a} | ${b} |\n| --- | --- |\n\`\`\`\n${a} ${b}`,
        (a: string, b: string) => `> quote ${a}\nlazy ${b}\n\n- item ${a}\n  continuation ${b}`,
        (a: string, b: string) => `${a} ${b}\n\n| head | tail |\n| --- | --- |\n| ${a} | ${b} |`,
    ];
    for (let index = 0; index < 3000; index++) {
        const parts = Array.from({ length: 1 + next(3) }, () => wrappers[next(wrappers.length)]!(targets[next(targets.length)]!, targets[next(targets.length)]!));
        let text = `${parts.join("\n\n")}\n\n[map]: <map.png>\n`;
        if (next(2)) text = text.replace(/\n/g, "\r\n");
        check(text, `seed ${seed.toString(16)} case ${index}`);
    }
});

test("candidate regions agree with whole-document table cells", () => {
    const lines = [
        "", "plain continuation", "| Header | Other |", "| --- | --- |", "| [[A\\|B]] | tail |",
        "[[A|label]]", "> quote", "> | Header | Other |", "> | --- | --- |", "> | [[A\\|B]] | tail |",
        "- item", "  continuation", "  | Header | Other |", "  | --- | --- |", "  | [[A\\|B]] | tail |",
        "    indented", "    | [[A\\|B]] | tail |", "```", "~~~js", "~~~", "<pre>", "</pre>",
        "# heading", "---", "    ", "1. item", ">", "| --- |", "| [[A\\|B]] |",
    ];
    let state = 0x29131;
    const next = (count: number) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state % count;
    };
    for (let index = 0; index < 5000; index++) {
        const length = 3 + next(25);
        let text = Array.from({ length }, () => lines[next(lines.length)]!).join("\n");
        if (next(2)) text = text.replace(/\n/g, "\r\n");
        const candidates = [...text.matchAll(/\[\[A(?:\\?\|)(?:B|label)\]\]/g)]
            .map(match => ({ from: match.index!, to: match.index! + match[0].length }));
        const expected = tableCells(text);
        const actual = [...wikiTableCells(text, candidates)];
        const contains = (cells: Cell[], item: Cell) => cells.some(cell => cell.from <= item.from && item.to <= cell.to);
        for (const item of candidates) {
            expect(contains(actual, item), `seed 29131 case ${index}\n${JSON.stringify(text)}\n${JSON.stringify(item)}`)
                .toBe(contains(expected, item));
        }
    }
});
