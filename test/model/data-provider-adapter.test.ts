import { expect, test } from "bun:test";

import { ProviderFailureError } from "../../src/model/provider-failure.ts";
import { createConfiguredModelAdapter } from "../../src/providers/configured.ts";
import type { VeraConfig } from "../../src/config.ts";

test("Cerebras shipped data selects the completion layer and sends a listed off as none", async () => {
    let body: Record<string, unknown> | undefined;
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "cerebras",
        model: "qwen-3.8-27b",
        approval_mode: "ask",
    }, {
        env: { CEREBRAS_API_KEY: "cerebras-key" },
        fetch: async (_input, init) => {
            body = JSON.parse(String(init?.body));
            return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
        },
    });

    await adapter.stream({
        model: "qwen-3.8-27b",
        maxTokens: 100,
        reasoningEffort: "off",
        messages: [],
    }).result();
    expect(body).toMatchObject({
        max_completion_tokens: 100,
        reasoning_effort: "none",
    });
    expect(body).not.toHaveProperty("max_tokens");
});

test("Cerebras omits reasoning controls for models that do not accept them", async () => {
    let body: Record<string, unknown> | undefined;
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "cerebras",
        model: "llama-model",
        approval_mode: "ask",
    }, {
        env: { CEREBRAS_API_KEY: "cerebras-key" },
        fetch: async (_input, init) => {
            body = JSON.parse(String(init?.body));
            return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
        },
    });

    await adapter.stream({
        model: "llama-model",
        reasoningEffort: "medium",
        messages: [],
    }).result();

    expect(body).not.toHaveProperty("reasoning_effort");
});

test("DeepSeek shipped data selects the thinking and reasoning-content layers", async () => {
    let body: Record<string, unknown> | undefined;
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "deepseek",
        model: "deepseek-v4-flash",
        approval_mode: "ask",
    }, {
        env: { DEEPSEEK_API_KEY: "deepseek-key" },
        fetch: async (_input, init) => {
            body = JSON.parse(String(init?.body));
            return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
        },
    });

    await adapter.stream({
        model: "deepseek-v4-flash",
        reasoningEffort: "off",
        messages: [],
    }).result();
    expect(body).toMatchObject({ thinking: { type: "disabled" } });
    expect(body).not.toHaveProperty("reasoning_effort");
});

test("@core DeepSeek generic adapter sends native thinking for each listed effort", async () => {
    const bodies: Record<string, unknown>[] = [];
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "deepseek",
        model: "deepseek-v4-flash",
        approval_mode: "ask",
    }, {
        env: { DEEPSEEK_API_KEY: "deepseek-key" },
        imageSupport: () => false,
        fetch: async (_input, init) => {
            bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
            return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
        },
    });
    // DeepSeek lists low, high, max and a thinking toggle. Only the listed levels
    // and off reach the request; medium is not listed and sends nothing.
    const efforts = [
        { id: "low", thinking: "enabled", wire: "low" },
        { id: "high", thinking: "enabled", wire: "high" },
        { id: "max", thinking: "enabled", wire: "max" },
        { id: "off", thinking: "disabled", wire: undefined },
        { id: "medium", thinking: undefined, wire: undefined },
    ] as const;

    for (const effort of efforts) {
        const result = await adapter.stream({
            model: "deepseek-v4-flash",
            reasoningEffort: effort.id,
            messages: [],
        }).result();
        expect(result.stopReason).toBe("stop");
        const body = bodies.at(-1);
        expect(body).toMatchObject({ model: "deepseek-v4-flash" });
        if (effort.thinking === undefined) {
            expect(body).not.toHaveProperty("thinking");
        } else {
            expect(body).toMatchObject({ thinking: { type: effort.thinking } });
        }
        if (effort.wire === undefined) {
            expect(body).not.toHaveProperty("reasoning_effort");
        } else {
            expect(body).toHaveProperty("reasoning_effort", effort.wire);
        }
    }
    expect(bodies).toHaveLength(5);
});

