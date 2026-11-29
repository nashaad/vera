import { describe, expect, test } from "bun:test";
import { checkMergeReparse, parseHeadings, parseLinks, readSection } from "../../../extensions/notes/core/parse";

describe("notes parsing", () => {
    test("@core reads a section with nested headings and exact endings", () => {
        const text = "# Start\r\n\r\n## Risks\r\nCafé\ttext\r\n### Detail\r\nMore\r\n## End\r\nLast";
        expect(readSection(text, "Risks")).toBe("## Risks\r\nCafé\ttext\r\n### Detail\r\nMore\r\n");
        expect(readSection(text, "End")).toBe("## End\r\nLast");
        expect(readSection(text, "Missing")).toBeUndefined();
    });

    test("@core reads Setext heading sections and checks both heading lines", () => {
        const text = "Start\r\n=====\r\n\r\nRisks\r\n-----\r\nText\r\n\r\nEnd\r\n===\r\n";
        expect(readSection(text, "Risks")).toBe("Risks\r\n-----\r\nText\r\n\r\n");
        expect(readSection(text, "Start")).toBe(text.slice(0, text.indexOf("End")));
        expect(checkMergeReparse("New\n===\n", "Old\n===\n", "Old\n===\n")).toEqual([
            { kind: "structural_line", line: 1, text: "New" },
        ]);
    });

    test("@core ignores headings and links inside fences", () => {
        const text = "# Real\n```md\n## Fake\n[[Hidden]]\n```\n## Next\n[[Doc#^id]] ![[Doc#^other]]";
        expect(parseHeadings(text).map((h) => h.text)).toEqual(["Real", "Next"]);
        expect(parseLinks(text).map((link) => [link.target, link.embed])).toEqual([["Doc#^id", false], ["Doc#^other", true]]);
    });

    test("@core reads Markdown images and ignores inline code links", () => {
        const text = "Text `[[hidden]]` ![chart](./chart.png) and **[[Doc#^id]]**";
        expect(parseLinks(text)).toEqual([
            { target: "./chart.png", embed: true, start: text.indexOf("![chart]") },
            { target: "Doc#^id", embed: false, start: text.indexOf("[[Doc") },
        ]);
    });

    test("@core accepts existing structures and imported duplicate IDs", () => {
        const head = "# Plan\nFirst ^same\nSecond ^same\n- One\n";
        const incoming = "# Plan\nFirst ^same\nSecond ^same\n- Two\n";
        expect(checkMergeReparse("# Plan\nFirst ^same\nSecond ^same\n- One\n- Two\n", head, incoming)).toEqual([]);
    });

    test("@core reports a new structural line", () => {
        expect(checkMergeReparse("# Changed\n", "# Head\n", "# Incoming\n")).toEqual([
            { kind: "structural_line", line: 1, text: "# Changed" },
        ]);
    });

    test("@core reports an unbalanced result when both inputs balance", () => {
        const input = "```\ntext\n```\n";
        expect(checkMergeReparse("```\ntext\n", input, input)).toEqual([{ kind: "unbalanced_fence" }]);
        expect(checkMergeReparse("```\ntext\n", "```\ntext\n", input)).toEqual([]);
    });

    test("@core reports an ID exceeding the larger input count", () => {
        const input = "One ^id\nTwo ^id\n";
        expect(checkMergeReparse(input + "Three ^id\n", input, "One ^id\n")).toEqual([
            { kind: "duplicate_id", id: "id", count: 3, allowed: 2 },
        ]);
    });

    test("@core ignores escaped IDs and fenced structural markers", () => {
        const text = "```\n# Hidden\n- Hidden\n^id\n```\nText \\^id\n";
        expect(checkMergeReparse(text, text, text)).toEqual([]);
        expect(checkMergeReparse("Text \\^id\n", "", "")).toEqual([]);
    });
});
