import { describe, expect, test } from "bun:test";
import { escapeStrayCarets, generateId, liftIds, normalizePastedIds, restoreIds } from "../../../extensions/notes/core/ids.ts";

describe("paragraph IDs", () => {
    test("@core lifts end markers without touching fences or inline code", () => {
        const result = liftIds("One ^first\n\n```\ncode ^inside\n```\n\n`code ^inline`\n");
        expect(result.text).toBe("One\n\n```\ncode ^inside\n```\n\n`code ^inline`\n");
        expect(result.ids.map((item) => item.id)).toEqual(["first"]);
    });

    test("@core distinguishes code spans from known inline IDs", () => {
        const result = liftIds("`` inside ` ^id `` outside ^id after ^tail\n", ["id"]);
        expect(result.text).toBe("`` inside ` ^id `` outside after\n");
        expect(result.ids.map((item) => item.id)).toEqual(["id", "tail"]);
    });

    test("@core restores an ID through an edit and records a deleted ID", () => {
        expect(restoreIds("Launch Monday ^launch\n", "Launch Monday ^launch\n", "Launch Tuesday\n", "Launch Tuesday\n").text).toBe("Launch Tuesday ^launch\n");
        expect(restoreIds("Gone ^old\n", "Gone ^old\n", "", "").deletedIds).toEqual(["old"]);
    });

    test("@core refuses ambiguous restoration without provenance", () => {
        const base = "same ^first\nsame ^second\n";
        expect(() => restoreIds(base, base, "same ^second\n", "same\n")).toThrow(
            "Paragraph ID restoration needs source provenance for repeated text",
        );
    });

    test("@core aliases IDs racing on one paragraph", () => {
        const result = restoreIds("Launch\n", "Launch ^head\n", "Launch ^incoming\n", "Launch\n");
        expect(result.text).toBe("Launch ^head\n");
        expect(result.aliases).toEqual([{ id: "incoming", target: "head" }]);
    });

    test("@core strips pasted copies while retaining imported duplicates", () => {
        expect(normalizePastedIds("Original ^x\n", "Original ^x\nCopy ^x\n").text).toBe("Original ^x\nCopy\n");
        const imported = "One ^x\nTwo ^x\n";
        expect(normalizePastedIds(imported, imported)).toEqual({ text: imported, strippedIds: [], duplicates: ["x"] });
        expect(normalizePastedIds("", "One ^x\nTwo ^x\n").text).toBe("One ^x\nTwo\n");
    });

    test("@core retains a split ID where incoming placed it", () => {
        const result = restoreIds("alpha beta ^id\n", "alpha beta ^id\n", "alpha\nbeta ^id\n", "alpha\nbeta\n");
        expect(result.text).toBe("alpha\nbeta ^id\n");
    });

    test("@core restores standalone block markers", () => {
        const original = "> quote\n\n^block\n\n";
        expect(restoreIds(original, original, original, "> quote\n\n\n\n").text).toBe(original);
    });

    test("@core restores a standalone marker after an unrelated edit", () => {
        const base = "> quote\n\n^block\n\nAfter\n";
        expect(restoreIds(base, base, "> quote\n\n^block\n\nChanged\n", "> quote\n\n\n\nChanged\n").text).toBe("> quote\n\n^block\n\nChanged\n");
    });

    test("@core retains imported duplicates through an unrelated edit", () => {
        const base = "One ^x\nTwo ^x\nThree\n";
        expect(restoreIds(base, base, "One ^x\nTwo ^x\nChanged\n", "One\nTwo\nChanged\n").text).toBe("One ^x\nTwo ^x\nChanged\n");
    });

    test("@core lifts known join leftovers and aliases the losing ID", () => {
        const base = "One ^a\nTwo ^b\n";
        const joined = "One ^a Two ^b\n";
        const lifted = liftIds(joined, ["a", "b"]);
        expect(lifted.text).toBe("One Two\n");
        const result = restoreIds(base, joined, joined, lifted.text);
        expect(result.text).toBe("One Two ^b\n");
        expect(result.aliases).toEqual([{ id: "a", target: "b" }]);
    });

    test("@core scans large caret and malformed-link runs", () => {
        const carets = "^".repeat(500_000);
        expect(escapeStrayCarets(carets)).toEqual({ text: "\\^".repeat(500_000), escaped: 500_000 });
        const brackets = "[".repeat(500_000);
        expect(escapeStrayCarets(`${brackets}^`)).toEqual({ text: `${brackets}\\^`, escaped: 1 });
        const unclosed = `${"[".repeat(250_000)}](${"x".repeat(250_000)}^`;
        expect(escapeStrayCarets(unclosed)).toEqual({ text: `${unclosed.slice(0, -1)}\\^`, escaped: 1 });
    });

    test("@core escapes introduced carets and generates unique IDs", () => {
        expect(escapeStrayCarets("score ^42 and \\^safe")).toEqual({ text: "score \\^42 and \\^safe", escaped: 1 });
        const protectedText = "[[Doc#^id]] [label](path#^id) ![image](path#^id) `^code`\n```\n^fenced\n```\n";
        expect(escapeStrayCarets(protectedText)).toEqual({ text: protectedText, escaped: 0 });
        expect(escapeStrayCarets("[unclosed ^caret")).toEqual({ text: "[unclosed \\^caret", escaped: 1 });
        let value = 0;
        expect(generateId(["aaaaaa"], (bytes) => bytes.fill(value++))).toBe("bbbbbb");
    });
});