test("DeepSeek shipped data streams native thinking, text, and tool calls", async () => {
    let request: Request | undefined;
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "deepseek",
        model: "deepseek-v4-pro",
        approval_mode: "ask",
    }, {
        env: { DEEPSEEK_API_KEY: "sk-deepseek-test" },
        fetch: async (input, init) => {
            request = new Request(String(input), init);
            const source = [
                'data: {"model":"deepseek-v4-pro","choices":[{"index":0,"delta":{"reasoning_content":"Think."},"finish_reason":null}]}',
                "",
                'data: {"model":"deepseek-v4-pro","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":"}}]},"finish_reason":null}]}',
                "",
                'data: {"model":"deepseek-v4-pro","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"README.md\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":9,"completion_tokens":4,"total_tokens":13}}',
                "",
                "data: [DONE]",
                "",
            ].join("\n");
            return new Response(source, {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });

    const result = await adapter.stream({
        model: "deepseek-v4-pro",
        reasoningEffort: "max",
        maxTokens: 1_000,
        messages: [{
            role: "user",
            content: [{ type: "text", text: "Read the file." }],
        }],
        tools: [{
            name: "read_file",
            description: "Read a file",
            inputSchema: {
                type: "object",
                properties: { path: { type: "string" } },
                required: ["path"],
            },
        }],
    }).result();

    expect(request?.url).toBe("https://api.deepseek.com/chat/completions");
    expect(request?.headers.get("authorization")).toBe(
        "Bearer sk-deepseek-test",
    );
    expect(await request?.json()).toMatchObject({
        model: "deepseek-v4-pro",
        stream: true,
        max_tokens: 1_000,
        thinking: { type: "enabled" },
        reasoning_effort: "max",
    });
    expect(result).toMatchObject({
        content: [
            { type: "thinking", text: "Think." },
            {
                type: "tool_call",
                id: "call_1",
                name: "read_file",
                input: { path: "README.md" },
            },
        ],
        source: {
            provider: "deepseek",
            api: "openai-chat-completions",
            model: "deepseek-v4-pro",
        },
        stopReason: "tool_use",
    });
});

test("DeepSeek shipped data sends prior thinking as reasoning_content", async () => {
    let body: Record<string, unknown> | undefined;
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "deepseek",
        model: "deepseek-v4-pro",
        approval_mode: "ask",
    }, {
        env: { DEEPSEEK_API_KEY: "sk-test" },
        fetch: async (_input, init) => {
            body = JSON.parse(String(init?.body));
            return new Response(
                'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\n'
                    + "data: [DONE]\n\n",
            );
        },
    });

    await adapter.stream({
        model: "deepseek-v4-pro",
        messages: [{
            role: "assistant",
            content: [{ type: "thinking", text: "Think first." }],
            source: {
                provider: "deepseek",
                api: "openai-chat-completions",
                model: "deepseek-v4-pro",
            },
            usage: {
                inputTokens: 0,
                outputTokens: 0,
                cachedInputTokens: 0,
                reasoningTokens: 0,
                totalTokens: 0,
            },
            stopReason: "tool_use",
        }],
    }).result();

    const messages = body?.messages as readonly Record<string, unknown>[];
    expect(messages[0]).toMatchObject({ reasoning_content: "Think first." });
    expect(messages[0]).not.toHaveProperty("reasoning");
});

test("DeepSeek shipped data turns an HTTP 401 into a terminal model error", async () => {
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "deepseek",
        model: "deepseek-v4-pro",
        approval_mode: "ask",
    }, {
        env: { DEEPSEEK_API_KEY: "bad" },
        fetch: async () => new Response('{"message":"invalid key"}', {
            status: 401,
        }),
    });

    const stream = adapter.stream({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    });
    const failures: unknown[] = [];
    for await (const event of stream) {
        if (event.type === "error" && event.error instanceof ProviderFailureError) {
            failures.push(event.error.failure);
        }
    }
    const result = await stream.result();

    expect(result.stopReason).toBe("error");
    // The general adapter names the provider by its id, not its label.
    expect(result.errorMessage).toContain("deepseek returned HTTP 401");
    expect(failures).toEqual([expect.objectContaining({
        kind: "authentication",
        statusCode: 401,
        providerMessage: "invalid key",
    })]);
});

test("DeepSeek shipped data tolerates a null usage field on a stream chunk", async () => {
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "deepseek",
        model: "deepseek-flash",
        approval_mode: "ask",
    }, {
        env: { DEEPSEEK_API_KEY: "sk-deepseek-test" },
        fetch: async () => {
            const source = [
                'data: {"model":"deepseek-flash","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}],"usage":null}',
                "",
                'data: {"model":"deepseek-flash","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":null}',
                "",
                "data: [DONE]",
                "",
            ].join("\n");
            return new Response(source, {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });

    const result = await adapter.stream({
        model: "deepseek-flash",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    }).result();

    expect(result.stopReason).toBe("stop");
    expect(result.content).toMatchObject([{ type: "text", text: "hi" }]);
});

test("DeepSeek shipped data reports cache hits and reasoning tokens in usage", async () => {
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "deepseek",
        model: "deepseek-v4-pro",
        approval_mode: "ask",
    }, {
        env: { DEEPSEEK_API_KEY: "sk-test" },
        fetch: async () => new Response([
            'data: {"model":"deepseek-v4-pro","choices":[{"index":0,"delta":{"content":"Aye."},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":30,"total_tokens":150,"prompt_cache_hit_tokens":96,"prompt_cache_miss_tokens":24,"completion_tokens_details":{"reasoning_tokens":12}}}',
            "",
            "data: [DONE]",
            "",
        ].join("\n"), { headers: { "content-type": "text/event-stream" } }),
    });

    const result = await adapter.stream({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: [{ type: "text", text: "Count the doubloons." }] }],
    }).result();

    expect(result.usage).toMatchObject({
        inputTokens: 120,
        cachedInputTokens: 96,
        reasoningTokens: 12,
        outputTokens: 30,
    });
    expect(result.usage.cacheWriteInputTokens).toBeUndefined();
});

