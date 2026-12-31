import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readSearchLines, searchToken } from "../../src/store/session-search-lines.ts";
import { searchSessions, snippetAround } from "../../src/store/session-search.ts";

const MAX_LINE_CHARS = 512 * 1_024;

// Each text is written as JSON writers may write it, plain and with escapes.
const TEXTS = [
    "Delete Feature now",
    "DELETE FEATURE",
    "delete    feature",
    "a \"quoted\" word",
    "C:\\Users\\Path\\File",
    "first line\nsecond line\tafter a tab",
    "café CRÈME brûlée",
    "naïve ПРИВЕТ мир",
    "İstanbul \u212Aelvin",
    "src/store/session-search.ts",
    "snowman ☃ and rocket 🚀",
    "[31mred[0m <tag> {brace}",
    "mixedCASE-Token_42",
    "plain filler with nothing to find",
];

const QUERIES = [
    "delete feature", "Delete Feature", "DELETE", "\"quoted\"", "quoted\" word", "c:\\users", "\\path\\",
    "line second", "after a tab", "CAFÉ", "crème", "brûlée", "привет", "istanbul", "İstanbul", "kelvin",
    "src/store", "/session", "☃", "🚀", "[0m", "<tag>", "mixedcase-token", "token_42", "nothing to find",
    "zzz-absent", "i", "k", "e", " ",
];

const asEscapes = (text: string): string => [...text]
    .map((char) => [...Array(char.length).keys()]
        .map((unit) => `\\u${char.charCodeAt(unit).toString(16).padStart(4, "0")}`)
        .join(""))
    .join("");

// The same record with its text written three ways.
function spellings(text: string): string[] {
    const record = JSON.stringify({ type: "message", id: "e", message: { role: "user", content: [{ type: "text", text: "TEXT" }] } });
    const written = JSON.stringify(text).slice(1, -1);
    return [written, asEscapes(text), written.replaceAll("/", "\\/")].map((body) => record.replace("TEXT", () => body));
}

async function linesRead(contents: string, needle: string): Promise<string[]> {
    const directory = await mkdtemp(join(tmpdir(), "vera-search-lines-"));
    const path = join(directory, "lines.jsonl");
    await writeFile(path, contents);
    const read: string[] = [];
    await readSearchLines(path, {
        token: searchToken(needle),
        maxLineChars: MAX_LINE_CHARS,
        wantsEveryLine: () => false,
        read: (line) => read.push(line),
    });
    await rm(directory, { recursive: true });
    return read;
}

describe("session search lines", () => {
    test("@core every line that holds the query once decoded is read", async () => {
        const lines = TEXTS.flatMap(spellings);
        for (const query of QUERIES) {
            const needle = query.trim().toLowerCase();
            if (needle === "") continue;
            const read = new Set(await linesRead(`${lines.join("\n")}\n`, needle));
            const matching = lines.filter((line) =>
                snippetAround(JSON.parse(line).message.content[0].text, needle) !== undefined);
            expect({ query, missed: matching.filter((line) => !read.has(line)) }).toEqual({ query, missed: [] });
        }
    });

    test("leaves out lines that cannot match and keeps session and null message records", async () => {
        const header = '{"type":"session","id":"s"}';
        const named = '{ "type" : "session_name", "name": null }';
        const empty = '{"type":"message","message": null}';
        const other = '{"type":"context_measurement","owner":"session","parentId":null,"text":"nothing"}';
        const read = await linesRead([header, other, named, empty].join("\n"), "absent");
        expect(read).toEqual([header, named, empty]);
    });

    test("reads lines that cross reads, after a byte order mark and past an oversized line", async () => {
        const long = (size: number) => `{"text":"${"x".repeat(size)}needle"}`;
        const inside = long(MAX_LINE_CHARS - 100);
        const oversized = long(5 * 1_024 * 1_024);
        const many = Array.from({ length: 40_000 }, (_, index) => `{"n":${index},"text":"needle é"}`);
        const read = await linesRead(["\uFEFF{\"needle\":0}", inside, oversized, ...many, inside].join("\n"), "needle");
        expect(read).toEqual(["   {\"needle\":0}", inside, ...many, inside]);
    });

    test("keeps rank order and the result cap while reading several files", async () => {
        const directory = await mkdtemp(join(tmpdir(), "vera-search-order-"));
        for (let index = 0; index < 30; index++) {
            const id = `s${String(index).padStart(2, "0")}`;
            const path = join(directory, `${id}.jsonl`);
            const text = index % 2 === 0 ? "a Needle here" : "nothing";
            await writeFile(path, `${JSON.stringify({ type: "session", id, cwd: "/w" })}\n${spellings(text)[0]}\n`);
            const time = new Date(Date.UTC(2026, 0, 1, 0, index));
            await utimes(path, time, time);
        }
        const found = await searchSessions(directory, { query: "needle" }, { maxResults: 5 });
        expect(found.results.map((result) => result.session_id)).toEqual(["s28", "s26", "s24", "s22", "s20"]);
        expect(found.truncated).toBe(true);
        await rm(directory, { recursive: true });
    });
});
