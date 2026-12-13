import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    DEFAULT_MODEL_PRICES_URL,
    listedPricing,
    MODEL_PRICES_FRESHNESS_MS,
    modelPricesCachePath,
    readModelPriceCache,
    reduceModelPriceList,
    refreshModelPrices,
    writeModelPriceCache,
} from "../../src/model/price-list.ts";

const URL_UNDER_TEST = "https://prices.test/api.json";
const DAY_MS = MODEL_PRICES_FRESHNESS_MS;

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

function tempPath(): string {
    return join(mkdtempSync(join(tmpdir(), "vera-prices-")), "model-prices.json");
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
    writeModelPriceCache({ schema_version: 1, fetched_at: new Date(fetchedAt).toISOString(), providers }, path);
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

    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: next.fetch, path, now: DAY_MS + 1 });

    expect(result).toEqual({ source: "fetched" });
    expect(next.calls).toEqual([URL_UNDER_TEST]);
    expect(listedPricing("anthropic", "claude-haiku-5-5", 1, path)).toEqual({ input: 2, output: 6 });
});

test("a fresh cache is used without a request", async () => {
    const path = tempPath();
    seeded(path, 1_000);
    const unused = answering(body());

    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: unused.fetch, path, now: 2_000 });

    expect(result).toEqual({ source: "cache" });
    expect(unused.calls).toEqual([]);
});

test("a failed fetch keeps the cache and names the refusal", async () => {
    const path = tempPath();
    seeded(path, 0);
    const refused = answering({}, 503);

    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: refused.fetch, path, now: DAY_MS + 1 });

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
        now: DAY_MS + 1,
    });

    expect(result).toEqual({ source: "cache", refusal: "offline" });
    expect(readModelPriceCache(path)).toBeDefined();
});

test("a body with no usable price keeps the cache", async () => {
    const path = tempPath();
    seeded(path, 0);
    const junk = answering({ anthropic: { models: { x: { cost: { input: -1, output: 1 } } } } });

    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: junk.fetch, path, now: DAY_MS + 1 });

    expect(result).toEqual({ source: "cache", refusal: "model price list had no usable prices" });
    expect(listedPricing("anthropic", "claude-haiku-5-5", 1, path)).toEqual({ input: 1, output: 5, cache: 0.1, cacheWrite: 1.25 });
});

test("a non-JSON body with no cache reports none", async () => {
    const path = tempPath();
    const result = await refreshModelPrices({ url: URL_UNDER_TEST, fetch: answering("<html>").fetch, path, now: 1 });

    expect(result.source).toBe("none");
    expect(result.refusal).toBeDefined();
    expect(readModelPriceCache(path)).toBeUndefined();
});

test("a list past the size cap is refused before it is parsed", async () => {
    const path = tempPath();
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            sent += 1;
            controller.enqueue(chunk);
            if (sent === 64) controller.close();
        },
    });
    const result = await refreshModelPrices({ path, fetch: async () => new Response(body) });
    expect(result).toEqual({ source: "none", refusal: "model price list is too large" });
    expect(sent).toBeLessThan(20);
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
        refreshModelPrices({ url: URL_UNDER_TEST, fetch, path, now: 1 }),
        refreshModelPrices({ url: URL_UNDER_TEST, fetch, path, now: 1 }),
        refreshModelPrices({ url: URL_UNDER_TEST, fetch, path, now: 1 }),
    ]);

    expect(calls).toHaveLength(1);
    expect(results.map((result) => result.source)).toEqual(["fetched", "fetched", "fetched"]);
});

test("an empty address makes no request", async () => {
    const path = tempPath();
    const unused = answering(body());

    expect(await refreshModelPrices({ url: "", fetch: unused.fetch, path, now: 1 }))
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
    expect(await refreshModelPrices({ url: URL_UNDER_TEST, fetch: fresh.fetch, path, now: 1 }))
        .toEqual({ source: "fetched" });
    expect(listedPricing("openai", "gpt-tiered", 1, path)).toEqual({ input: 2, output: 10 });
});

test("the cache path sits in the runtime directory of the selected home", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-prices-home-"));
    try {
        expect(modelPricesCachePath(home)).toBe(join(home, "runtime", "model-prices.json"));
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
