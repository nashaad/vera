import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    DEFAULT_MODEL_PRICES_URL,
    listedPricing,
    MODEL_PRICES_FRESHNESS_MS,
    MODEL_PRICES_SCHEMA_VERSION,
    modelPricesCachePath,
    readModelDetails,
    readModelPriceCache,
    reduceModelPriceList,
    refreshModelPrices,
    SHIPPED_MODEL_DETAILS_PATH,
    writeModelPriceCache,
} from "../../src/model/price-list.ts";
import { MAX_MODEL_DOCUMENT_BYTES, projectModelDetails } from "../../src/model/model-details.ts";
import {
    parseProviderDefinition,
    providerDefinition,
    shippedModelSources,
} from "../../src/providers/definitions.ts";
import { storedModelSources } from "../../src/providers/configured-definition.ts";

const URL_UNDER_TEST = "https://prices.test/api.json";
const DAY_MS = MODEL_PRICES_FRESHNESS_MS;
const BASE_MS = Date.parse("2100-01-01T00:00:00Z");

function body(): unknown {
    return {
        anthropic: {
            id: "anthropic",
            models: {
                "claude-haiku-5-5": { cost: { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 } },
                "claude-broken": { cost: { input: -1, output: 5 } },
            },
        },
        openai: {
            models: {
                "gpt-tiered": {
                    cost: {
                        input: 2,
                        output: 10,
                        tiers: [
                            { input: 4, output: 20, tier: { type: "context", size: 100_000 } },
                            { input: 6, output: 30, tier: { type: "context", size: 200_000 } },
                            { input: 9, output: 40, tier: { type: "context", size: -5 } },
                            { input: 9, output: 40, tier: { type: "other", size: 300_000 } },
                        ],
                    },
                },
                "gpt-bad-cache": { cost: { input: 1, output: 2, cache_read: "free", cache_write: -3 } },
            },
        },
        custom: { models: { "private-model": { cost: { input: 0, output: 0 } } } },
    };
}

function detailedBody(): unknown {
    return {
        openai: {
            models: {
                "gpt-detail": {
                    name: "  Detail\u0000 Model  ",
                    reasoning_options: [
                        { type: "effort", values: ["low", "medium", "high"] },
                        { type: "toggle" },
                    ],
                    limit: { context: 64_000, input: 50_000, output: 8_000 },
                    modalities: { input: ["text", "image"] },
                    cost: {
                        input: 2,
                        output: 10,
                        cache_read: 0.5,
                        cache_write: 1,
                        tiers: [{ input: 4, output: 20, tier: { type: "context", size: 32_000 } }],
                    },
                },
                "gpt-detail-only": {
                    limit: { context: 128_000 },
                    modalities: { input: ["text"] },
                },
                "gpt-bad-details": {
                    reasoning_options: [{ type: "budget_tokens" }],
                    limit: { context: -1 },
                    modalities: { input: [] },
                    cost: { input: 1, output: 2 },
                },
            },
        },
    };
}

function tempPath(): string {
    return join(mkdtempSync(join(tmpdir(), "vera-prices-")), "model-prices.json");
}

function shippedPath(value: unknown): string {
    const path = join(mkdtempSync(join(tmpdir(), "vera-shipped-")), "models.json");
    writeFileSync(path, JSON.stringify(value));
    return path;
}

function answering(value: unknown, status = 200) {
    const calls: string[] = [];
    const fetch = async (url: string): Promise<Response> => {
        calls.push(url);
        return new Response(typeof value === "string" ? value : JSON.stringify(value), { status });
    };
    return { calls, fetch };
}

function seeded(path: string, fetchedAt: number, value: unknown = body()): void {
    const providers = reduceModelPriceList(value)!;
    writeModelPriceCache({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        fetched_at: new Date(BASE_MS + fetchedAt).toISOString(),
        details_version: 1,
        providers,
    }, path);
}

test("the reduce keeps hosted providers and drops bad rates without rejecting the rest", () => {
    const providers = reduceModelPriceList(body())!;

    expect(Object.keys(providers).sort()).toEqual(["anthropic", "openai"]);
    expect(providers.anthropic).toEqual({
        "claude-haiku-5-5": { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 },
    });
    expect(providers.openai?.["gpt-bad-cache"]).toEqual({ input: 1, output: 2 });
    expect(providers.openai?.["gpt-tiered"]?.tiers).toEqual([
        { input: 4, output: 20, tier: { type: "context", size: 100_000 } },
        { input: 6, output: 30, tier: { type: "context", size: 200_000 } },
    ]);
});

