import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMPACTED_HISTORY_FIRST_SENTENCE } from "../../src/engine/compaction.ts";
import { fullSummaryStrategy, FULL_SUMMARY_MODEL_SLOT } from "../../src/engine/compaction-full-summary.ts";
import { selectHistory } from "../../src/engine/compaction-history.ts";
import { compactSession } from "../../src/engine/compaction-scheduler.ts";
import { measureMessages } from "../../src/engine/context-measurement.ts";
import { emptyUsage, type ModelMessage, type UserMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const FIRST = "Plan the parser rewrite for the crow app.";
const PASTE = "Report line about the parser and its tokens.\n".repeat(400).slice(0, 13_725);
const SHORT = "short message";
const NOTE = "The crow charts the course. ".repeat(215);
const OVERHEAD_TOKENS = 200;

const temporaryDirectories: string[] = [];

afterAll(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function user(text: string): UserMessage {
    return { role: "user", content: [{ type: "text", text }] };
}

function reply(text: string): ModelMessage {
    return {
        role: "assistant", content: [{ type: "text", text }],
        source: { provider: "test", api: "test", model: "test" }, usage: emptyUsage(), stopReason: "stop",
    };
}

function texts(message: ModelMessage | undefined): string[] {
    return message?.content.flatMap((block) => block.type === "text" ? [block.text] : []) ?? [];
}

function smallSession(): ModelMessage[] {
    return [
        user(FIRST), reply("The parser plan is ready. ".repeat(8)),
        user(PASTE), reply("I read the report and noted the token cases. ".repeat(4)),
        user(SHORT), reply("Done with the short request. ".repeat(7)),
    ];
}

function summarizer(prompts: string[] = []) {
    return {
        [FULL_SUMMARY_MODEL_SLOT]: async (request: { messages: readonly ModelMessage[] }) => {
            prompts.push(texts(request.messages[0]).join(""));
            return { text: NOTE, model: "test" };
        },
    };
}

test("@core a small compacted span bounds its copies to a quarter of its tokens", async () => {
    const messages = smallSession();
    const prompts: string[] = [];
    const result = await fullSummaryStrategy.compact({
        messages, targetTokens: 472_500, models: summarizer(prompts),
    }, new AbortController().signal);

    const history = result.projection[0];
    const blocks = texts(history);
    expect(blocks[0]?.startsWith(COMPACTED_HISTORY_FIRST_SENTENCE)).toBe(true);
    const copyCharacters = blocks.slice(1).reduce((sum, text) => sum + text.length, 0);
    expect(copyCharacters).toBeLessThanOrEqual(Math.floor(measureMessages(messages) / 4) * 4);
    expect(blocks).toContain(`User:\n${FIRST}`);
    expect(blocks).toContain(`User:\n${SHORT}`);
    expect(blocks.some((text) => text.includes(PASTE.slice(0, 200)))).toBe(false);
    expect(prompts[0]).toContain(`## User [dropped]\n${PASTE.slice(0, 200)}`);
    expect(measureMessages(result.projection)).toBeLessThan(measureMessages(messages));
});

test("@core manual compaction of a small session lands with the full summary", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-small-span-"));
    temporaryDirectories.push(directory);
    const store = await SessionStore.create(join(directory, "session.jsonl"), { sessionId: "session-1", cwd: directory });
    for (const message of smallSession()) await store.appendMessage(message);

    const outcome = await compactSession({
        store, strategy: fullSummaryStrategy, models: summarizer(),
    }, {
        tokens: measureMessages(store.modelContext()) + OVERHEAD_TOKENS,
        capacity: 1_050_000,
        estimated: true,
        overheadTokens: OVERHEAD_TOKENS,
    }, new AbortController().signal);

    expect(outcome.outcome).toBe("compacted");
    const context = store.modelContext();
    expect(texts(context[0])).toContain(`User:\n${FIRST}`);
    expect(context.some((message) => texts(message).includes(SHORT))).toBe(true);
    expect(context.some((message) => texts(message).some((text) => text.includes(PASTE.slice(0, 200))))).toBe(false);
});

test("@core a large compacted span keeps the copies the other limits allow", async () => {
    const messages: ModelMessage[] = [];
    for (let turn = 0; turn < 100; turn += 1) {
        messages.push(user(`Turn ${turn}. ` + "U".repeat(3_000)), reply(`Reply ${turn}. ` + "R".repeat(1_000)));
    }
    const targetTokens = 100_000;
    expect(measureMessages(messages) / 4).toBeGreaterThan(20_000);

    const result = await fullSummaryStrategy.compact({
        messages, targetTokens, models: summarizer(),
    }, new AbortController().signal);
    const unbounded = selectHistory(messages, undefined, targetTokens, undefined, undefined, true);
    expect(texts(result.projection[0])).toEqual(texts(unbounded.message));
});
