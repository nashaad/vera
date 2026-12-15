import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
    selectedVeraHome,
    veraRuntimeDirectoryIn,
} from "../profile-paths.ts";
import { knownProviderDefinition, storedModelSources } from "../providers/configured-definition.ts";
import {
    shippedModelSources,
    type ProviderDefinition,
} from "../providers/definitions.ts";
import { runtimePath } from "../release/runtime-path.ts";
import { createFileReadCache } from "../store/read-cache.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";
import type { ModelPricing } from "./catalog-shape.ts";
import {
    parseStoredModelProviders,
    projectModelDetails,
    type ModelDetails,
    type ModelPriceProviders,
    type PriceEntry,
    type PriceTier,
} from "./model-details.ts";
import { projectResponseBody } from "./model-details-worker-client.ts";

export type {
    ModelDetails,
    ModelLimits,
    ModelPriceProviders,
    ModelReasoningOption,
    PriceEntry,
    PriceTier,
} from "./model-details.ts";

export const DEFAULT_MODEL_PRICES_URL = "https://models.dev/api.json";

export const MODEL_PRICES_SCHEMA_VERSION = 2;

export const MODEL_PRICES_FRESHNESS_MS = 24 * 60 * 60 * 1_000;

const MODEL_DETAILS_CACHE_VERSION = 1;
const FAILED_RETRY_MS = 10 * 60 * 1_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_ETAG_LENGTH = 512;

export const SHIPPED_MODEL_DETAILS_PATH = runtimePath(
    fileURLToPath(new URL("../../config/model-details/models.json", import.meta.url)),
    "config/model-details/models.json",
);

export type ModelAttemptResult = "success" | "failure";

export interface ModelPriceCache {
    readonly schema_version: typeof MODEL_PRICES_SCHEMA_VERSION;
    readonly fetched_at: string;
    readonly attempted_at?: string;
    readonly last_attempt?: ModelAttemptResult;
    readonly details_version?: number;
    readonly etag?: string;
    readonly source_url?: string;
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
    /** Bypass the freshness window when the user asks to refresh. */
    readonly force?: boolean;
}

export interface ModelPriceResult {
    readonly source: "fetched" | "cache" | "none";
    readonly refusal?: string;
}

interface StoredModelPriceState {
    readonly schema_version: typeof MODEL_PRICES_SCHEMA_VERSION;
    readonly fetched_at?: string;
    readonly attempted_at?: string;
    readonly last_attempt?: ModelAttemptResult;
    readonly details_version?: number;
    readonly etag?: string;
    readonly source_url?: string;
    readonly providers?: ModelPriceProviders;
}

interface ShippedModelData {
    readonly generatedAtMs: number;
    readonly providers: ModelPriceProviders;
}

export function modelPricesCachePath(home?: string): string {
    return join(veraRuntimeDirectoryIn(selectedVeraHome(home)), "model-prices.json");
}

const cachedStates = createFileReadCache((path): StoredModelPriceState | undefined => {
    try {
        return parseStoredState(JSON.parse(readRegularFileTextSync(path)));
    } catch {
        return undefined;
    }
});

const cachedShippedModelData = createFileReadCache((path): ShippedModelData | undefined => {
    try {
        const document = asRecord(JSON.parse(readRegularFileTextSync(path)));
        if (document === undefined || document.schema_version !== MODEL_PRICES_SCHEMA_VERSION) {
            return undefined;
        }
        const providers = parseStoredModelProviders(document.providers, shippedModelSources());
        if (providers === undefined) return undefined;
        return {
            generatedAtMs: timestampMs(document.generated_at) ?? 0,
            providers,
        };
    } catch {
        return undefined;
    }
});

export function readModelPriceCache(path = modelPricesCachePath()): ModelPriceCache | undefined {
    return cacheFromState(cachedStates(path));
}

/**
 * One model's stored details and rates. An exact entry for the id wins. A
 * dated snapshot with no entry of its own takes the base id's details, minus
 * cost, because a snapshot may be priced differently.
 */