test("Cerebras shipped data streams reasoning, text, and tool calls", async () => {
    let request: Request | undefined;
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "cerebras",
        model: "gpt-oss-120b",
        approval_mode: "ask",
    }, {
        env: { CEREBRAS_API_KEY: "csk-test" },
        fetch: async (input, init) => {
            request = new Request(String(input), init);
            const source = [
                'data: {"model":"gpt-oss-120b","choices":[{"index":0,"delta":{"reasoning":"Think."},"finish_reason":null}]}',
                "",
                'data: {"model":"gpt-oss-120b","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":"}}]},"finish_reason":null}]}',
                "",
                'data: {"model":"gpt-oss-120b","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"README.md\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":9,"completion_tokens":4,"total_tokens":13}}',
                "",
                "data: [DONE]",
                "",
            ].join("\n");
            return new Response(source, {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });

    const result = await adapter.stream({
        model: "gpt-oss-120b",
        reasoningEffort: "medium",
        maxTokens: 1_000,
        messages: [{
            role: "user",
            content: [{ type: "text", text: "Read the file." }],
        }],
        tools: [{
            name: "read_file",
            description: "Read a file",
            inputSchema: {
                type: "object",
                properties: { path: { type: "string" } },
                required: ["path"],
            },
        }],
    }).result();

    expect(request?.url).toBe("https://api.cerebras.ai/v1/chat/completions");
    expect(request?.headers.get("authorization")).toBe("Bearer csk-test");
    expect(await request?.json()).toMatchObject({
        model: "gpt-oss-120b",
        stream: true,
        max_completion_tokens: 1_000,
        reasoning_effort: "medium",
    });
    expect(result).toMatchObject({
        content: [
            { type: "thinking", text: "Think." },
            {
                type: "tool_call",
                id: "call_1",
                name: "read_file",
                input: { path: "README.md" },
            },
        ],
        source: {
            provider: "cerebras",
            api: "openai-chat-completions",
            model: "gpt-oss-120b",
        },
        stopReason: "tool_use",
    });
});

test("Cerebras shipped data turns an HTTP 401 into a terminal model error", async () => {
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "cerebras",
        model: "gpt-oss-120b",
        approval_mode: "ask",
    }, {
        env: { CEREBRAS_API_KEY: "bad" },
        fetch: async () => new Response('{"message":"invalid key"}', {
            status: 401,
        }),
    });

    const result = await adapter.stream({
        model: "gpt-oss-120b",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    }).result();

    expect(result.stopReason).toBe("error");
    // The general adapter names the provider by its id, not its label.
    expect(result.errorMessage).toContain("cerebras returned HTTP 401");
});

test("Cerebras sends a listed effort, and nothing for off on a model that does not list it", async () => {
    const bodies: Record<string, unknown>[] = [];
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "cerebras",
        model: "gpt-oss-120b",
        approval_mode: "ask",
    }, {
        env: { CEREBRAS_API_KEY: "csk-test" },
        fetch: async (_input, init) => {
            bodies.push(JSON.parse(String(init?.body)));
            return new Response(
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
            );
        },
    });

    await adapter.stream({
        model: "gpt-oss-120b",
        reasoningEffort: "medium",
        messages: [],
    }).result();
    await adapter.stream({
        model: "gpt-oss-120b",
        reasoningEffort: "off",
        messages: [],
    }).result();

    expect(bodies[0]).toMatchObject({ reasoning_effort: "medium" });
    expect(bodies[1]).not.toHaveProperty("reasoning_effort");
});

test("malformed Cerebras shipped stream data names the provider id in the terminal error", async () => {
    const adapter = createConfiguredModelAdapter({
        schema_version: 1,
        provider: "cerebras",
        model: "gpt-oss-120b",
        approval_mode: "ask",
    }, {
        env: { CEREBRAS_API_KEY: "csk-test" },
        fetch: async () => new Response("data: null\n\n"),
    });

    const result = await adapter.stream({
        model: "gpt-oss-120b",
        messages: [],
    }).result();

    expect(result.stopReason).toBe("error");
    // The general adapter names the provider by its id, not its label.
    expect(result.errorMessage).toContain(
        "cerebras returned an invalid stream chunk",
    );
});

test("a configured Cerebras endpoint is where the shipped adapter sends the chat request", async () => {
    let request: Request | undefined;
    const config = {
        schema_version: 1,
        provider: "cerebras",
        model: "gpt-oss-120b",
        approval_mode: "ask",
        provider_endpoints: { cerebras: "https://eu.cerebras.example/v1" },
    } as unknown as VeraConfig;
    const adapter = createConfiguredModelAdapter(config, {
        env: { CEREBRAS_API_KEY: "csk-test" },
        fetch: async (input, init) => {
            request = new Request(String(input), init);
            return new Response("data: [DONE]\n\n", {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });

    await adapter.stream({
        model: "gpt-oss-120b",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    }).result();

    expect(request?.url)
        .toBe("https://eu.cerebras.example/v1/chat/completions");
});
