import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compactSession } from "../../src/engine/compaction-scheduler.ts";
import { startsTurn, workingPrompt, type CompactionRequest } from "../../src/engine/compaction.ts";
import { buildModelRequest } from "../../src/engine/model-request.ts";
import { assembleAgedToolResults } from "../../src/engine/tool-result-history.ts";
import { emptyUsage, type ModelMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const history: ModelMessage = {
    role: "user",
    internal: true,
    content: [{ type: "text", text: "This session has been compacted.\n\nHistory of the crow." }],
};
const summary: ModelMessage = {
    role: "user",
    content: [{ type: "text", text: "Old summary" }],
};

test("compacted history is not a turn and is not wrapped", () => {
    expect(startsTurn(history)).toBe(false);
    expect(workingPrompt([history])).toBeUndefined();
    expect(startsTurn({ role: "user", content: [{ type: "text", text: "This session has been compacted. Please explain." }] })).toBe(true);
    const request = buildModelRequest({
        model: "test", maxTokens: 1000, messages: [history], tools: [],
        workspace: "/work", date: new Date(0),
        projectInstructions: { files: [], warnings: [] },
        signal: new AbortController().signal,
    });
    expect(request.messages).toEqual([history]);
});

test("history projection matches summary aging across consecutive requests", () => {
    const output = "crow ".repeat(5000);
    const result: ModelMessage = {
        role: "tool_result", toolCallId: "c", toolName: "bash",
        content: [{ type: "text", text: output }], isError: false,
    };
    const call: ModelMessage = {
        role: "assistant", content: [{ type: "tool_call", id: "c", name: "bash", input: {} }],
        source: { provider: "test", api: "test", model: "test" },
        usage: emptyUsage(), stopReason: "tool_use",
    };
    const user: ModelMessage = { role: "user", content: [{ type: "text", text: "crow" }] };
    const policy = { capacity: 1, ageAfterTurns: 1, budgetBytes: 100 };
    for (const suffix of [[], [user]]) {
        const project = (prefix: ModelMessage[]) => assembleAgedToolResults(
            [user, call, result, ...prefix, ...suffix].map((message) => ({ message })), policy, null,
        ).slice(0, 3);
        expect(project([history, summary])).toEqual(project([summary]));
        expect(project([history, summary])).toEqual(project([history, summary]));
    }
});

test("history does not reset active-turn trimming between requests", () => {
    const user: ModelMessage = { role: "user", content: [{ type: "text", text: "crow" }] };
    const call = (id: string): ModelMessage => ({
        role: "assistant", content: [{ type: "tool_call", id, name: "bash", input: {} }],
        source: { provider: "test", api: "test", model: "test" },
        usage: emptyUsage(), stopReason: "tool_use",
    });
    const result = (id: string): ModelMessage => ({
        role: "tool_result", toolCallId: id, toolName: "bash",
        content: [{ type: "text", text: "feathers ".repeat(3000) }], isError: false,
    });
    const base = [user, call("a"), result("a"), call("b"), result("b")];
    const policy = { capacity: 1000, budgetBytes: 100000 };
    for (const extra of [[], [call("c"), result("c")]]) {
        const original = assembleAgedToolResults([...base, ...extra].map((message) => ({ message })), policy, null);
        const withHistory = assembleAgedToolResults(
            [...base.slice(0, 3), history, ...base.slice(3), ...extra].map((message) => ({ message })), policy, null,
        );
        expect(withHistory.filter((message) => message !== history)).toEqual([...original]);
    }
});

test("scheduler identifies the exact carried prompt in its span", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-carry-index-"));
    try {
        const store = await SessionStore.create(join(directory, "session.jsonl"), {
            sessionId: "crow", cwd: directory,
        });
        const prompt: ModelMessage = { role: "user", content: [{ type: "text", text: "same prompt" }] };
        const answer: ModelMessage = {
            role: "assistant", content: [{ type: "text", text: "answer ".repeat(2000) }],
            source: { provider: "test", api: "test", model: "test" },
            usage: emptyUsage(), stopReason: "stop",
        };
        await store.appendMessage(prompt);
        await store.appendMessage(answer);
        await store.appendMessage(prompt);
        let request: CompactionRequest | undefined;
        const outcome = await compactSession({
            store, models: {}, retainedUserTurns: 0,
            strategy: { id: "test", models: [], compact: async (input) => {
                request = input;
                return { projection: [summary] };
            } },
        }, { tokens: 9000, capacity: 10000, estimated: true, overheadTokens: 0 },
        new AbortController().signal);
        expect(outcome.outcome).toBe("compacted");
        expect(request?.sessionLogPath).toBe(store.path);
        expect(request?.carriedMessageIndex).toBe(2);
        expect(request?.messages[request.carriedMessageIndex!]).toEqual(prompt);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