export function readModelDetails(
    provider: string,
    model: string,
    path: string | null = modelPricesCachePath(),
    shippedPath = SHIPPED_MODEL_DETAILS_PATH,
    definition: ProviderDefinition | undefined = knownProviderDefinition(provider),
): ModelDetails | undefined {
    const exact = lookupModelDetails(provider, model, path, shippedPath, definition);
    if (exact !== undefined) return exact;
    const snapshot = datedSnapshot(model);
    if (snapshot === undefined) return undefined;
    const base = lookupModelDetails(provider, snapshot.base, path, shippedPath, definition);
    if (base === undefined) return undefined;
    return snapshotDetails(base, snapshot.date);
}

const DATED_SNAPSHOT = /^(.+)-(?:(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])|(\d{4})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01]))$/;

/** The base id and the date (YYYY-MM-DD) of a dated snapshot id such as gpt-4.1-mini-2025-04-14. */
export function datedSnapshot(id: string): { readonly base: string; readonly date: string } | undefined {
    const match = DATED_SNAPSHOT.exec(id);
    if (match === null) return undefined;
    const [, base, y1, m1, d1, y2, m2, d2] = match;
    const date = y1 !== undefined
        ? `${y1}-${m1}-${d1}`
        : `${y2}-${m2}-${d2}`;
    return { base: base!, date: date! };
}

function snapshotDetails(base: ModelDetails, date: string): ModelDetails {
    const { input: _input, output: _output, cache_read: _read, cache_write: _write, tiers: _tiers, ...rest } = base;
    return base.name === undefined ? rest : { ...rest, name: `${base.name} ${date}` };
}

function lookupModelDetails(
    provider: string,
    model: string,
    path: string | null,
    shippedPath: string,
    definition: ProviderDefinition | undefined,
): ModelDetails | undefined {
    const source = definition?.model_source;
    if (source === undefined) return undefined;
    const state = path === null ? undefined : cachedStates(path);
    const cache = cacheFromState(state);
    const shipped = cachedShippedModelData(shippedPath);
    const shippedEntry = shipped === undefined
        ? undefined
        : modelEntry(shipped.providers, source, model);
    if (cache === undefined) return shippedEntry;
    const cacheEntry = modelEntry(cache.providers, source, model);
    if (state?.details_version !== MODEL_DETAILS_CACHE_VERSION) {
        if (cacheEntry === undefined) return shippedEntry;
        if (shippedEntry === undefined) return cacheEntry;
        return mergeLegacyEntry(cacheEntry, shippedEntry);
    }
    const cacheTime = timestampMs(cache.fetched_at);
    if (shipped !== undefined
        && (cacheTime === undefined || shipped.generatedAtMs > cacheTime)) {
        return shippedEntry;
    }
    return cacheEntry;
}

export function modelDataAvailable(
    path = modelPricesCachePath(),
    shippedPath = SHIPPED_MODEL_DETAILS_PATH,
): boolean {
    return readModelPriceCache(path) !== undefined
        || cachedShippedModelData(shippedPath) !== undefined;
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
    const entry = readModelDetails(provider, model, path, SHIPPED_MODEL_DETAILS_PATH);
    if (entry === undefined || entry.input === undefined || entry.output === undefined) {
        return undefined;
    }
    let chosen: PriceTier | undefined;
    for (const tier of entry.tiers ?? []) {
        if (inputTokens > tier.tier.size
            && (chosen === undefined || tier.tier.size > chosen.tier.size)) {
            chosen = tier;
        }
    }
    const base: PriceEntry = {
        input: entry.input,
        output: entry.output,
        ...(entry.cache_read === undefined ? {} : { cache_read: entry.cache_read }),
        ...(entry.cache_write === undefined ? {} : { cache_write: entry.cache_write }),
    };
    return pricingOf(chosen ?? base);
}

/** Reduces a models.dev answer to the definition-backed providers' models. */
export function reduceModelPriceList(body: unknown): ModelPriceProviders | undefined {
    return projectModelDetails(body, storedModelSources());
}

export async function refreshModelPrices(
    options: RefreshModelPricesOptions = {},
): Promise<ModelPriceResult> {
    const path = options.path ?? modelPricesCachePath();
    const key = resolve(path);
    const existing = inFlight.get(key);
    if (existing !== undefined) return existing;
    let pending: Promise<ModelPriceResult>;
    pending = runRefresh(path, options).finally(() => {
        if (inFlight.get(key) === pending) inFlight.delete(key);
    });
    inFlight.set(key, pending);
    return pending;
}

