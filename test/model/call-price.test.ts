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

test("a finite reported cost is kept as reported", () => {
    const priced = priceModelCall({ ...usage, cost: 0.42 }, { input: 3, output: 15 });

    expect(priced).toEqual({ kind: "reported", usd: 0.42 });
});

test("a NaN reported cost is ignored in favour of the listed rate", () => {
    const priced = priceModelCall(
        { ...usage, cost: Number.NaN },
        { input: 3, output: 15, cache: 0.3 },
    );

    expect(priced.kind).toBe("estimated");
    expect(priced.usd).toBeCloseTo(9.96, 8);
});

test("a DeepSeek call with a listed price is estimated from the list", () => {
    const priced = priceModelCall(usage, { input: 2, output: 4 });

    expect(priced.kind).toBe("estimated");
    expect(priced.usd).toBeCloseTo(4.0, 10);
});

test("cached input is priced at the listed cache rate", () => {
    const priced = priceModelCall(
        { ...usage, outputTokens: 0 },
        { input: 2, output: 4, cache: 0.5 },
    );

    expect(priced.usd).toBeCloseTo(1.6 + 0.1, 10);
});

test("a call with no reported cost and no listed rate is unpriced", () => {
    expect(priceModelCall(usage, undefined)).toEqual({ kind: "unpriced", usd: 0 });
});