test("a body with no hosted provider reduces to nothing", () => {
    expect(reduceModelPriceList({ custom: { models: {} } })).toBeUndefined();
    expect(reduceModelPriceList(["not", "an", "object"])).toBeUndefined();
});

test("a tier applies only above its size: exactly at the size keeps the base price", () => {
    const path = tempPath();
    seeded(path, 0);

    expect(listedPricing("openai", "gpt-tiered", 100_000, path)).toEqual({ input: 2, output: 10 });
    expect(listedPricing("openai", "gpt-tiered", 100_001, path)).toEqual({ input: 4, output: 20 });
});

test("with several tiers the largest size the prompt exceeds wins", () => {
    const path = tempPath();
    seeded(path, 0);

    expect(listedPricing("openai", "gpt-tiered", 150_000, path)).toEqual({ input: 4, output: 20 });
    expect(listedPricing("openai", "gpt-tiered", 250_000, path)).toEqual({ input: 6, output: 30 });
});

test("cache rates map to the catalog pricing names", () => {
    const path = tempPath();
    seeded(path, 0);

    expect(listedPricing("anthropic", "claude-haiku-5-5", 10, path))
        .toEqual({ input: 1, output: 5, cache: 0.1, cacheWrite: 1.25 });
});

test("an unknown provider or model finds nothing", () => {
    const path = tempPath();
    seeded(path, 0);

    expect(listedPricing("digitalocean", "gpt-tiered", 1, path)).toBeUndefined();
    expect(listedPricing("openai", "no-such-model", 1, path)).toBeUndefined();
    expect(listedPricing("custom", "private-model", 1, path)).toBeUndefined();
});

test("prototype names find nothing", () => {
    const path = tempPath();
    seeded(path, 0);

    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
        expect(listedPricing("openai", name, 1, path)).toBeUndefined();
        expect(listedPricing(name, "gpt-tiered", 1, path)).toBeUndefined();
    }
});

test("a stale cache is fetched and replaced", async () => {
    const path = tempPath();
    seeded(path, 0, { anthropic: { models: { "claude-haiku-5-5": { cost: { input: 1, output: 5 } } } } });
    const next = answering({ anthropic: { models: { "claude-haiku-5-5": { cost: { input: 2, output: 6 } } } } });

    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: next.fetch, path, now: BASE_MS + DAY_MS + 1 });

    expect(result).toEqual({ source: "fetched" });
    expect(next.calls).toEqual([URL_UNDER_TEST]);
    expect(listedPricing("anthropic", "claude-haiku-5-5", 1, path)).toEqual({ input: 2, output: 6 });
});

test("a fresh cache is used without a request", async () => {
    const path = tempPath();
    seeded(path, 1_000);
    const unused = answering(body());

    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: unused.fetch, path, now: BASE_MS + 2_000 });

    expect(result).toEqual({ source: "cache" });
    expect(unused.calls).toEqual([]);
});

test("a failed fetch keeps the cache and names the refusal", async () => {
    const path = tempPath();
    seeded(path, 0);
    const refused = answering({}, 503);

    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: refused.fetch, path, now: BASE_MS + DAY_MS + 1 });

    expect(result).toEqual({ source: "cache", refusal: "model price list answered 503" });
    expect(listedPricing("openai", "gpt-tiered", 1, path)).toEqual({ input: 2, output: 10 });
});

test("a thrown fetch keeps the cache", async () => {
    const path = tempPath();
    seeded(path, 0);

    const result = await refreshModelPrices({
        url: URL_UNDER_TEST,
        fetch: async () => { throw new Error("offline"); },
        path,
        now: BASE_MS + DAY_MS + 1,
    });

    expect(result).toEqual({ source: "cache", refusal: "offline" });
    expect(readModelPriceCache(path)).toBeDefined();
});

