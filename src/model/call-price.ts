import type { ModelPricing } from "./catalog-shape.ts";
import { estimateDeepSeekUsd } from "./deepseek-pricing.ts";
import type { ModelUsage } from "./types.ts";

export interface CallPrice {
    readonly kind: "reported" | "estimated" | "unpriced";
    readonly usd: number;
}

export interface PriceableCall {
    readonly provider: string;
    readonly model: string;
    readonly timestamp: string;
    readonly usage: ModelUsage;
}

type RateEstimator = (model: string, timestamp: string, usage: ModelUsage) => number | undefined;

/** Providers whose rates depend on the time of the call, which a price list cannot express. */
const OWN_RATES: ReadonlyMap<string, RateEstimator> = new Map([
    ["deepseek", estimateDeepSeekUsd],
]);

/** The price of one model call: its reported cost, else an estimate from known rates. */
export function priceModelCall(
    call: PriceableCall,
    listed: ModelPricing | undefined,
): CallPrice {
    const { usage } = call;
    if (typeof usage.cost === "number" && Number.isFinite(usage.cost)) {
        return { kind: "reported", usd: usage.cost };
    }
    const ownRate = OWN_RATES.get(call.provider)?.(call.model, call.timestamp, usage);
    if (ownRate !== undefined) {
        return { kind: "estimated", usd: ownRate };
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