const inFlight = new Map<string, Promise<ModelPriceResult>>();

async function runRefresh(
    path: string,
    options: RefreshModelPricesOptions,
): Promise<ModelPriceResult> {
    const url = options.url ?? DEFAULT_MODEL_PRICES_URL;
    const state = cachedStates(path);
    const cached = cacheFromState(state);
    if (url === "") return cacheResult(cached);

    const now = options.now ?? Date.now();
    if (!options.force && lastAttemptFresh(state, now)) return cacheResult(cached);
    const attemptedAt = new Date(now).toISOString();
    const attempted: StoredModelPriceState = {
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        ...(state?.fetched_at === undefined ? {} : { fetched_at: state.fetched_at }),
        attempted_at: attemptedAt,
        last_attempt: "failure",
        ...(state?.details_version === undefined ? {} : { details_version: state.details_version }),
        ...(state?.etag === undefined ? {} : { etag: state.etag }),
        ...(state?.source_url === undefined ? {} : { source_url: state.source_url }),
        ...(state?.providers === undefined ? {} : { providers: state.providers }),
    };
    try {
        writeStoredState({ ...attempted, providers: attempted.providers ?? {} }, path);
    } catch (error) {
        return refused(cached, errorMessage(error, "model price cache write failed"));
    }

    const sentEtag = state?.details_version === MODEL_DETAILS_CACHE_VERSION
        && state.source_url === url
        && storedModelSources().every((source) => cached?.providers !== undefined && Object.hasOwn(cached.providers, source))
        ? state.etag
        : undefined;
    const fetched = await fetchPrices(url, options, sentEtag);
    if (fetched.kind === "refusal") return refused(cached, fetched.refusal);
    if (fetched.kind === "not-modified") {
        if (cached === undefined || sentEtag === undefined) {
            return refused(cached, "model price list answered 304 without cached data");
        }
        const etag = fetched.etag ?? state?.etag;
        try {
            writeModelPriceCache({
                schema_version: MODEL_PRICES_SCHEMA_VERSION,
                fetched_at: attemptedAt,
                attempted_at: attemptedAt,
                last_attempt: "success",
                details_version: MODEL_DETAILS_CACHE_VERSION,
                ...(etag === undefined ? {} : { etag }),
                source_url: url,
                providers: cached.providers,
            }, path);
        } catch (error) {
            return refused(cached, errorMessage(error, "model price cache write failed"));
        }
        return { source: "cache" };
    }
    try {
        writeModelPriceCache({
            schema_version: MODEL_PRICES_SCHEMA_VERSION,
            fetched_at: attemptedAt,
            attempted_at: attemptedAt,
            last_attempt: "success",
            details_version: MODEL_DETAILS_CACHE_VERSION,
            ...(fetched.etag === undefined ? {} : { etag: fetched.etag }),
            source_url: url,
            providers: fetched.providers,
        }, path);
    } catch (error) {
        return refused(cached, errorMessage(error, "model price cache write failed"));
    }
    return { source: "fetched" };
}

type FetchOutcome =
    | { readonly kind: "not-modified"; readonly etag?: string }
    | { readonly kind: "data"; readonly providers: ModelPriceProviders; readonly etag?: string }
    | { readonly kind: "refusal"; readonly refusal: string };

async function fetchPrices(
    url: string,
    options: RefreshModelPricesOptions,
    sentEtag: string | undefined,
): Promise<FetchOutcome> {
    const doFetch = options.fetch ?? globalThis.fetch;
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const signal = options.signal === undefined
        ? timeout
        : AbortSignal.any([timeout, options.signal]);
    const headers: Record<string, string> = {};
    if (sentEtag !== undefined) headers["If-None-Match"] = sentEtag;
    try {
        const response = await doFetch(url, { signal, headers });
        if (response.status === 304) {
            return { kind: "not-modified", etag: validEtag(response.headers.get("etag")) };
        }
        if (!response.ok) {
            return { kind: "refusal", refusal: `model price list answered ${response.status}` };
        }
        const outcome = await projectResponseBody(response, storedModelSources(), signal);
        if (outcome.kind === "refusal") return outcome;
        return {
            kind: "data",
            providers: outcome.providers,
            etag: validEtag(response.headers.get("etag")),
        };
    } catch (error) {
        return { kind: "refusal", refusal: errorMessage(error, "model price fetch failed") };
    }
}

