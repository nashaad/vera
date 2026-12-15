import {
    listedPricing,
    modelDataAvailable,
    modelPricesCachePath,
    refreshModelPrices,
    type ModelPriceFetch,
} from "../model/price-list.ts";
import type { ModelPriceSource } from "./metered-adapter.ts";

const FIRST_WAIT_MS = 5_000;

export interface ModelPriceSourceOptions {
    readonly home?: string;
    /** Read on every refresh, so a changed setting applies without a restart. */
    readonly url?: () => string | undefined;
    readonly fetch?: ModelPriceFetch;
    readonly firstWaitMs?: number;
    readonly now?: () => number;
}

/** Reads the shared model data. Nothing is fetched until a session with a spend limit asks for prices. */
export function createModelPriceSource(options: ModelPriceSourceOptions = {}): ModelPriceSource {
    const path = modelPricesCachePath(options.home);
    const now = options.now ?? Date.now;
    return {
        async ready(signal) {
            const url = options.url?.();
            const attempt = refreshModelPrices({
                path,
                now: now(),
                ...(url === undefined ? {} : { url }),
                ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            }).catch(() => undefined);
            if (modelDataAvailable(path) || signal?.aborted === true) return;
            await settledWithin(attempt, options.firstWaitMs ?? FIRST_WAIT_MS, signal);
        },
        listed: (provider, model, inputTokens) => listedPricing(provider, model, inputTokens, path),
    };
}

function settledWithin(attempt: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        const finish = (): void => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", finish);
            resolve();
        };
        const timer = setTimeout(finish, ms);
        signal?.addEventListener("abort", finish, { once: true });
        void attempt.then(finish);
    });
}
