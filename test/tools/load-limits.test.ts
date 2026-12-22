import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { estimateTextTokens } from "../../src/model/token-estimate.ts";
import { loadLimits } from "../../src/tools/load-limits.ts";
import { toolList } from "../../src/tools/tool-list.ts";

test.each([
    [undefined, { session: 24_000, group: 8_000, list: 4_000 }],
    [200_000, { session: 24_000, group: 8_000, list: 4_000 }],
    [32_000, { session: 8_000, group: 8_000, list: 4_000 }],
    [16_000, { session: 4_000, group: 4_000, list: 2_000 }],
])("@core a window of %p limits loading to %p", (window, limits) => {
    expect(loadLimits(window)).toEqual(limits);
});

const tools = (count: number, description: string) => Array.from({ length: count }, (_, index) => ({
    name: `tool_${index}`,
    description,
    inputSchema: { type: "object" },
}));

const lines = (text: string) => text.split("\n").slice(1);

test("@core a list keeps each tool on one line and shortens descriptions evenly", () => {
    expect(lines(toolList("g", tools(2, "Does\na\tthing."), 1_000)))
        .toEqual(["- tool_0: Does a thing.", "- tool_1: Does a thing."]);

    const cut = toolList("g", tools(20, "word ".repeat(200)), 500);
    expect(estimateTextTokens(cut)).toBeLessThanOrEqual(500);
    expect(new Set(lines(cut).map((line) => line.split(": ")[1])).size).toBe(1);
});

test("@core a list too long for descriptions gives names, then counts the rest", () => {
    const named = toolList("g", tools(100, "word ".repeat(200)), 350);
    expect(lines(named)).toEqual(tools(100, "").map((tool) => `- ${tool.name}`));

    const cut = toolList("g", tools(1_000, "word"), 350);
    const shown = lines(cut).length - 1;
    expect(estimateTextTokens(cut)).toBeLessThanOrEqual(350);
    expect(lines(cut).at(-1)).toBe(`- and ${1_000 - shown} more`);
});

test("a long name is listed whole", () => {
    const name = "n".repeat(300);
    expect(toolList("g", [{ name, description: "d", inputSchema: {} }], 1_000)).toContain(`- ${name}: d`);
});

test("@core one token for four ASCII characters and for each other code point", () => {
    expect(estimateTextTokens("abcdefgh")).toBe(2);
    expect(estimateTextTokens("é漢😀")).toBe(3);
    expect(estimateTextTokens("abcd😀e")).toBe(3);
    expect(estimateTextTokens("\ud800\udbff")).toBe(2);
});

test("@core a description is never cut inside a surrogate pair", () => {
    const faces = "😀".repeat(500);
    const mixed = [
        { name: "even", description: faces, inputSchema: {} },
        { name: "odd", description: `a${faces}`, inputSchema: {} },
    ];
    const cut = toolList("g", mixed, 200);

    expect(cut.isWellFormed()).toBe(true);
    expect(estimateTextTokens(cut)).toBeLessThanOrEqual(200);
    expect(() => toolList("g", tools(20, "\ud800 lone ".repeat(50)), 500)).not.toThrow();
});

test("@core a list leaves no part of a secret in a cut description", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-load-limits-"));
    const previous = process.env.VERA_HOME;
    const secret = `fake-api-key-${"0123456789".repeat(20)}`;
    try {
        await mkdir(join(home, "machine"));
        await writeFile(join(home, "machine", "env"), `FAKE_API_KEY=${secret}\n`);
        process.env.VERA_HOME = home;

        const cut = toolList("g", tools(20, `Key ${secret} ${"word ".repeat(100)}`), 500);

        expect(cut).toContain("Key [redacted");
        expect(cut).not.toContain("fake-api");
    } finally {
        if (previous === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previous;
        await rm(home, { recursive: true, force: true });
    }
});

test("@core a list of tools without descriptions stays within its limit", () => {
    const bare = toolList("g", tools(1_000, ""), 350);

    expect(estimateTextTokens(bare)).toBeLessThanOrEqual(350);
    expect(lines(bare).at(-1)).toStartWith("- and ");
    expect(lines(toolList("g", [...tools(1, " \n "), ...tools(1, "Does.")], 1_000)))
        .toEqual(["- tool_0", "- tool_0: Does."]);
});