test("a body with no usable price keeps the cache", async () => {
    const path = tempPath();
    seeded(path, 0);
    const junk = answering({ anthropic: { models: { x: { cost: { input: -1, output: 1 } } } } });

    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: junk.fetch, path, now: BASE_MS + DAY_MS + 1 });

    expect(result).toEqual({ source: "cache", refusal: "model price list had no usable prices" });
    expect(listedPricing("anthropic", "claude-haiku-5-5", 1, path)).toEqual({ input: 1, output: 5, cache: 0.1, cacheWrite: 1.25 });
});

test("a non-JSON body with no cache reports none", async () => {
    const path = tempPath();
    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: answering("<html>").fetch, path, now: BASE_MS + 1 });

    expect(result.source).toBe("none");
    expect(result.refusal).toBeDefined();
    expect(readModelPriceCache(path)).toBeUndefined();
});

test("a list past the size cap is refused before it is parsed", async () => {
    const path = tempPath();
    const chunk = new Uint8Array(8 * 1024 * 1024).fill(32);
    const maxChunks = Math.ceil(MAX_MODEL_DOCUMENT_BYTES / chunk.byteLength) + 4;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            sent += 1;
            controller.enqueue(chunk);
            if (sent === maxChunks) controller.close();
        },
    });
    const result = await refreshModelPrices({ path, fetch: async () => new Response(body) });
    expect(result).toEqual({ source: "none", refusal: "model price list is too large" });
    expect(sent).toBeLessThan(maxChunks);
});

test("concurrent refreshes of one cache share a single fetch", async () => {
    const path = tempPath();
    const calls: string[] = [];
    const fetch = async (url: string): Promise<Response> => {
        calls.push(url);
        await new Promise((resolve) => setTimeout(resolve, 10));
        return new Response(JSON.stringify(body()));
    };

    const results = await Promise.all([
        refreshModelPrices({ url: URL_UNDER_TEST, fetch, path, now: BASE_MS + 1 }),
        refreshModelPrices({ url: URL_UNDER_TEST, fetch, path, now: BASE_MS + 1 }),
        refreshModelPrices({ url: URL_UNDER_TEST, fetch, path, now: BASE_MS + 1 }),
    ]);

    expect(calls).toHaveLength(1);
    expect(results.map((result) => result.source)).toEqual(["fetched", "fetched", "fetched"]);
});

test("an empty address makes no request", async () => {
    const path = tempPath();
    const unused = answering(body());

    expect(await refreshModelPrices({ url: "", fetch: unused.fetch, path, now: BASE_MS + 1 }))
        .toEqual({ source: "none" });
    expect(unused.calls).toEqual([]);
});

test("the default address is the public models.dev list", () => {
    expect(DEFAULT_MODEL_PRICES_URL).toBe("https://models.dev/api.json");
});

test("a corrupt cache file is treated as absent and refetched", async () => {
    const path = tempPath();
    writeFileSync(path, "{ not json");

    expect(readModelPriceCache(path)).toBeUndefined();
    expect(listedPricing("openai", "gpt-tiered", 1, path)).toBeUndefined();

    const fresh = answering(body());
    expect(await refreshModelPrices({ url: URL_UNDER_TEST, fetch: fresh.fetch, path, now: BASE_MS + 1 }))
        .toEqual({ source: "fetched" });
    expect(listedPricing("openai", "gpt-tiered", 1, path)).toEqual({ input: 2, output: 10 });
});

test("the projection widens entries with effort, limits and input modalities", () => {
    const providers = reduceModelPriceList(detailedBody())!;
    expect(providers.openai?.["gpt-detail"]).toEqual({
        input: 2,
        output: 10,
        cache_read: 0.5,
        cache_write: 1,
        tiers: [{ input: 4, output: 20, tier: { type: "context", size: 32_000 } }],
        name: "Detail Model",
        reasoning_options: [
            { type: "effort", values: ["low", "medium", "high"] },
            { type: "toggle" },
        ],
        limits: { context: 64_000, input: 50_000, output: 8_000 },
        input_modalities: ["text", "image"],
    });
    expect(providers.openai?.["gpt-detail-only"]).toEqual({
        limits: { context: 128_000 },
        input_modalities: ["text"],
    });
    expect(providers.openai?.["gpt-bad-details"]).toEqual({ input: 1, output: 2 });
});