export function writeModelPriceCache(
    cache: ModelPriceCache,
    path = modelPricesCachePath(),
): void {
    writeStoredState({
        schema_version: cache.schema_version,
        fetched_at: cache.fetched_at,
        ...(cache.attempted_at === undefined ? {} : { attempted_at: cache.attempted_at }),
        ...(cache.last_attempt === undefined ? {} : { last_attempt: cache.last_attempt }),
        ...(cache.details_version === undefined ? {} : { details_version: cache.details_version }),
        ...(cache.etag === undefined ? {} : { etag: cache.etag }),
        ...(cache.source_url === undefined ? {} : { source_url: cache.source_url }),
        providers: cache.providers,
    }, path);
}

function writeStoredState(state: StoredModelPriceState, path: string): void {
    const directory = dirname(path);
    const temporaryPath = join(directory, `.model-prices-${randomUUID()}.tmp`);
    mkdirSync(directory, { recursive: true });
    const document = {
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        ...(state.fetched_at === undefined ? {} : { fetched_at: state.fetched_at }),
        ...(state.attempted_at === undefined ? {} : { attempted_at: state.attempted_at }),
        ...(state.last_attempt === undefined ? {} : { last_attempt: state.last_attempt }),
        ...(state.details_version === undefined ? {} : { details_version: state.details_version }),
        ...(state.etag === undefined ? {} : { etag: state.etag }),
        ...(state.source_url === undefined ? {} : { source_url: state.source_url }),
        providers: state.providers ?? {},
    };
    writeFileSync(temporaryPath, `${JSON.stringify(document, null, 2)}\n`);
    renameSync(temporaryPath, path);
}

function parseStoredState(value: unknown): StoredModelPriceState | undefined {
    const record = asRecord(value);
    if (record === undefined || record.schema_version !== MODEL_PRICES_SCHEMA_VERSION) {
        return undefined;
    }
    const fetchedAt = typeof record.fetched_at === "string" ? record.fetched_at : undefined;
    const attemptedAt = typeof record.attempted_at === "string" ? record.attempted_at : undefined;
    const lastAttempt = record.last_attempt === "failure"
        ? "failure" as const
        : record.last_attempt === "success"
            ? "success" as const
            : undefined;
    const detailsVersion = record.details_version === MODEL_DETAILS_CACHE_VERSION
        ? MODEL_DETAILS_CACHE_VERSION
        : undefined;
    const etag = validEtag(record.etag);
    const sourceUrl = typeof record.source_url === "string" && record.source_url.length > 0
        ? record.source_url
        : undefined;
    const providers = parseStoredModelProviders(record.providers, storedModelSources());
    if (providers === undefined) {
        if (attemptedAt === undefined) return undefined;
        return {
            schema_version: MODEL_PRICES_SCHEMA_VERSION,
            ...(fetchedAt === undefined ? {} : { fetched_at: fetchedAt }),
            attempted_at: attemptedAt,
            ...(lastAttempt === undefined ? {} : { last_attempt: lastAttempt }),
            ...(detailsVersion === undefined ? {} : { details_version: detailsVersion }),
            ...(etag === undefined ? {} : { etag }),
            ...(sourceUrl === undefined ? {} : { source_url: sourceUrl }),
        };
    }
    if (fetchedAt === undefined) return undefined;
    return {
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        fetched_at: fetchedAt,
        ...(attemptedAt === undefined ? {} : { attempted_at: attemptedAt }),
        ...(lastAttempt === undefined ? {} : { last_attempt: lastAttempt }),
        ...(detailsVersion === undefined ? {} : { details_version: detailsVersion }),
        ...(etag === undefined ? {} : { etag }),
        ...(sourceUrl === undefined ? {} : { source_url: sourceUrl }),
        providers,
    };
}

