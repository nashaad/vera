import { expect, test } from "bun:test";

import { priceModelCall } from "../../src/model/call-price.ts";
import type { ModelUsage } from "../../src/model/types.ts";

const usage: ModelUsage = {
    inputTokens: 1_000_000,
    outputTokens: 500_000,
    cachedInputTokens: 200_000,
    reasoningTokens: 0,
    totalTokens: 1_500_000,
};

const PEAK = "2026-11-16T02:00:00Z";

test("a finite reported cost is kept as reported", () => {
    const priced = priceModelCall(
        { provider: "openrouter", model: "anthropic/claude-haiku-5-5", timestamp: PEAK, usage: { ...usage, cost: 0.42 } },
        { input: 3, output: 15 },
    );

    expect(priced).toEqual({ kind: "reported", usd: 0.42 });
});

test("a NaN reported cost is ignored in favour of the listed rate", () => {
    const priced = priceModelCall(
        { provider: "openrouter", model: "m", timestamp: PEAK, usage: { ...usage, cost: Number.NaN } },
        { input: 3, output: 15, cache: 0.3 },
    );

    expect(priced.kind).toBe("estimated");
    expect(priced.usd).toBeCloseTo(9.96, 8);
});

test("DeepSeek is priced by its own rates before any listed rate", () => {
    const priced = priceModelCall(
        { provider: "deepseek", model: "deepseek-flash", timestamp: PEAK, usage },
        { input: 99, output: 99 },
    );

    expect(priced.kind).toBe("estimated");
    expect(priced.usd).toBeCloseTo(0.8412, 10);
});

test("a listed rate prices a call from another provider", () => {
    const priced = priceModelCall(
        { provider: "openrouter", model: "anthropic/claude-haiku-5-5", timestamp: PEAK, usage },
        { input: 3, output: 15, cache: 0.3 },
    );

    expect(priced).toEqual({ kind: "estimated", usd: expect.any(Number) });
    expect(priced.usd).toBeCloseTo(9.96, 8);
});

test("a call with no reported cost and no rate is unpriced", () => {
    expect(priceModelCall(
        { provider: "stub", model: "stub-model", timestamp: PEAK, usage },
        undefined,
    )).toEqual({ kind: "unpriced", usd: 0 });

    expect(priceModelCall(
        { provider: "deepseek", model: "deepseek-chat", timestamp: PEAK, usage },
        undefined,
    )).toEqual({ kind: "unpriced", usd: 0 });
});
