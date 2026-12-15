import type { ModelPricing } from "./catalog-shape.ts";
import type { ModelUsage } from "./types.ts";

export interface CallPrice {
    readonly kind: "reported" | "estimated" | "unpriced";
    readonly usd: number;
}

/** The price of one model call: its reported cost, else an estimate from the listed rate. */
export function priceModelCall(
    usage: ModelUsage,
    listed: ModelPricing | undefined,
): CallPrice {
    if (typeof usage.cost === "number" && Number.isFinite(usage.cost)) {
        return { kind: "reported", usd: usage.cost };
    }
    if (listed !== undefined) {
        return { kind: "estimated", usd: estimateUsd(usage, listed) };
    }
    return { kind: "unpriced", usd: 0 };
}

export function estimateUsd(
    usage: ModelUsage,
    pricing: ModelPricing,
): number {
    const cached = numeric(usage.cachedInputTokens);
    const written = numeric(usage.cacheWriteInputTokens);
    const uncached = Math.max(0, numeric(usage.inputTokens) - cached - written);
    const cacheRate = pricing.cache ?? pricing.input;
    const cacheWriteRate = pricing.cacheWrite ?? pricing.input;
    return uncached / 1e6 * pricing.input
        + cached / 1e6 * cacheRate
        + written / 1e6 * cacheWriteRate
        + numeric(usage.outputTokens) / 1e6 * pricing.output;
}

function numeric(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