test("model names are trimmed, cleaned of control characters and capped", () => {
    const providers = reduceModelPriceList({
        openai: { models: {
            cleaned: { name: "  Nano\u0007 Model\n\u0000  " },
            capped: { name: `${"x".repeat(199)}${"y".repeat(20)}` },
            empty: { name: " \u0001 ", cost: { input: 1, output: 2 } },
        } },
    })!;
    expect(providers.openai?.cleaned).toEqual({ name: "Nano Model" });
    expect(providers.openai?.capped).toEqual({ name: `${"x".repeat(199)}y` });
    expect(providers.openai?.empty).toEqual({ input: 1, output: 2 });
});

test("details are read by exact provider namespace and model id", () => {
    const path = tempPath();
    seeded(path, 0, detailedBody());

    expect(readModelDetails("openai", "gpt-detail", path)).toMatchObject({
        input: 2,
        output: 10,
        name: "Detail Model",
        limits: { context: 64_000 },
        input_modalities: ["text", "image"],
    });
    expect(readModelDetails("openai", "gpt-detail-extra", path)).toBeUndefined();
    expect(readModelDetails("openai", "GPT-DETAIL", path)).toBeUndefined();
    expect(readModelDetails("openai", "__proto__", path)).toBeUndefined();
    expect(listedPricing("openai", "gpt-detail-only", 1, path)).toBeUndefined();
});

test("a saved version 1 cache counts as missing and is fetched again", async () => {
    const path = tempPath();
    writeFileSync(path, JSON.stringify({
        schema_version: 1,
        fetched_at: new Date(0).toISOString(),
        providers: { openai: { "gpt-old": { input: 2, output: 8 } } },
    }));

    expect(readModelPriceCache(path)).toBeUndefined();
    expect(readModelDetails("openai", "gpt-old", path, shippedPath({ schema_version: 1, providers: {} })))
        .toBeUndefined();

    const fetched = answering(body());
    expect(await refreshModelPrices({ url: URL_UNDER_TEST, fetch: fetched.fetch, path, now: BASE_MS }))
        .toEqual({ source: "fetched" });
    expect(fetched.calls).toEqual([URL_UNDER_TEST]);
    expect(readModelPriceCache(path)?.schema_version).toBe(MODEL_PRICES_SCHEMA_VERSION);
});

test("a shipped copy at version 1 is ignored instead of read", () => {
    const shipped = shippedPath({
        schema_version: 1,
        generated_at: "2026-12-14T00:00:00.000Z",
        providers: { openai: { "gpt-shipped": { input: 1, output: 2 } } },
    });
    expect(readModelDetails("openai", "gpt-shipped", tempPath(), shipped)).toBeUndefined();
});

test("reasoning field keeps only the two known values and drops the rest", () => {
    const sourced = (interleaved: unknown) => projectModelDetails({
        openai: { models: { "m": { cost: { input: 1, output: 2 }, interleaved } } },
    }, ["openai"])?.openai?.m?.reasoning_field;

    expect(sourced({ field: "reasoning_content" })).toBe("reasoning_content");
    expect(sourced({ field: "reasoning_details" })).toBe("reasoning_details");
    expect(sourced({ field: "something_else" })).toBeUndefined();
    expect(sourced(true)).toBeUndefined();
    expect(sourced({})).toBeUndefined();
    expect(sourced(undefined)).toBeUndefined();
});

test("tool call keeps only a real boolean", () => {
    const sourced = (tool_call: unknown) => projectModelDetails({
        openai: { models: { "m": { cost: { input: 1, output: 2 }, tool_call } } },
    }, ["openai"])?.openai?.m?.tool_call;

    expect(sourced(true)).toBe(true);
    expect(sourced(false)).toBe(false);
    expect(sourced("yes")).toBeUndefined();
    expect(sourced(1)).toBeUndefined();
    expect(sourced(undefined)).toBeUndefined();
});

test("output modalities are parsed, de-duplicated and capped like input modalities", () => {
    const output = Array.from({ length: 40 }, (_, index) => `kind-${index}`);
    const entries = projectModelDetails({
        openai: {
            models: {
                m: {
                    cost: { input: 1, output: 2 },
                    modalities: { input: ["text", "text", ""], output: ["text", ...output] },
                },
            },
        },
    }, ["openai"])?.openai;

    expect(entries?.m?.output_modalities).toEqual(["text", ...output.slice(0, 31)]);
    expect(entries?.m?.input_modalities).toEqual(["text"]);
});

