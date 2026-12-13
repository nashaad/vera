import {
    listedPricing,
    modelPricesCachePath,
    readModelPriceCache,
    refreshModelPrices,
    type ModelPriceFetch,
} from "../model/price-list.ts";
import type { ModelPriceSource } from "./metered-adapter.ts";

const FIRST_WAIT_MS = 5_000;
const RETRY_MS = 10 * 60_000;

export interface ModelPriceSourceOptions {
    readonly home?: string;
    readonly url?: string;
    readonly fetch?: ModelPriceFetch;
    readonly firstWaitMs?: number;
    readonly now?: () => number;
}

/** Reads the shared price list. Nothing is fetched until a session with a spend limit asks for prices. */
export function createModelPriceSource(options: ModelPriceSourceOptions = {}): ModelPriceSource {
    const path = modelPricesCachePath(options.home);
    const now = options.now ?? Date.now;
    let attemptedAt: number | undefined;
    let attempt: Promise<unknown> = Promise.resolve();
    return {
        async ready(signal) {
            if (attemptedAt === undefined || now() - attemptedAt >= RETRY_MS) {
                attemptedAt = now();
                attempt = refreshModelPrices({
                    path,
                    now: attemptedAt,
                    ...(options.url === undefined ? {} : { url: options.url }),
                    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
                }).catch(() => undefined);
            }
            if (readModelPriceCache(path) !== undefined || signal?.aborted === true) return;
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
