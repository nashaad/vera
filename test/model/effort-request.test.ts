import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { mergedEffortLevels } from "../../src/model/effort-levels.ts";
import { MODEL_PRICES_SCHEMA_VERSION } from "../../src/model/price-list.ts";
import { createCustomAnthropicAdapter } from "../../src/providers/custom-anthropic.ts";
import { createCustomOpenAIAdapter } from "../../src/providers/custom-openai.ts";

type Providers = Record<string, Record<string, unknown>>;

interface Fixture {
    readonly cacheDir: string;
    readonly modelPricesPath: string;
}

async function withFixture<T>(
    providers: Providers,
    listing: { provider: string; models: readonly unknown[] } | undefined,
    run: (fixture: Fixture) => Promise<T>,
): Promise<T> {
    const root = mkdtempSync(join(tmpdir(), "vera-effort-request-"));
    try {
        const cacheDir = join(root, "cache");
        const modelPricesPath = join(root, "model-prices.json");
        if (listing !== undefined) {
            writeProviderCatalogSnapshot({
                schema_version: 2,
                provider: listing.provider,
                models: listing.models as never,
            }, { cacheDir });
        }
        writeFileSync(modelPricesPath, JSON.stringify({
            schema_version: MODEL_PRICES_SCHEMA_VERSION,
            fetched_at: "2099-01-01T00:00:00.000Z",
            details_version: 1,
            providers,
        }));
        return await run({ cacheDir, modelPricesPath });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

function recorder(bodies: Record<string, unknown>[], sse: string) {
    return async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(sse);
    };
}

const OPENAI_SSE = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n';

const ANTHROPIC_SSE = [
    `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { model: "m", usage: { input_tokens: 1 } } })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } })}\n\n`,
    `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
].join("");

const DEEPSEEK_FLASH = {
    reasoning_options: [
        { type: "toggle" },
        { type: "effort", values: ["low", "high", "max"] },
    ],
};

test("DeepSeek sends each listed effort, off as disabled thinking, and nothing for an unlisted effort", async () => {
    await withFixture({ deepseek: { "test-flash": DEEPSEEK_FLASH } }, undefined, async (fixture) => {
        const bodies: Record<string, unknown>[] = [];
        const adapter = createCustomOpenAIAdapter({
            provider: "deepseek",
            baseUrl: "https://deepseek.example.com/v1",
            requestLayers: ["thinking-object", "reasoning-content"],
            ...fixture,
            fetch: recorder(bodies, OPENAI_SSE),
        });
        for (const effort of ["low", "high", "max", "off", "medium"]) {
            await adapter.stream({
                model: "test-flash",
                reasoningEffort: effort as never,
                messages: [],
            }).result();
        }
        expect(bodies[0]).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "low" });
        expect(bodies[1]).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "high" });
        expect(bodies[2]).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "max" });
        expect(bodies[3]?.thinking).toEqual({ type: "disabled" });
        expect(bodies[3]).not.toHaveProperty("reasoning_effort");
        expect(bodies[4]).not.toHaveProperty("thinking");
        expect(bodies[4]).not.toHaveProperty("reasoning_effort");
    });
});

test("Cerebras sends a listed effort, and off only as its listed wire value", async () => {
    await withFixture({
        cerebras: {
            "test-reasoner": { reasoning_options: [{ type: "effort", values: ["none", "low", "high"] }] },
            "test-plain": { reasoning_options: [{ type: "effort", values: ["low", "high"] }] },
        },
    }, undefined, async (fixture) => {
        const bodies: Record<string, unknown>[] = [];
        const adapter = createCustomOpenAIAdapter({
            provider: "cerebras",
            baseUrl: "https://cerebras.example.com/v1",
            requestLayers: ["completion-token-field"],
            ...fixture,
            fetch: recorder(bodies, OPENAI_SSE),
        });
        for (const [model, effort] of [
            ["test-reasoner", "off"],
            ["test-reasoner", "low"],
            ["test-plain", "off"],
            ["test-plain", "low"],
        ] as const) {
            await adapter.stream({ model, reasoningEffort: effort, messages: [] }).result();
        }
        expect(bodies[0]).toMatchObject({ reasoning_effort: "none" });
        expect(bodies[1]).toMatchObject({ reasoning_effort: "low" });
        expect(bodies[2]).not.toHaveProperty("reasoning_effort");
        expect(bodies[3]).toMatchObject({ reasoning_effort: "low" });
    });
});

test("a toggle on a provider without the thinking-object layer gets no Off level", async () => {
    await withFixture({
        openrouter: {
            "test-toggle": {
                reasoning_options: [
                    { type: "toggle" },
                    { type: "effort", values: ["low", "high"] },
                ],
            },
        },
    }, undefined, async (fixture) => {
        const options = { cacheDir: fixture.cacheDir, modelPricesPath: fixture.modelPricesPath };
        expect(mergedEffortLevels("openrouter", "test-toggle", options)?.supportedEfforts)
            .toEqual(["low", "high"]);

        const bodies: Record<string, unknown>[] = [];
        const adapter = createCustomOpenAIAdapter({
            provider: "openrouter",
            baseUrl: "https://openrouter.example.com/v1",
            requestLayers: [],
            ...fixture,
            fetch: recorder(bodies, OPENAI_SSE),
        });
        await adapter.stream({ model: "test-toggle", reasoningEffort: "off", messages: [] }).result();
        expect(bodies[0]).not.toHaveProperty("reasoning_effort");
        expect(bodies[0]).not.toHaveProperty("thinking");
    });
});

test("stored reasoning_content renames earlier reasoning without the layer, and other models keep reasoning", async () => {
    await withFixture({
        openrouter: {
            "test-content": { reasoning_field: "reasoning_content" },
            "test-details": { reasoning_field: "reasoning_details" },
        },
    }, undefined, async (fixture) => {
        const bodies: Record<string, unknown>[] = [];
        const adapter = createCustomOpenAIAdapter({
            provider: "openrouter",
            baseUrl: "https://openrouter.example.com/v1",
            requestLayers: [],
            ...fixture,
            fetch: recorder(bodies, OPENAI_SSE),
        });
        const history = (model: string) => [{
            role: "assistant" as const,
            content: [{ type: "thinking" as const, text: "Think first." }],
            source: { provider: "openrouter", api: "openai-chat-completions", model },
            usage: {
                inputTokens: 0,
                outputTokens: 0,
                cachedInputTokens: 0,
                reasoningTokens: 0,
                totalTokens: 0,
            },
            stopReason: "tool_use" as const,
        }];
        await adapter.stream({ model: "test-content", messages: history("test-content") }).result();
        await adapter.stream({ model: "test-details", messages: history("test-details") }).result();
        const renamed = bodies[0]?.messages as Record<string, unknown>[];
        expect(renamed[0]).toMatchObject({ reasoning_content: "Think first." });
        expect(renamed[0]).not.toHaveProperty("reasoning");
        const kept = bodies[1]?.messages as Record<string, unknown>[];
        expect(kept[0]).toMatchObject({ reasoning: "Think first." });
        expect(kept[0]).not.toHaveProperty("reasoning_content");
    });
});

test("Anthropic adaptive thinking sends a listed effort, nothing for unlisted or off, and unknown levels as given", async () => {
    await withFixture({}, {
        provider: "test-anthropic",
        models: [{
            id: "test-listed",
            label: "Test Listed",
            levels_known: true,
            levels: [
                { id: "low", label: "Low" },
                { id: "high", label: "High" },
            ],
        }],
    }, async (fixture) => {
        const bodies: Record<string, unknown>[] = [];
        const adapter = createCustomAnthropicAdapter({
            provider: "test-anthropic",
            baseUrl: "https://anthropic.example.com/v1",
            adaptiveThinking: true,
            ...fixture,
            fetch: recorder(bodies, ANTHROPIC_SSE),
        });
        const cases = [
            ["test-listed", "high"],
            ["test-listed", "xhigh"],
            ["test-unlisted", "endpoint-specific"],
            ["test-unlisted", "off"],
            ["test-unlisted", "none"],
        ] as const;
        for (const [model, effort] of cases) {
            await adapter.stream({ model, reasoningEffort: effort, messages: [] }).result();
        }
        expect(bodies[0]).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });
        expect(bodies[1]?.output_config).toBeUndefined();
        expect(bodies[1]?.thinking).toBeUndefined();
        expect(bodies[2]).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "endpoint-specific" } });
        expect(bodies[3]?.output_config).toBeUndefined();
        expect(bodies[3]?.thinking).toBeUndefined();
        expect(bodies[4]?.output_config).toBeUndefined();
        expect(bodies[4]?.thinking).toBeUndefined();
    });
});