test("reasoning field and output modalities survive the stored file", () => {
    const path = tempPath();
    const providers = projectModelDetails({
        openai: {
            models: {
                m: {
                    cost: { input: 1, output: 2 },
                    interleaved: { field: "reasoning_details" },
                    tool_call: false,
                    modalities: { input: ["text"], output: ["text", "image"] },
                },
            },
        },
    }, ["openai"])!;
    writeModelPriceCache({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        fetched_at: new Date(BASE_MS).toISOString(),
        providers,
    }, path);

    expect(readModelDetails("openai", "m", path, tempPath())).toMatchObject({
        reasoning_field: "reasoning_details",
        tool_call: false,
        output_modalities: ["text", "image"],
        input_modalities: ["text"],
    });
});

test("a refresh stores widened details through the worker", async () => {
    const path = tempPath();
    const fetched = answering(detailedBody());

    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: fetched.fetch, path, now: BASE_MS + 1,
    })).toEqual({ source: "fetched" });
    expect(readModelDetails("openai", "gpt-detail", path)).toMatchObject({
        name: "Detail Model",
        reasoning_options: [{ type: "effort", values: ["low", "medium", "high"] }, { type: "toggle" }],
        limits: { context: 64_000, input: 50_000, output: 8_000 },
        input_modalities: ["text", "image"],
        tiers: [{ input: 4, output: 20, tier: { type: "context", size: 32_000 } }],
    });
});

test("the shipped copy fills details before any fetch", () => {
    const path = tempPath();
    const astra = readModelDetails("openai", "gpt-6.3-astra", path);
    expect(astra).toMatchObject({
        input: 8,
        output: 40,
        cache_read: 0.4,
        name: "GPT-6.3 Astra",
        limits: { context: 1_050_000, input: 922_000, output: 128_000 },
        input_modalities: ["text", "image", "pdf", "audio"],
    });
    expect(readModelDetails("deepseek", "deepseek-flash", path)?.name)
        .toBe("DeepSeek V4.1 Flash 1214");
    expect(astra?.reasoning_options).toContainEqual({
        type: "effort", values: ["low", "medium", "high", "xhigh", "max"],
    });
    const license = readFileSync(
        new URL("../../config/model-details/LICENSE", import.meta.url),
        "utf8",
    );
    expect(license).toContain("MIT License");
    expect(license).toContain("Permission is hereby granted");
});

test("conditional refresh sends one etag request per source after a day", async () => {
    const path = tempPath();
    let requests = 0;
    let lastHeaders: Headers | undefined;
    const first = async (): Promise<Response> => {
        requests += 1;
        const everySource = Object.fromEntries(storedModelSources().map((source) => [source, { models: { stub: { cost: { input: 1, output: 1 } } } }]));
        return new Response(JSON.stringify({ ...everySource, ...(body() as object) }), { headers: { etag: '"v1"' } });
    };
    expect(await refreshModelPrices({ url: URL_UNDER_TEST, fetch: first, path, now: BASE_MS + 1 }))
        .toEqual({ source: "fetched" });
    expect(readModelPriceCache(path)).toMatchObject({ etag: '"v1"', source_url: URL_UNDER_TEST });

    const conditional = async (_url: string, init?: RequestInit): Promise<Response> => {
        requests += 1;
        lastHeaders = new Headers(init?.headers);
        return new Response(null, { status: 304, headers: { etag: '"v1"' } });
    };
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: conditional, path, now: BASE_MS + DAY_MS + 2,
    })).toEqual({ source: "cache" });
    expect(requests).toBe(2);
    expect(lastHeaders?.get("if-none-match")).toBe('"v1"');
    expect(lastHeaders?.has("authorization")).toBe(false);
    expect(lastHeaders?.has("cookie")).toBe(false);
    expect(listedPricing("openai", "gpt-tiered", 1, path)).toEqual({ input: 2, output: 10 });

    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: conditional, path, now: BASE_MS + DAY_MS + 10 * 60_000,
    })).toEqual({ source: "cache" });
    expect(requests).toBe(2);

    const other = async (_url: string, init?: RequestInit): Promise<Response> => {
        requests += 1;
        lastHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify(body()), { headers: { etag: '"v2"' } });
    };
    expect(await refreshModelPrices({
        url: "https://prices.test/other.json", fetch: other, path, now: BASE_MS + 2 * DAY_MS + 3,
    })).toEqual({ source: "fetched" });
    expect(requests).toBe(3);
    expect(lastHeaders?.has("if-none-match")).toBe(false);
    expect(readModelPriceCache(path)).toMatchObject({ etag: '"v2"', source_url: "https://prices.test/other.json" });
});

