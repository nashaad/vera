import { describe, expect, test } from "bun:test";
import {
    BLOCK_ALIASES_KEY as aliasesKey,
    DELETED_BLOCKS_KEY as deletedKey,
    extractBlockMetadata,
    insertBlockMetadata,
} from "../../../extensions/notes/block-frontmatter";

const metadata = {
    aliases: [{ id: "b2", target: "a1" }, { id: "a2", target: "z9" }],
    deleted: [{ id: "c3", rev: 12 }],
};
const empty = { aliases: [], deleted: [] };

describe("block frontmatter", () => {
    test("adds canonical sorted lines to an absent LF frontmatter", () => {
        const output = insertBlockMetadata("Body\n", metadata);
        expect(output).toBe(`---\n${aliasesKey}: ["a2 = z9","b2 = a1"]\n${deletedKey}: ["c3 rev 12"]\n---\nBody\n`);
        const imported = extractBlockMetadata(output);
        expect(imported.text).toBe("---\n---\nBody\n");
        expect(imported.metadata).toEqual({ aliases: [metadata.aliases[1]!, metadata.aliases[0]!], deleted: metadata.deleted });
        expect(imported.malformed).toEqual([]);
        expect(insertBlockMetadata(imported.text, imported.metadata)).toBe(output);
    });

    test("preserves BOM, CRLF, comments, spaces and body bytes", () => {
        const input = "\uFEFF---\r\ntitle:  Crow  # note\r\n\r\n---\r\nBody\n  tail\r\n";
        const output = insertBlockMetadata(input, metadata);
        expect(output).toBe(`\uFEFF---\r\ntitle:  Crow  # note\r\n\r\n${aliasesKey}: ["a2 = z9","b2 = a1"]\r\n${deletedKey}: ["c3 rev 12"]\r\n---\r\nBody\n  tail\r\n`);
        const imported = extractBlockMetadata(output);
        expect(imported.text).toBe(input);
        expect(insertBlockMetadata(imported.text, imported.metadata)).toBe(output);
    });

    test("adds BOM and CRLF frontmatter without changing the body", () => {
        const input = "\uFEFFBody\r\nnext";
        const output = insertBlockMetadata(input, { aliases: [], deleted: metadata.deleted });
        expect(output).toBe(`\uFEFF---\r\n${deletedKey}: ["c3 rev 12"]\r\n---\r\nBody\r\nnext`);
    });

    test("preserves CR and mixed line endings", () => {
        const input = "---\rtitle: crow\r\nother: x\n---\rBody\rTail";
        const output = insertBlockMetadata(input, metadata);
        const imported = extractBlockMetadata(output);
        expect(imported.text).toBe(input);
        expect(insertBlockMetadata(imported.text, imported.metadata)).toBe(output);
        const noFrontmatter = "Body\rTail";
        expect(insertBlockMetadata(noFrontmatter, { aliases: [], deleted: metadata.deleted })).toBe(
            `---\r${deletedKey}: ["c3 rev 12"]\r---\rBody\rTail`,
        );
    });

    test("reads and writes deleted IDs without a local revision", () => {
        const input = `---\n${deletedKey}: ["c3","d4 rev 12"]\n---\nbody`;
        const imported = extractBlockMetadata(input);
        expect(imported.metadata.deleted).toEqual([{ id: "c3", rev: null }, { id: "d4", rev: 12 }]);
        expect(insertBlockMetadata(imported.text, imported.metadata)).toBe(input);
    });

    test("empty lists disappear on extraction and do not create frontmatter", () => {
        const input = `---\n${aliasesKey}: []\n${deletedKey}: []\nother: x\n---\nbody`;
        expect(extractBlockMetadata(input)).toEqual({ text: "---\nother: x\n---\nbody", metadata: empty, malformed: [] });
        expect(insertBlockMetadata("body", empty)).toBe("body");
    });

    test("malformed and duplicate keys remain exact, while valid lines are removed", () => {
        const input = `---\n${aliasesKey}: ["b2 = a1"]\n${aliasesKey}: nope # unchanged\n${deletedKey}: ["c3 rev 12"]\n---\nbody`;
        const result = extractBlockMetadata(input);
        expect(result.text).toBe(`---\n${aliasesKey}: ["b2 = a1"]\n${aliasesKey}: nope # unchanged\n---\nbody`);
        expect(result.malformed).toEqual([aliasesKey]);
        expect(result.metadata).toEqual({ aliases: [], deleted: metadata.deleted });
        expect(() => insertBlockMetadata(result.text, metadata)).toThrow();
    });

    test.each([
        `["c3 rev 0"]`, `["c3 rev 9007199254740992"]`, `["c_3 rev 1"]`,
        `[1]`, `["c3 rev 1"] # comment`, `['c3 rev 1']`,
    ])("leaves invalid reserved value %s intact", (value) => {
        const input = `---\n${deletedKey}: ${value}\n---\n`;
        expect(extractBlockMetadata(input)).toEqual({ text: input, metadata: empty, malformed: [deletedKey] });
        expect(() => insertBlockMetadata(input, { aliases: [], deleted: metadata.deleted })).toThrow();
    });

    test("treats a quoted reserved key as a conflict without changing it", () => {
        const input = `---\n"${aliasesKey}": ["b2 = a1"]\n---\nbody`;
        expect(extractBlockMetadata(input)).toEqual({ text: input, metadata: empty, malformed: [aliasesKey] });
        expect(() => insertBlockMetadata(input, metadata)).toThrow();
    });

    test("preserves a selected valid field without importing its records", () => {
        const input = `---\n${aliasesKey}: ["b2 = a1"]\n${deletedKey}: ["c3 rev 12"]\n---\nbody`;
        expect(extractBlockMetadata(input, { preserve: ["aliases"] })).toEqual({
            text: `---\n${aliasesKey}: ["b2 = a1"]\n---\nbody`,
            metadata: { aliases: [], deleted: metadata.deleted },
            malformed: [],
        });
    });

    test("refuses invalid metadata rather than emitting it", () => {
        expect(() => insertBlockMetadata("body", { aliases: [{ id: "bad id", target: "x" }], deleted: [] })).toThrow();
        expect(() => insertBlockMetadata("body", { aliases: [], deleted: [{ id: "x", rev: 0 }] })).toThrow();
    });
});
