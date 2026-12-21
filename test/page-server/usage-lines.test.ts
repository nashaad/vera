import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readUsageLines } from "../../src/page-server/usage-lines.ts";

const temporaryDirectories: string[] = [];

afterAll(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

const MIB = 1024 * 1024;

function tempDir(prefix: string): string {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    temporaryDirectories.push(directory);
    return directory;
}

function writeSession(lines: string[], trailingNewline = true): string {
    const directory = tempDir("usage-lines-");
    const path = join(directory, "session.jsonl");
    const body = lines.join("\n");
    writeFileSync(path, trailingNewline ? `${body}\n` : body);
    return path;
}

async function collect(path: string): Promise<string[]> {
    const yielded: string[] = [];
    for await (const line of readUsageLines(path)) {
        yielded.push(line);
    }
    return yielded;
}

test("compaction and session_ask leading types are yielded without the word assistant", async () => {
    const compaction = '{"type":"compaction","summary":"short"}';
    const sessionAsk = '{"type":"session_ask","question":"which file"}';
    const path = writeSession([compaction, sessionAsk]);

    expect(await collect(path)).toEqual([compaction, sessionAsk]);
});

test("message lines are yielded only when they contain assistant", async () => {
    const withAssistant = '{"type":"message","role":"assistant","text":"hi"}';
    const withoutAssistant = '{"type":"message","role":"user","text":"hi"}';
    const path = writeSession([withoutAssistant, withAssistant]);

    expect(await collect(path)).toEqual([withAssistant]);
});

test("turn_start lines are yielded only when they contain assistant", async () => {
    const withAssistant = '{"type":"turn_start","speaker":"assistant"}';
    const withoutAssistant = '{"type":"turn_start","speaker":"user"}';
    const path = writeSession([withoutAssistant, withAssistant]);

    expect(await collect(path)).toEqual([withAssistant]);
});

test("other leading types are skipped even when they contain assistant", async () => {
    const measurement = '{"type":"context_measurement","role":"assistant"}';
    const sessionName = '{"type":"session_name","name":"assistant notes"}';
    const path = writeSession([measurement, sessionName]);

    expect(await collect(path)).toEqual([]);
});

test("lines without a leading type are yielded when they contain assistant, compaction or session_ask", async () => {
    const assistantLine = '{"role":"assistant","text":"hi"}';
    const compactionLine = '{"note":"compaction"}';
    const sessionAskLine = '{"question":"session_ask"}';
    const plainLine = '{"role":"user","text":"hi"}';
    const path = writeSession([plainLine, assistantLine, compactionLine, sessionAskLine]);

    expect(await collect(path)).toEqual([assistantLine, compactionLine, sessionAskLine]);
});

test("a type key that is not first does not count as the leading type", async () => {
    const line = '{"role":"assistant","type":"context_measurement"}';
    const path = writeSession([line]);

    expect(await collect(path)).toEqual([line]);
});

test("whitespace after the colon and inside the object matches compact JSON", async () => {
    const spacedMessage = '{"type": "message", "role": "assistant", "text": "hi"}';
    const spacedCompaction = '{ "type" : "compaction", "summary": "short" }';
    const spacedSkipped = '{"type": "context_measurement", "role": "assistant"}';
    const path = writeSession([spacedMessage, spacedCompaction, spacedSkipped]);

    expect(await collect(path)).toEqual([spacedMessage, spacedCompaction]);
});

test("a trailing carriage return is stripped from each yielded line", async () => {
    const compaction = '{"type":"compaction"}';
    const message = '{"type":"message","role":"assistant"}';
    const directory = tempDir("usage-lines-cr-");
    const path = join(directory, "session.jsonl");
    writeFileSync(path, `${compaction}\r\n${message}\r\n`);

    expect(await collect(path)).toEqual([compaction, message]);
});

test("a last line without a trailing newline is still yielded", async () => {
    const last = '{"type":"session_ask","question":"last"}';
    const path = writeSession(['{"type":"session_name","name":"x"}', last], false);

    expect(await collect(path)).toEqual([last]);
});

test("a line longer than one MiB spanning chunk boundaries comes back byte-identical", async () => {
    const text = "y".repeat(Math.floor(2.5 * MIB));
    const big = `{"type":"message","role":"assistant","text":"${text}END"}`;
    const path = writeSession(['{"type":"session_name","name":"first"}', big, '{"type":"compaction"}']);

    const yielded = await collect(path);
    expect(yielded.length).toBe(2);
    expect(yielded[0]).toBe(big);
    expect(yielded[1]).toBe('{"type":"compaction"}');
});

test("multibyte UTF-8 straddling the one MiB chunk boundary decodes correctly", async () => {
    const head = '{"type":"message","role":"assistant","text":"';
    const padding = MIB - 2 - Buffer.byteLength(head, "utf8");
    const prefix = head + "x".repeat(padding);
    // The emoji starts at byte 1048574, so its four bytes cross the 1048576 chunk boundary.
    expect(Buffer.byteLength(prefix, "utf8")).toBe(MIB - 2);
    const line = `${prefix}\u{1F600}中文字"}`;
    const path = writeSession([line]);

    const yielded = await collect(path);
    expect(yielded).toEqual([line]);
});

test("an empty file yields nothing", async () => {
    const directory = tempDir("usage-lines-empty-");
    const path = join(directory, "session.jsonl");
    writeFileSync(path, "");

    expect(await collect(path)).toEqual([]);
});

test("a file of only skipped lines yields nothing", async () => {
    const path = writeSession([
        '{"type":"session_name","name":"assistant"}',
        '{"type":"context_measurement","role":"assistant"}',
        '{"type":"message","role":"user"}',
        "",
    ]);

    expect(await collect(path)).toEqual([]);
});

test("yielded lines keep file order", async () => {
    const lines: string[] = [
        '{"type":"compaction","n":1}',
        '{"type":"session_name","n":2}',
        '{"role":"assistant","n":3}',
        '{"type":"turn_start","role":"assistant","n":4}',
        '{"type":"session_ask","n":5}',
        '{"type":"message","role":"user","n":6}',
        '{"type":"message","role":"assistant","n":7}',
    ];
    const path = writeSession(lines);

    expect(await collect(path)).toEqual([0, 2, 3, 4, 6].map((index) => lines[index]!));
});