test("a configured model_source missing from the cache forces a full fetch", async () => {
    const path = tempPath();
    const home = mkdtempSync(join(tmpdir(), "vera-prices-home-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    try {
        writeFileSync(join(home, "config.json"), JSON.stringify({
            schema_version: 1,
            provider: "lab",
            model: "fixture-model",
            approval_mode: "ask",
            providers: {
                lab: { protocol: "openai-chat", base_url: "https://lab.example/v1", model_source: "lab-source" },
            },
        }));
        const cached = Object.fromEntries(
            storedModelSources()
                .filter((source) => source !== "lab-source")
                .map((source) => [source, { "fixture-model": { input: 9, output: 9 } }]),
        );
        writeModelPriceCache({
            schema_version: MODEL_PRICES_SCHEMA_VERSION,
            fetched_at: new Date(BASE_MS).toISOString(),
            details_version: 1,
            etag: '"v1"',
            source_url: URL_UNDER_TEST,
            providers: cached,
        }, path);
        let lastHeaders: Headers | undefined;
        const fetch = async (_url: string, init?: RequestInit): Promise<Response> => {
            lastHeaders = new Headers(init?.headers);
            return new Response(JSON.stringify({
                "lab-source": { models: { "fixture-model": { cost: { input: 1, output: 2 } } } },
            }), { headers: { etag: '"v1"' } });
        };
        expect(await refreshModelPrices({ url: URL_UNDER_TEST, fetch, path, now: BASE_MS + DAY_MS + 1 }))
            .toEqual({ source: "fetched" });
        expect(lastHeaders?.has("if-none-match")).toBe(false);
        expect(readModelDetails("lab", "fixture-model", path)).toMatchObject({ input: 1, output: 2 });
    } finally {
        if (previousHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousHome;
        rmSync(home, { recursive: true, force: true });
    }
});

test("a failed attempt is persisted and retried after ten minutes", async () => {
    const path = tempPath();
    seeded(path, 0);
    let requests = 0;
    const failed = async (): Promise<Response> => {
        requests += 1;
        return new Response("{}", { status: 503 });
    };
    const firstAt = BASE_MS + DAY_MS + 1;
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: failed, path, now: firstAt,
    })).toEqual({ source: "cache", refusal: "model price list answered 503" });
    expect(readModelPriceCache(path)?.attempted_at).toBe(new Date(firstAt).toISOString());
    expect(readModelPriceCache(path)?.last_attempt).toBe("failure");
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: failed, path, now: firstAt + 5 * 60_000,
    })).toEqual({ source: "cache" });
    expect(requests).toBe(1);
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: failed, path, now: firstAt + 10 * 60_000,
    })).toEqual({ source: "cache", refusal: "model price list answered 503" });
    expect(requests).toBe(2);

    const next = answering({ anthropic: { models: { "claude-haiku-5-5": { cost: { input: 3, output: 7 } } } } });
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: next.fetch, path, now: firstAt + 20 * 60_000,
    })).toEqual({ source: "fetched" });
    expect(next.calls).toHaveLength(1);
    expect(listedPricing("anthropic", "claude-haiku-5-5", 1, path)).toEqual({ input: 3, output: 7 });
});

test("a failed attempt with no cache still uses shipped data and waits ten minutes", async () => {
    const path = tempPath();
    let requests = 0;
    const failed = async (): Promise<Response> => {
        requests += 1;
        throw new Error("offline");
    };
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: failed, path, now: BASE_MS + 1,
    })).toEqual({ source: "none", refusal: "offline" });
    expect(requests).toBe(1);
    expect(readModelPriceCache(path)).toBeUndefined();
    expect(readModelDetails("openai", "gpt-6.3-astra", path)?.limits?.context).toBe(1_050_000);
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: failed, path, now: BASE_MS + 1 + 5 * 60_000,
    })).toEqual({ source: "none" });
    expect(requests).toBe(1);
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: failed, path, now: BASE_MS + 1 + 10 * 60_000,
    })).toEqual({ source: "none", refusal: "offline" });
    expect(requests).toBe(2);
});

