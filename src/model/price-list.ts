import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";

import {
    selectedVeraHome,
    veraRuntimeDirectoryIn,
} from "../profile-paths.ts";
import { createFileReadCache } from "../store/read-cache.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";
import type { ModelPricing } from "./catalog-shape.ts";

export const DEFAULT_MODEL_PRICES_URL = "https://models.dev/api.json";

export const MODEL_PRICES_SCHEMA_VERSION = 1;

export const MODEL_PRICES_FRESHNESS_MS = 24 * 60 * 60 * 1_000;

const FETCH_TIMEOUT_MS = 10_000;

// Parsing runs on the host's one thread. The default list is about 7 MB.
const MAX_LIST_BYTES = 16 * 1024 * 1024;

const HOSTED_PROVIDERS: readonly string[] = [
    "anthropic",
    "cerebras",
    "deepseek",
    "digitalocean",
    "openai",
    "openrouter",
];

/** USD per million tokens, as the price list states them. */
export interface PriceEntry {
    readonly input: number;
    readonly output: number;
    readonly cache_read?: number;
    readonly cache_write?: number;
    readonly tiers?: readonly PriceTier[];
}

export interface PriceTier extends PriceEntry {
    readonly tier: { readonly type: "context"; readonly size: number };
}

export type ModelPriceProviders = Readonly<Record<string, Readonly<Record<string, PriceEntry>>>>;

export interface ModelPriceCache {
    readonly schema_version: typeof MODEL_PRICES_SCHEMA_VERSION;
    readonly fetched_at: string;
    readonly providers: ModelPriceProviders;
}

export interface ModelPriceFetch {
    (url: string, init?: RequestInit): Promise<Response>;
}

export interface RefreshModelPricesOptions {
    readonly url?: string;
    readonly fetch?: ModelPriceFetch;
    readonly path?: string;
    readonly now?: number;
    readonly signal?: AbortSignal;
}

export interface ModelPriceResult {
    readonly source: "fetched" | "cache" | "none";
    readonly refusal?: string;
}

export function modelPricesCachePath(home?: string): string {
    return join(veraRuntimeDirectoryIn(selectedVeraHome(home)), "model-prices.json");
}

const cachedModelPrices = createFileReadCache((path): ModelPriceCache | undefined => {
    try {
        return parseCache(JSON.parse(readRegularFileTextSync(path)));
    } catch {
        return undefined;
    }
});

export function readModelPriceCache(path = modelPricesCachePath()): ModelPriceCache | undefined {
    return cachedModelPrices(path);
}

/**
 * The listed price of one model at one prompt size. A context tier applies
 * when the prompt is larger than its size; the tier with the largest such
 * size wins. Unknown providers and models answer undefined.
 */
export function listedPricing(
    provider: string,
    model: string,
    inputTokens: number,
    path = modelPricesCachePath(),
): ModelPricing | undefined {
    const providers = readModelPriceCache(path)?.providers;
    if (providers === undefined || !Object.hasOwn(providers, provider)) return undefined;
    const models = providers[provider];
    if (models === undefined || !Object.hasOwn(models, model)) return undefined;
    const entry = models[model];
    if (entry === undefined) return undefined;
    let chosen: PriceTier | undefined;
    for (const tier of entry.tiers ?? []) {
        if (inputTokens > tier.tier.size
            && (chosen === undefined || tier.tier.size > chosen.tier.size)) {
            chosen = tier;
        }
    }
    return pricingOf(chosen ?? entry);
}

/** Reduces a models.dev answer to the hosted providers' priced models. */
export function reduceModelPriceList(body: unknown): ModelPriceProviders | undefined {
    const root = asRecord(body);
    if (root === undefined) return undefined;
    const providers: [string, Record<string, PriceEntry>][] = [];
    for (const provider of HOSTED_PROVIDERS) {
        if (!Object.hasOwn(root, provider)) continue;
        const models = asRecord(asRecord(root[provider])?.models);
        if (models === undefined) continue;
        const entries = priceEntries(
            Object.entries(models).map(([id, model]) => [id, asRecord(model)?.cost] as const),
        );
        if (entries.length > 0) providers.push([provider, Object.fromEntries(entries)]);
    }
    return providers.length === 0 ? undefined : Object.fromEntries(providers);
}

export async function refreshModelPrices(
    options: RefreshModelPricesOptions = {},
): Promise<ModelPriceResult> {
    const path = options.path ?? modelPricesCachePath();
    const now = options.now ?? Date.now();
    const cached = readModelPriceCache(path);
    const url = options.url ?? DEFAULT_MODEL_PRICES_URL;
    if (url === "") {
        return { source: cached === undefined ? "none" : "cache" };
    }
    if (cached !== undefined && isFresh(cached, now)) {
        return { source: "cache" };
    }
    const key = resolve(path);
    let pending = inFlight.get(key);
    if (pending === undefined) {
        pending = fetchAndStore(url, path, now, options).finally(() => {
            inFlight.delete(key);
        });
        inFlight.set(key, pending);
    }
    return pending;
}

const inFlight = new Map<string, Promise<ModelPriceResult>>();

