import { describe, expect, test } from "bun:test";

import { transformMessages } from "../../src/model/transform.ts";
import { emptyUsage, type ModelMessage } from "../../src/model/types.ts";

describe("transformMessages", () => {
    test("prepares a provider-safe replay without changing stored messages", () => {
        const messages: ModelMessage[] = [
            {
                role: "assistant",
                content: [
                    { type: "thinking", text: "private reasoning", signature: "sig" },
                    {
                        type: "tool_call",
                        id: "call:unsafe",
                        name: "read",
                        input: { path: "README.md" },
                        signature: "tool-sig",
                    },
                ],
                source: { provider: "anthropic", api: "messages", model: "claude" },
                usage: emptyUsage(),
                stopReason: "tool_use",
            },
            {
                role: "tool_result",
                toolCallId: "call:unsafe",
                toolName: "read",
                content: [{ type: "text", text: "hello" }],
                isError: false,
            },
        ];
        const storedSnapshot = structuredClone(messages);

        const transformed = transformMessages(messages, {
            target: { provider: "openrouter", api: "openrouter-chat", model: "gpt" },
            normalizeToolCallId: (id) => id.replace(":", "_"),
        });

        expect(transformed[0]?.role).toBe("assistant");
        expect(transformed[0]?.content).toEqual([
            { type: "text", text: "private reasoning" },
            {
                type: "tool_call",
                id: "call_unsafe",
                name: "read",
                input: { path: "README.md" },
            },
        ]);
        expect(transformed[1]).toEqual({
            role: "tool_result",
            toolCallId: "call_unsafe",
            toolName: "read",
            content: [{ type: "text", text: "hello" }],
            isError: false,
        });
        expect(messages).toEqual(storedSnapshot);
    });

    test("adds an explicit error result for an orphaned tool call", () => {
        const transformed = transformMessages(
            [
                {
                    role: "assistant",
                    content: [
                        {
                            type: "tool_call",
                            id: "call_1",
                            name: "bash",
                            input: { command: "pwd" },
                        },
                    ],
                    source: { provider: "openrouter", api: "chat", model: "test" },
                    usage: emptyUsage(),
                    stopReason: "tool_use",
                },
            ],
            {
                target: { provider: "openrouter", api: "chat", model: "next" },
            },
        );

        expect(transformed[1]).toEqual({
            role: "tool_result",
            toolCallId: "call_1",
            toolName: "bash",
            content: [{ type: "text", text: "Tool call did not receive a result." }],
            isError: true,
        });
    });

    test("places missing results around a saved call in call order", () => {
        const messages: ModelMessage[] = [{
            role: "assistant",
            content: ["first", "middle", "last"].map((id) => ({
                type: "tool_call" as const, id, name: "read", input: {},
            })),
            source: { provider: "faux", api: "chat", model: "test" },
            usage: emptyUsage(), stopReason: "tool_use",
        }, {
            role: "tool_result", toolCallId: "middle", toolName: "read",
            content: [{ type: "text", text: "deck" }], isError: false,
        }];
        const projected = transformMessages(messages, {
            target: { provider: "faux", api: "chat", model: "test" },
            normalizeToolCallId: (id) => `normalized_${id}`,
        });
        const results = projected.filter((message) => message.role === "tool_result");
        expect(results.map((result) => result.toolCallId)).toEqual([
            "normalized_first", "normalized_middle", "normalized_last",
        ]);
        expect(results.map((result) => result.isError)).toEqual([true, false, true]);
        expect(results[1]?.content).toEqual([{ type: "text", text: "deck" }]);
    });

    test("removes tool results belonging to a failed assistant message", () => {
        const transformed = transformMessages(
            [
                {
                    role: "assistant",
                    content: [
                        {
                            type: "tool_call",
                            id: "call_1",
                            name: "bash",
                            input: { command: "pwd" },
                        },
                    ],
                    source: { provider: "openrouter", api: "chat", model: "test" },
                    usage: emptyUsage(),
                    stopReason: "error",
                },
                {
                    role: "tool_result",
                    toolCallId: "call_1",
                    toolName: "bash",
                    content: [{ type: "text", text: "partial" }],
                    isError: true,
                },
            ],
            {
                target: { provider: "openrouter", api: "chat", model: "next" },
            },
        );

        expect(transformed).toEqual([]);
    });

    test("keeps both calls when their ids collide after normalization", () => {
        const transformed = transformMessages([
            assistantToolCall("call:a"), toolResult("call:a", "first"),
            assistantToolCall("call/a"), toolResult("call/a", "second"),
        ], {
            target,
            normalizeToolCallId: (id) => id.replace(/[^a-z]/g, "_"),
        });
        expect(callsAndResults(transformed)).toEqual([
            "call call_a", "result call_a first",
            "call call_a_2", "result call_a_2 second",
        ]);
    });

    test("gives a repeated id a new name and keeps each result with its own call", () => {
        const messages = [
            assistantToolCall("call_0"), toolResult("call_0", "first"),
            assistantToolCall("call_0"), toolResult("call_0", "second"),
            assistantToolCall("call_0"), toolResult("call_0", "third"),
        ];
        const stored = structuredClone(messages);
        expect(callsAndResults(transformMessages(messages, { target }))).toEqual([
            "call call_0", "result call_0 first",
            "call call_0_2", "result call_0_2 second",
            "call call_0_3", "result call_0_3 third",
        ]);
        expect(messages).toEqual(stored);
    });

    test("matches results in call order when one message repeats an id", () => {
        const messages = [
            assistantToolCall("same", "same"), toolResult("same", "first"), toolResult("same", "second"),
        ];
        expect(callsAndResults(transformMessages(messages, { target }))).toEqual([
            "call same", "call same_2", "result same first", "result same_2 second",
        ]);
    });

    test("fills in only the unanswered call when an id repeats", () => {
        const messages = [
            assistantToolCall("same"), toolResult("same", "first"), assistantToolCall("same"),
        ];
        expect(callsAndResults(transformMessages(messages, { target }))).toEqual([
            "call same", "result same first",
            "call same_2", "result same_2 Tool call did not receive a result.",
        ]);
    });

    test("a failed message drops only its own result when its id is used again", () => {
        const failed = { ...assistantToolCall("same"), stopReason: "aborted" } as ModelMessage;
        const messages = [
            assistantToolCall("same"), toolResult("same", "first"),
            failed, toolResult("same", "partial"),
            assistantToolCall("same"), toolResult("same", "last"),
        ];
        expect(callsAndResults(transformMessages(messages, { target }))).toEqual([
            "call same", "result same first", "call same_2", "result same_2 last",
        ]);
    });

    test("a new name never takes an id the provider used itself", () => {
        const messages = [
            assistantToolCall("same"), assistantToolCall("same_2"), assistantToolCall("same"),
        ];
        const calls = callsAndResults(transformMessages(messages, { target }))
            .filter((line) => line.startsWith("call "));
        expect(calls).toEqual(["call same", "call same_2", "call same_3"]);
    });

    test("a long repeated id stays within the provider limit", () => {
        const id = "x".repeat(64);
        const calls = callsAndResults(transformMessages([assistantToolCall(id), assistantToolCall(id)], { target }))
            .filter((line) => line.startsWith("call "));
        expect(calls).toEqual([`call ${id}`, `call ${"x".repeat(62)}_2`]);
    });

    test("earlier messages are sent unchanged as the history grows", () => {
        const history = [
            assistantToolCall("same"), toolResult("same", "first"),
            assistantToolCall("same"), toolResult("same", "second"),
            assistantToolCall("same_2"), toolResult("same_2", "third"),
            assistantToolCall("same"), toolResult("same", "fourth"),
        ];
        const complete = transformMessages(history, { target });
        for (let length = 2; length <= history.length; length += 2) {
            expect(transformMessages(history.slice(0, length), { target })).toEqual(complete.slice(0, length));
        }
    });
});

const target = { provider: "openrouter", api: "chat", model: "test" };

function callsAndResults(messages: ReturnType<typeof transformMessages>): string[] {
    return messages.flatMap((message) => {
        if (message.role === "tool_result") {
            const block = message.content[0];
            return [`result ${message.toolCallId} ${block?.type === "text" ? block.text : ""}`];
        }
        if (message.role !== "assistant") return [];
        return message.content.flatMap((block) => block.type === "tool_call" ? [`call ${block.id}`] : []);
    });
}

function toolResult(toolCallId: string, text: string): ModelMessage {
    return { role: "tool_result", toolCallId, toolName: "read", content: [{ type: "text", text }], isError: false };
}

function assistantToolCall(...ids: string[]): ModelMessage {
    return {
        role: "assistant",
        content: ids.map((id) => ({ type: "tool_call" as const, id, name: "read", input: { path: "README.md" } })),
        source: { provider: "other", api: "chat", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}