test("a legacy price-only cache is stale for details and merges shipped details until refresh", async () => {
    const path = tempPath();
    const fetchedAt = new Date(BASE_MS).toISOString();
    writeFileSync(path, JSON.stringify({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        fetched_at: fetchedAt,
        providers: { openai: { "gpt-6.3-astra": { input: 1, output: 2 } } },
    }));

    expect(readModelDetails("openai", "gpt-6.3-astra", path)).toMatchObject({
        input: 1,
        output: 2,
        name: "GPT-6.3 Astra",
        limits: { context: 1_050_000 },
        input_modalities: ["text", "image", "pdf", "audio"],
    });
    expect(listedPricing("openai", "gpt-6.3-astra", 1, path)).toEqual({ input: 1, output: 2 });

    const fetched = answering({ openai: { models: { "gpt-6.3-astra": {
        name: "Fetched",
        limit: { context: 7 },
        cost: { input: 9, output: 8 },
    } } } });
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: fetched.fetch, path, now: BASE_MS + 1,
    })).toEqual({ source: "fetched" });
    expect(readModelDetails("openai", "gpt-6.3-astra", path)).toEqual({
        input: 9, output: 8, name: "Fetched", limits: { context: 7 },
    });
});

test("a cache with details but no version marker is treated as a legacy cache", async () => {
    const path = tempPath();
    writeFileSync(path, JSON.stringify({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        fetched_at: new Date(BASE_MS).toISOString(),
        providers: { openai: { "gpt-6.3-astra": { input: 1, output: 2, name: "Raw" } } },
    }));

    expect(readModelDetails("openai", "gpt-6.3-astra", path)).toMatchObject({
        input: 1,
        output: 2,
        name: "GPT-6.3 Astra",
        limits: { context: 1_050_000 },
    });
    const fetched = answering({ openai: { models: { "gpt-6.3-astra": {
        name: "Fetched", cost: { input: 3, output: 4 },
    } } } });
    expect(await refreshModelPrices({
        url: URL_UNDER_TEST, fetch: fetched.fetch, path, now: BASE_MS + 1,
    })).toEqual({ source: "fetched" });
    expect(fetched.calls).toHaveLength(1);
});

test("a newer shipped copy wins over an older cache", () => {
    const path = tempPath();
    seeded(path, 0, {
        openai: { models: { "shared-model": {
            cost: { input: 1, output: 2 },
            limit: { context: 100 },
        } } },
    });
    const shipped = shippedPath({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        generated_at: new Date(BASE_MS - 1_000).toISOString(),
        providers: { openai: { "shared-model": { input: 8, output: 9, name: "Shipped", limits: { context: 200 } } } },
    });
    expect(readModelDetails("openai", "shared-model", path, shipped))
        .toEqual({ input: 1, output: 2, limits: { context: 100 } });

    writeFileSync(shipped, JSON.stringify({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        generated_at: new Date(BASE_MS + 1_000).toISOString(),
        providers: { openai: { "shared-model": { input: 8, output: 9, name: "Shipped", limits: { context: 200 } } } },
    }));
    expect(readModelDetails("openai", "shared-model", path, shipped))
        .toEqual({ input: 8, output: 9, name: "Shipped", limits: { context: 200 } });
});

test("details resolve through a provider definition's model_source", () => {
    const path = tempPath();
    const shipped = shippedPath({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        generated_at: new Date(BASE_MS).toISOString(),
        providers: { openai: { "aliased-model": { input: 3, output: 4, name: "Mapped" } } },
    });
    const definition = parseProviderDefinition({
        ...providerDefinition("openai"),
        id: "alias-provider",
        model_source: "openai",
    }, "fixture");

    expect(readModelDetails("alias-provider", "aliased-model", path, shipped, definition))
        .toEqual({ input: 3, output: 4, name: "Mapped" });
    expect(readModelDetails("alias-provider", "aliased-model", path, shipped)).toBeUndefined();
    expect(readModelDetails("openai", "aliased-model", path, shipped))
        .toEqual({ input: 3, output: 4, name: "Mapped" });
    expect(readModelDetails("alias-provider", "aliased-model", path, SHIPPED_MODEL_DETAILS_PATH, definition))
        .toBeUndefined();
});