async function fetchAndStore(
    url: string,
    path: string,
    now: number,
    options: RefreshModelPricesOptions,
): Promise<ModelPriceResult> {
    const cached = readModelPriceCache(path);
    const fetched = await fetchPrices(url, options);
    if (typeof fetched === "string") {
        return cached === undefined
            ? { source: "none", refusal: fetched }
            : { source: "cache", refusal: fetched };
    }
    try {
        writeModelPriceCache({
            schema_version: MODEL_PRICES_SCHEMA_VERSION,
            fetched_at: new Date(now).toISOString(),
            providers: fetched,
        }, path);
    } catch (error) {
        const refusal = error instanceof Error ? error.message : "model price cache write failed";
        return cached === undefined
            ? { source: "none", refusal }
            : { source: "cache", refusal };
    }
    return { source: "fetched" };
}

async function fetchPrices(
    url: string,
    options: RefreshModelPricesOptions,
): Promise<ModelPriceProviders | string> {
    const doFetch = options.fetch ?? globalThis.fetch;
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const signal = options.signal === undefined
        ? timeout
        : AbortSignal.any([timeout, options.signal]);
    try {
        const response = await doFetch(url, { signal });
        if (!response.ok) {
            return `model price list answered ${response.status}`;
        }
        const body = await readBounded(response);
        if (body === undefined) return "model price list is too large";
        const providers = reduceModelPriceList(JSON.parse(body));
        return providers ?? "model price list had no usable prices";
    } catch (error) {
        return error instanceof Error ? error.message : "model price fetch failed";
    }
}

async function readBounded(response: Response): Promise<string | undefined> {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body ?? []) {
        bytes += chunk.byteLength;
        if (bytes > MAX_LIST_BYTES) return undefined;
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
}

export function writeModelPriceCache(
    cache: ModelPriceCache,
    path = modelPricesCachePath(),
): void {
    const directory = dirname(path);
    const temporaryPath = join(directory, `.model-prices-${randomUUID()}.tmp`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(temporaryPath, `${JSON.stringify(cache, null, 2)}\n`);
    renameSync(temporaryPath, path);
}

function isFresh(cache: ModelPriceCache, now: number): boolean {
    const fetchedAt = Date.parse(cache.fetched_at);
    if (Number.isNaN(fetchedAt)) return false;
    const age = now - fetchedAt;
    return age >= 0 && age < MODEL_PRICES_FRESHNESS_MS;
}

function parseCache(value: unknown): ModelPriceCache | undefined {
    const cache = asRecord(value);
    if (cache === undefined
        || cache.schema_version !== MODEL_PRICES_SCHEMA_VERSION
        || typeof cache.fetched_at !== "string") {
        return undefined;
    }
    const providers = storedProviders(cache.providers);
    return providers === undefined
        ? undefined
        : {
            schema_version: MODEL_PRICES_SCHEMA_VERSION,
            fetched_at: cache.fetched_at,
            providers,
        };
}

function storedProviders(value: unknown): ModelPriceProviders | undefined {
    const record = asRecord(value);
    if (record === undefined) return undefined;
    const providers: [string, Record<string, PriceEntry>][] = [];
    for (const provider of HOSTED_PROVIDERS) {
        if (!Object.hasOwn(record, provider)) continue;
        const models = asRecord(record[provider]);
        if (models === undefined) continue;
        const entries = priceEntries(Object.entries(models));
        if (entries.length > 0) providers.push([provider, Object.fromEntries(entries)]);
    }
    return providers.length === 0 ? undefined : Object.fromEntries(providers);
}

function priceEntries(
    rows: readonly (readonly [string, unknown])[],
): [string, PriceEntry][] {
    const entries: [string, PriceEntry][] = [];
    for (const [id, cost] of rows) {
        const entry = parseEntry(asRecord(cost));
        if (entry !== undefined) entries.push([id, entry]);
    }
    return entries;
}

function parseEntry(cost: Record<string, unknown> | undefined): PriceEntry | undefined {
    if (cost === undefined) return undefined;
    const rates = parseRates(cost);
    if (rates === undefined) return undefined;
    const tiers = parseTiers(cost.tiers);
    return tiers.length === 0 ? rates : { ...rates, tiers };
}

function parseTiers(value: unknown): PriceTier[] {
    if (!Array.isArray(value)) return [];
    const tiers: PriceTier[] = [];
    for (const item of value) {
        const tier = asRecord(item);
        const bound = asRecord(tier?.tier);
        if (tier === undefined || bound === undefined || bound.type !== "context") continue;
        const size = bound.size;
        if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) continue;
        const rates = parseRates(tier);
        if (rates === undefined) continue;
        tiers.push({ ...rates, tier: { type: "context", size } });
    }
    return tiers.sort((left, right) => left.tier.size - right.tier.size);
}

function parseRates(record: Record<string, unknown>): PriceEntry | undefined {
    const input = rate(record.input);
    const output = rate(record.output);
    if (input === undefined || output === undefined) return undefined;
    const cacheRead = rate(record.cache_read);
    const cacheWrite = rate(record.cache_write);
    return {
        input,
        output,
        ...(cacheRead === undefined ? {} : { cache_read: cacheRead }),
        ...(cacheWrite === undefined ? {} : { cache_write: cacheWrite }),
    };
}

function rate(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? value
        : undefined;
}

function pricingOf(entry: PriceEntry): ModelPricing {
    return {
        input: entry.input,
        output: entry.output,
        ...(entry.cache_read === undefined ? {} : { cache: entry.cache_read }),
        ...(entry.cache_write === undefined ? {} : { cacheWrite: entry.cache_write }),
    };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