function cacheFromState(state: StoredModelPriceState | undefined): ModelPriceCache | undefined {
    if (state === undefined || state.providers === undefined || state.fetched_at === undefined) {
        return undefined;
    }
    return {
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        fetched_at: state.fetched_at,
        ...(state.attempted_at === undefined ? {} : { attempted_at: state.attempted_at }),
        ...(state.last_attempt === undefined ? {} : { last_attempt: state.last_attempt }),
        ...(state.details_version === undefined ? {} : { details_version: state.details_version }),
        ...(state.etag === undefined ? {} : { etag: state.etag }),
        ...(state.source_url === undefined ? {} : { source_url: state.source_url }),
        providers: state.providers,
    };
}

function modelEntry(
    providers: ModelPriceProviders | undefined,
    provider: string,
    model: string,
): ModelDetails | undefined {
    if (providers === undefined || !Object.hasOwn(providers, provider)) return undefined;
    const models = providers[provider];
    if (models === undefined || !Object.hasOwn(models, model)) return undefined;
    return models[model];
}

function mergeLegacyEntry(cachedEntry: ModelDetails, shippedEntry: ModelDetails): ModelDetails {
    const detail = shippedEntry.name ?? cachedEntry.name;
    const reasoning = shippedEntry.reasoning_options ?? cachedEntry.reasoning_options;
    const limits = shippedEntry.limits ?? cachedEntry.limits;
    const modalities = shippedEntry.input_modalities ?? cachedEntry.input_modalities;
    const outputModalities = shippedEntry.output_modalities ?? cachedEntry.output_modalities;
    const reasoningField = shippedEntry.reasoning_field ?? cachedEntry.reasoning_field;
    const toolCall = shippedEntry.tool_call ?? cachedEntry.tool_call;
    return {
        ...(cachedEntry.input === undefined ? {} : { input: cachedEntry.input }),
        ...(cachedEntry.output === undefined ? {} : { output: cachedEntry.output }),
        ...(cachedEntry.cache_read === undefined ? {} : { cache_read: cachedEntry.cache_read }),
        ...(cachedEntry.cache_write === undefined ? {} : { cache_write: cachedEntry.cache_write }),
        ...(cachedEntry.tiers === undefined ? {} : { tiers: cachedEntry.tiers }),
        ...(detail === undefined ? {} : { name: detail }),
        ...(reasoning === undefined ? {} : { reasoning_options: reasoning }),
        ...(limits === undefined ? {} : { limits }),
        ...(modalities === undefined ? {} : { input_modalities: modalities }),
        ...(outputModalities === undefined ? {} : { output_modalities: outputModalities }),
        ...(reasoningField === undefined ? {} : { reasoning_field: reasoningField }),
        ...(toolCall === undefined ? {} : { tool_call: toolCall }),
    };
}

function lastAttemptFresh(state: StoredModelPriceState | undefined, now: number): boolean {
    if (state === undefined) return false;
    const legacyCache = state.providers !== undefined
        && state.details_version !== MODEL_DETAILS_CACHE_VERSION;
    const raw = state.attempted_at ?? (legacyCache ? undefined : state.fetched_at);
    if (raw === undefined) return false;
    const attemptedAt = timestampMs(raw);
    if (attemptedAt === undefined) return false;
    const interval = state.last_attempt === "failure" ? FAILED_RETRY_MS : MODEL_PRICES_FRESHNESS_MS;
    const age = now - attemptedAt;
    return age >= 0 && age < interval;
}

function timestampMs(value: unknown): number | undefined {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "string") return undefined;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
}

function cacheResult(cached: ModelPriceCache | undefined): ModelPriceResult {
    return { source: cached === undefined ? "none" : "cache" };
}

function refused(cached: ModelPriceCache | undefined, refusal: string): ModelPriceResult {
    return {
        source: cached === undefined ? "none" : "cache",
        refusal,
    };
}

function validEtag(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (
        trimmed.length === 0
        || trimmed.length > MAX_ETAG_LENGTH
        || /[\u0000-\u001f\u007f]/.test(trimmed)
    ) {
        return undefined;
    }
    return trimmed;
}

function errorMessage(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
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