test("an empty price URL and a never-fetched cache still use shipped prices", async () => {
    const path = tempPath();
    const unused = answering(body());
    expect(await refreshModelPrices({ url: "", fetch: unused.fetch, path, now: BASE_MS + 1 }))
        .toEqual({ source: "none" });
    expect(unused.calls).toEqual([]);
    expect(listedPricing("openai", "gpt-6.3-astra", 1, path))
        .toEqual({ input: 8, output: 40, cache: 0.4, cacheWrite: 10 });
    expect(listedPricing("openai", "gpt-6.3-astra", 1, tempPath()))
        .toEqual({ input: 8, output: 40, cache: 0.4, cacheWrite: 10 });
});

test("provider definitions name their shared source namespace in data", () => {
    expect(shippedModelSources()).toEqual([
        "anthropic", "cerebras", "deepseek", "digitalocean", "openai", "openrouter",
    ]);
    for (const id of shippedModelSources()) {
        expect(providerDefinition(id)?.model_source).toBe(id);
    }
    for (const id of ["ollama", "omlx", "outrider", "openai-codex"]) {
        expect(providerDefinition(id)?.model_source).toBeUndefined();
    }
    expect(parseProviderDefinition({
        ...providerDefinition("openai"),
        model_source: "custom-space",
    }, "fixture").model_source).toBe("custom-space");
    expect(() => parseProviderDefinition({
        ...providerDefinition("openai"),
        model_source: "../wrong",
    }, "fixture")).toThrow(/model_source/);
});

test("the cache path sits in the runtime directory of the selected home", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-prices-home-"));
    try {
        expect(modelPricesCachePath(home)).toBe(join(home, "runtime", "model-prices.json"));
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

function snapshotBody(): unknown {
    return {
        openai: {
            models: {
                "gpt-snap-mini": {
                    name: "GPT-Snap mini",
                    reasoning_options: [{ type: "effort", values: ["low", "high"] }],
                    limit: { context: 200_000, output: 16_000 },
                    modalities: { input: ["text", "image"] },
                    tool_call: true,
                    cost: { input: 0.4, output: 1.6 },
                },
                "gpt-snap-mini-2025-04-14": {
                    name: "GPT-Snap mini exact",
                    limit: { context: 1_000 },
                    cost: { input: 9, output: 9 },
                },
            },
        },
    };
}

test("a dated snapshot without its own entry takes the base id's details without cost", () => {
    const path = tempPath();
    seeded(path, 0, snapshotBody());

    const snapshot = readModelDetails("openai", "gpt-snap-mini-2026-01-02", path);
    expect(snapshot).toEqual({
        name: "GPT-Snap mini 2026-01-02",
        reasoning_options: [{ type: "effort", values: ["low", "high"] }],
        limits: { context: 200_000, output: 16_000 },
        input_modalities: ["text", "image"],
        tool_call: true,
    });
    expect(listedPricing("openai", "gpt-snap-mini-2026-01-02", 1, path)).toBeUndefined();
});

test("a compact date is labelled with dashes", () => {
    const path = tempPath();
    seeded(path, 0, snapshotBody());

    expect(readModelDetails("openai", "gpt-snap-mini-20260102", path)?.name)
        .toBe("GPT-Snap mini 2026-01-02");
});

test("an exact dated entry wins over the base fallback", () => {
    const path = tempPath();
    seeded(path, 0, snapshotBody());

    expect(readModelDetails("openai", "gpt-snap-mini-2025-04-14", path)).toMatchObject({
        name: "GPT-Snap mini exact",
        limits: { context: 1_000 },
        input: 9,
        output: 9,
    });
});

test("suffixes that are not calendar dates find no fallback", () => {
    const path = tempPath();
    seeded(path, 0, snapshotBody());

    expect(readModelDetails("openai", "gpt-snap-mini-1106", path)).toBeUndefined();
    expect(readModelDetails("openai", "gpt-snap-mini-0125", path)).toBeUndefined();
    expect(readModelDetails("openai", "gpt-snap-mini-2026-13-02", path)).toBeUndefined();
    expect(readModelDetails("openai", "gpt-snap-mini-2026-01-32", path)).toBeUndefined();
    expect(readModelDetails("openai", "gpt-unknown-2026-01-02", path)).toBeUndefined();
});
