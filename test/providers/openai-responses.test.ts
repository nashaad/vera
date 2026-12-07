import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    createOpenAIResponsesAdapter,
    OpenAIResponsesAdapter,
    type OpenAIResponsesRequest,
    type SendOpenAIResponsesResponse,
} from "../../src/providers/openai-responses.ts";
import type {
    OpenAICodexStreamEvent,
} from "../../src/providers/openai-codex-wire.ts";
import { ProviderFailureError } from "../../src/model/provider-failure.ts";
import type { ModelStreamEvent } from "../../src/model/types.ts";

describe("OpenAI Responses adapter", () => {
    test("builds a Responses request with tools, cache key and output cap", async () => {
        const requests: OpenAIResponsesRequest[] = [];
        const adapter = new OpenAIResponsesAdapter("openai", async (request) => {
            requests.push(request);
            return events([{ type: "response.completed", response: {} }]);
        });

        await adapter.stream({
            model: "gpt-5.4-nano",
            systemPrompt: "Be brief.",
            maxTokens: 256,
            cacheKey: "session-1",
            messages: [{
                role: "user",
                content: [{ type: "text", text: "Hi" }],
            }],
            tools: [{
                name: "add",
                description: "Add two numbers.",
                inputSchema: {
                    type: "object",
                    properties: {
                        a: { type: "number" },
                        b: { type: "number" },
                    },
                },
            }],
        }).result();

        expect(requests[0]).toMatchObject({
            model: "gpt-5.4-nano",
            instructions: "Be brief.",
            input: [{
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: "Hi" }],
            }],
            tools: [{
                type: "function",
                name: "add",
                description: "Add two numbers.",
            }],
            tool_choice: "auto",
            parallel_tool_calls: true,
            reasoning: { summary: "auto" },
            store: false,
            stream: true,
            include: ["reasoning.encrypted_content"],
            prompt_cache_key: "session-1",
            max_output_tokens: 256,
        });
        expect(requests[0]?.reasoning.effort).toBeUndefined();
    });

    test("@core removes top-level schema combinators and keeps nested ones", async () => {
        const requests: OpenAIResponsesRequest[] = [];
        const adapter = new OpenAIResponsesAdapter("openai", async (request) => {
            requests.push(request);
            return events([{ type: "response.completed", response: {} }]);
        });

        await adapter.stream({
            model: "gpt-4o-mini",
            messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
            tools: [
                {
                    name: "combined",
                    description: "Top-level combinator.",
                    inputSchema: {
                        type: "object",
                        properties: { ref: { type: "string" } },
                        required: ["ref"],
                        anyOf: [{ required: ["ref"] }],
                    },
                },
                {
                    name: "nested",
                    description: "Nested combinator.",
                    inputSchema: {
                        type: "object",
                        properties: {
                            value: { anyOf: [{ type: "string" }, { type: "number" }] },
                        },
                    },
                },
                {
                    name: "plain",
                    description: "No combinator.",
                    inputSchema: {
                        type: "object",
                        properties: { a: { type: "number" } },
                    },
                },
            ],
        }).result();

        expect(requests[0]?.tools).toEqual([
            {
                type: "function",
                name: "combined",
                description: "Top-level combinator.",
                parameters: {
                    type: "object",
                    properties: { ref: { type: "string" } },
                    required: ["ref"],
                },
            },
            {
                type: "function",
                name: "nested",
                description: "Nested combinator.",
                parameters: {
                    type: "object",
                    properties: {
                        value: { anyOf: [{ type: "string" }, { type: "number" }] },
                    },
                },
            },
            {
                type: "function",
                name: "plain",
                description: "No combinator.",
                parameters: {
                    type: "object",
                    properties: { a: { type: "number" } },
                },
            },
        ]);
    });

    test("streams text and maps cached and reasoning tokens", async () => {
        const adapter = new OpenAIResponsesAdapter("openai", async () => events([
            {
                type: "response.output_item.added",
                output_index: 0,
                item: { type: "message" },
            },
            {
                type: "response.output_text.delta",
                output_index: 0,
                delta: "rea",
            },
            {
                type: "response.output_text.delta",
                output_index: 0,
                delta: "dy",
            },
            {
                type: "response.output_item.done",
                output_index: 0,
                item: {
                    type: "message",
                    content: [{ type: "output_text", text: "ready" }],
                },
            },
            {
                type: "response.completed",
                response: {
                    usage: {
                        input_tokens: 13,
                        output_tokens: 4,
                        total_tokens: 17,
                        input_tokens_details: { cached_tokens: 2 },
                        output_tokens_details: { reasoning_tokens: 1 },
                    },
                },
            },
        ]));
        const stream = adapter.stream({
            model: "gpt-5.4-nano",
            messages: [{ role: "user", content: [{ type: "text", text: "Say ready." }] }],
        });
        const observed: ModelStreamEvent[] = [];
        for await (const event of stream) {
            observed.push(event);
        }
        const message = await stream.result();

        expect(observed.map((event) => event.type)).toEqual([
            "start",
            "text_start",
            "text_delta",
            "text_delta",
            "text_end",
            "done",
        ]);
        expect(message.stopReason).toBe("stop");
        expect(message.content).toEqual([{ type: "text", text: "ready" }]);
        expect(message.usage).toEqual({
            inputTokens: 13,
            outputTokens: 4,
            cachedInputTokens: 2,
            reasoningTokens: 1,
            totalTokens: 17,
        });
    });

    test("streams a tool call and stops for tool use", async () => {
        const adapter = new OpenAIResponsesAdapter("openai", async () => events([
            {
                type: "response.output_item.added",
                output_index: 0,
                item: {
                    type: "function_call",
                    call_id: "call-1",
                    name: "add",
                },
            },
            {
                type: "response.function_call_arguments.delta",
                output_index: 0,
                delta: '{"a":2,',
            },
            {
                type: "response.function_call_arguments.delta",
                output_index: 0,
                delta: '"b":3}',
            },
            {
                type: "response.output_item.done",
                output_index: 0,
                item: {
                    type: "function_call",
                    call_id: "call-1",
                    name: "add",
                    arguments: '{"a":2,"b":3}',
                },
            },
            { type: "response.completed", response: {} },
        ]));
        const stream = adapter.stream({
            model: "gpt-5.4-nano",
            messages: [{ role: "user", content: [{ type: "text", text: "Add 2 and 3." }] }],
            tools: [{
                name: "add",
                description: "Add two numbers.",
                inputSchema: { type: "object" },
            }],
        });
        const observed: ModelStreamEvent[] = [];
        for await (const event of stream) {
            observed.push(event);
        }
        const message = await stream.result();

        expect(observed.map((event) => event.type)).toEqual([
            "start",
            "tool_call_start",
            "tool_call_delta",
            "tool_call_delta",
            "tool_call_end",
            "done",
        ]);
        expect(message.stopReason).toBe("tool_use");
        expect(message.content).toEqual([{
            type: "tool_call",
            id: "call-1",
            name: "add",
            input: { a: 2, b: 3 },
        }]);
    });

    test("posts the request to the provider's Responses endpoint", async () => {
        let sent: Request | undefined;
        const adapter = createOpenAIResponsesAdapter({
            provider: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "test-key",
            fetch: async (input, init) => {
                sent = new Request(String(input), init);
                return new Response(
                    'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"message"}}\n\n'
                    + 'data: {"type":"response.output_text.delta","output_index":0,"delta":"ok"}\n\n'
                    + 'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","content":[{"type":"output_text","text":"ok"}]}}\n\n'
                    + 'data: {"type":"response.completed","response":{}}\n\n'
                    + "data: [DONE]\n\n",
                );
            },
        });

        const message = await adapter.stream({
            model: "gpt-5.4-nano",
            messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        }).result();

        expect(sent?.url).toBe("https://api.openai.com/v1/responses");
        expect(sent?.method).toBe("POST");
        expect(sent?.headers.get("authorization")).toBe("Bearer test-key");
        expect(sent?.headers.get("accept")).toBe("text/event-stream");
        const body = await sent!.json() as Record<string, unknown>;
        expect(body.model).toBe("gpt-5.4-nano");
        expect(body.stream).toBe(true);
        expect(body.store).toBe(false);
        expect(message.content).toEqual([{ type: "text", text: "ok" }]);
    });

    test("classifies an HTTP failure without retrying it", async () => {
        let attempts = 0;
        const adapter = createOpenAIResponsesAdapter({
            provider: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "test-key",
            fetch: async () => {
                attempts += 1;
                return new Response("denied", { status: 401 });
            },
        });
        const stream = adapter.stream({
            model: "gpt-5.4-nano",
            messages: [],
        });
        const observed: ModelStreamEvent[] = [];
        for await (const event of stream) {
            observed.push(event);
        }

        const error = observed.at(-1);
        expect(error?.type).toBe("error");
        if (error?.type === "error") {
            expect(error.error).toBeInstanceOf(ProviderFailureError);
            expect(error.error).toMatchObject({
                failure: {
                    kind: "authentication",
                    resolution: "user_action",
                    statusCode: 401,
                },
            });
        }
        expect(attempts).toBe(1);
        expect((await stream.result()).stopReason).toBe("error");
    });

    test("maps the off level to the API's none effort", async () => {
        const cacheDir = mkdtempSync(join(tmpdir(), "vera-catalog-"));
        writeFileSync(
            join(cacheDir, "openai.json"),
            JSON.stringify({
                schema_version: 2,
                provider: "openai",
                models: [{
                    id: "gpt-5.4-nano",
                    label: "GPT-5.4 nano",
                    levels: [
                        { id: "off", label: "Off", wire: "none" },
                        { id: "low", label: "Low" },
                        { id: "medium", label: "Medium" },
                        { id: "high", label: "High" },
                        { id: "xhigh", label: "Extra high" },
                    ],
                }],
            }),
        );
        const requests: OpenAIResponsesRequest[] = [];
        const adapter = new OpenAIResponsesAdapter("openai", async (request) => {
            requests.push(request);
            return events([{ type: "response.completed", response: {} }]);
        }, cacheDir);

        await adapter.stream({
            model: "gpt-5.4-nano",
            reasoningEffort: "off",
            messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        }).result();

        expect(requests[0]?.reasoning).toEqual({
            effort: "none",
            summary: "auto",
        });
    });

    test("a model with no levels sends no effort and the same reasoning fields", async () => {
        const requests: OpenAIResponsesRequest[] = [];
        const adapter = new OpenAIResponsesAdapter("openai", async (request) => {
            requests.push(request);
            return events([{ type: "response.completed", response: {} }]);
        });

        await adapter.stream({
            model: "gpt-4o",
            maxTokens: 64,
            cacheKey: "session-2",
            messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        }).result();

        expect(requests[0]).toMatchObject({
            model: "gpt-4o",
            reasoning: { summary: "auto" },
            include: ["reasoning.encrypted_content"],
            tool_choice: "auto",
            parallel_tool_calls: true,
            prompt_cache_key: "session-2",
            max_output_tokens: 64,
        });
        expect(requests[0]?.reasoning.effort).toBeUndefined();
    });

    test("an aborted request stops without classifying the abort as a failure", async () => {
        const controller = new AbortController();
        controller.abort(new Error("cancelled"));
        const adapter = new OpenAIResponsesAdapter("openai", async () =>
            events([{ type: "response.completed", response: {} }])
        );

        const last = await finalEvent(adapter.stream({
            model: "gpt-4o",
            messages: [],
            signal: controller.signal,
        }));

        expect(last).toMatchObject({
            type: "error",
            message: { stopReason: "aborted" },
        });
        if (last?.type === "error") {
            expect(last.error.message).toBe("cancelled");
        }
    });

    test("a 429 without a quota code is retryable", async () => {
        const adapter = createOpenAIResponsesAdapter({
            provider: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "test-key",
            fetch: async () => new Response("slow down", { status: 429 }),
        });

        const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

        expect(last).toMatchObject({
            type: "error",
            error: {
                failure: {
                    kind: "rate_limit",
                    resolution: "retry",
                    statusCode: 429,
                },
            },
        });
    });

    test("a 5xx is a retryable server failure", async () => {
        const adapter = createOpenAIResponsesAdapter({
            provider: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "test-key",
            fetch: async () => new Response("down", { status: 503 }),
        });

        const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

        expect(last).toMatchObject({
            type: "error",
            error: {
                failure: {
                    kind: "server",
                    resolution: "retry",
                    statusCode: 503,
                },
            },
        });
    });

    test("an insufficient quota 429 needs the user to act", async () => {
        const adapter = createOpenAIResponsesAdapter({
            provider: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "test-key",
            fetch: async () => new Response(JSON.stringify({
                error: {
                    message: "You exceeded your current quota",
                    type: "insufficient_quota",
                    code: "insufficient_quota",
                },
            }), { status: 429 }),
        });

        const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

        expect(last).toMatchObject({
            type: "error",
            error: {
                failure: {
                    kind: "payment_required",
                    resolution: "user_action",
                    statusCode: 429,
                    providerErrorType: "insufficient_quota",
                    providerCode: "insufficient_quota",
                    providerMessage: "You exceeded your current quota",
                },
            },
        });
    });

    test("a network TypeError is a retryable connection failure", async () => {
        const adapter = new OpenAIResponsesAdapter("openai", async () => {
            throw new TypeError("fetch failed");
        });

        const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

        expect(last).toMatchObject({
            type: "error",
            error: {
                failure: {
                    kind: "connection",
                    resolution: "retry",
                },
            },
        });
    });

    test("a long error body is capped", async () => {
        const adapter = createOpenAIResponsesAdapter({
            provider: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "test-key",
            fetch: async () => new Response("x".repeat(10_000), { status: 500 }),
        });

        const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

        if (last?.type !== "error") throw new Error("expected an error event");
        expect(last.error.message.length).toBeLessThanOrEqual(
            "OpenAI returned HTTP 500: ".length + 4_096,
        );
        expect(last.error.message).not.toContain("x".repeat(4_097));
    });

    test("a structured error body is sanitized before it reaches the failure", async () => {
        const adapter = createOpenAIResponsesAdapter({
            provider: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "test-key",
            fetch: async () => new Response(JSON.stringify({
                error: {
                    message: "bad key sk-abcdefghijklmnop",
                    type: "invalid_request_error",
                },
            }), { status: 500 }),
        });

        const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

        expect(last).toMatchObject({
            type: "error",
            error: { failure: { providerMessage: "bad key [REDACTED_API_KEY]" } },
        });
    });

    for (const event of [
        { type: "response.failed", response: {} },
        { type: "error" },
    ] as const) {
        test(`a ${event.type} event names OpenAI`, async () => {
            const adapter = new OpenAIResponsesAdapter("openai", async () => events([event]));

            const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

            expect(last).toMatchObject({
                type: "error",
                message: { errorMessage: "OpenAI stream failed" },
            });
        });
    }

    test("an incomplete tool call names OpenAI", async () => {
        const adapter = new OpenAIResponsesAdapter("openai", async () => events([
            {
                type: "response.output_item.added",
                output_index: 0,
                item: {
                    type: "function_call",
                    call_id: "call-1",
                    name: "read",
                },
            },
            {
                type: "response.incomplete",
                response: { incomplete_details: { reason: "content_filter" } },
            },
        ]));

        const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

        expect(last).toMatchObject({
            type: "error",
            message: {
                errorMessage: "OpenAI returned incomplete tool call at index 0",
            },
        });
    });

    test("a stream that ends without completion names OpenAI and retries", async () => {
        const adapter = new OpenAIResponsesAdapter("openai", async () => events([]));

        const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

        expect(last).toMatchObject({
            type: "error",
            error: {
                failure: {
                    kind: "connection",
                    resolution: "retry",
                    message: "OpenAI stream ended without response.completed",
                },
            },
        });
    });

    test("a reasoning-only stop is retried without showing an empty answer", async () => {
        const adapter = new OpenAIResponsesAdapter("openai", async () => events([
            { type: "response.output_item.added", output_index: 0, item: { type: "reasoning" } },
            {
                type: "response.reasoning_summary_text.delta",
                output_index: 0,
                delta: "Thinking only.",
            },
            {
                type: "response.output_item.done",
                output_index: 0,
                item: { type: "reasoning", id: "reasoning-1" },
            },
            { type: "response.completed", response: {} },
        ]));

        const last = await finalEvent(adapter.stream({ model: "gpt-5.4-nano", messages: [] }));

        expect(last).toMatchObject({
            type: "error",
            error: {
                failure: {
                    kind: "unknown",
                    resolution: "retry",
                    message: "OpenAI returned no visible response or structured tool call",
                },
            },
        });
    });
});

async function finalEvent(
    stream: ReturnType<OpenAIResponsesAdapter["stream"]>,
): Promise<ModelStreamEvent | undefined> {
    let last: ModelStreamEvent | undefined;
    for await (const event of stream) {
        last = event;
    }
    return last;
}

async function* events(
    values: readonly OpenAICodexStreamEvent[],
): AsyncIterable<OpenAICodexStreamEvent> {
    for (const value of values) {
        yield value;
    }
}
