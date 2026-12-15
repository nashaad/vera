import {
    readFreshProviderCatalogSnapshot,
    readProviderCatalogSnapshot,
    writeProviderCatalogSnapshot,
} from "./catalog-cache.ts";
import { mergeCatalogReleaseDates } from "./catalog-release-dates.ts";
import { LEVEL_LABELS, titleCase } from "./catalog-details.ts";
import { modelNameFromId } from "./model-names.ts";
import { EFFORT_LADDER } from "./effort-ladder.ts";
import { endpointRequest, responseContainsUrlSecrets } from "../providers/endpoint-url.ts";
import type {
    CatalogModel,
    ModelPricing,
    ProviderCatalog,
    ReasoningLevel,
} from "./catalog-shape.ts";

const PROVIDER = "openrouter";

const MODELS_ENDPOINT = "https://openrouter.ai/api/v1/models";

const DEFAULT_TIMEOUT_MS = 2500;

export interface OpenRouterCatalogRefreshOptions {
    readonly endpoint?: string;
    readonly endpointIdentity?: string;
    readonly cacheDir?: string;
    readonly timeoutMs?: number;
    readonly fetch?: typeof globalThis.fetch;
    readonly maxAgeMs?: number;
}

export type OpenRouterCatalogFailure = "unavailable" | "empty_response" | "persistence_failed";

export interface OpenRouterCatalogRefreshResult {
    readonly catalog: ProviderCatalog | undefined;
    readonly attempted: boolean;
    readonly failure?: OpenRouterCatalogFailure;
    /** Models already on disk that this refresh left in place. */
    readonly keptModels: number;
}

export async function refreshOpenRouterCatalog(
    options: OpenRouterCatalogRefreshOptions = {},
): Promise<ProviderCatalog | undefined> {
    return (await refreshOpenRouterCatalogResult(options)).catalog;
}

export async function refreshOpenRouterCatalogResult(
    options: OpenRouterCatalogRefreshOptions = {},
): Promise<OpenRouterCatalogRefreshResult> {
    const cacheOptions = options.cacheDir === undefined
        ? {}
        : { cacheDir: options.cacheDir };
    const endpoint = options.endpoint ?? MODELS_ENDPOINT;
    const identity = options.endpointIdentity ?? endpoint;
    const fresh = readFreshProviderCatalogSnapshot(
        PROVIDER,
        options.maxAgeMs ?? 0,
        cacheOptions,
        options.endpointIdentity,
    );
    if (fresh !== undefined && matchesEndpoint(fresh, identity)) {
        return { catalog: fresh, attempted: false, keptModels: 0 };
    }
    let raw: unknown;
    try {
        const init: RequestInit = { signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS) };
        const request = options.endpointIdentity === undefined ? { url: endpoint, init } : endpointRequest(endpoint, init);
        const response = await (options.fetch ?? globalThis.fetch)(request.url, request.init);
        if (!response.ok) {
            return keptOrFailure(cacheOptions, "unavailable", identity);
        }
        raw = await response.json();
    } catch {
        return keptOrFailure(cacheOptions, "unavailable", identity);
    }

    if (options.endpointIdentity !== undefined && options.endpoint !== undefined
        && responseContainsUrlSecrets(raw, options.endpoint)) {
        return keptOrFailure(cacheOptions, "unavailable", identity);
    }
    const fetched = normalizeOpenRouterModels(raw);
    if (fetched.models.length === 0) {
        return keptOrFailure(cacheOptions, "empty_response", identity);
    }
    const catalog = { ...mergeCatalogReleaseDates(fetched, cachedCatalog(cacheOptions, identity)), endpoint: identity };

    try {
        writeProviderCatalogSnapshot(catalog, cacheOptions);
    } catch {
        return keptOrFailure(cacheOptions, "persistence_failed", identity);
    }
    return { catalog, attempted: true, keptModels: 0 };
}

function keptOrFailure(
    options: { readonly cacheDir?: string },
    failure: OpenRouterCatalogFailure,
    endpoint: string,
): OpenRouterCatalogRefreshResult {
    const held = cachedCatalog(options, endpoint);
    return held === undefined
        ? { catalog: undefined, attempted: true, failure, keptModels: 0 }
        : { catalog: held, attempted: true, failure, keptModels: held.models.length };
}

function cachedCatalog(
    options: { readonly cacheDir?: string },
    endpoint: string,
): ProviderCatalog | undefined {
    const cached = readProviderCatalogSnapshot(PROVIDER, options);
    return cached.models.length === 0 || !matchesEndpoint(cached, endpoint) ? undefined : cached;
}

function matchesEndpoint(catalog: ProviderCatalog, endpoint: string): boolean {
    return catalog.endpoint === undefined || catalog.endpoint === endpoint;
}

export function normalizeOpenRouterModels(raw: unknown): ProviderCatalog {
    const data = isRecord(raw) && Array.isArray(raw.data) ? raw.data : [];
    const models: CatalogModel[] = [];
    for (const value of data) {
        const model = normalizeModel(value);
        if (model !== undefined) {
            models.push(model);
        }
    }
    return {
        schema_version: 2,
        provider: PROVIDER,
        fetched_at: new Date().toISOString(),
        models,
    };
}

function normalizeModel(value: unknown): CatalogModel | undefined {
    if (
        !isRecord(value)
        || typeof value.id !== "string"
        || value.id.length === 0
    ) {
        return undefined;
    }
    const parameters = Array.isArray(value.supported_parameters)
        ? value.supported_parameters.filter((entry): entry is string =>
            typeof entry === "string"
        )
        : [];
    if (!parameters.includes("tools")) {
        return undefined;
    }

    const imageSupport = readImageSupport(value.architecture);

    const label = typeof value.name === "string" && value.name.length > 0
        ? value.name
        : modelNameFromId(value.id);
    const description = summarize(value.description);
    const contextWindow = typeof value.context_length === "number"
        && Number.isSafeInteger(value.context_length)
        && value.context_length > 0
        ? value.context_length
        : undefined;
    const created = typeof value.created === "number"
            && Number.isSafeInteger(value.created)
            && value.created > 0
        ? value.created
        : undefined;

        const reasoning = readReasoning(
            value.reasoning,
            parameters.includes("reasoning")
                || parameters.includes("reasoning_effort"),
        );
        const pricing = readPricing(value.pricing);

        return {
            id: value.id,
            label,
            ...(imageSupport === undefined ? {} : { image_support: imageSupport }),
            ...(description === undefined ? {} : { description }),
            ...(contextWindow === undefined ? {} : { context_window: contextWindow }),
            ...(created === undefined ? {} : { created }),
            ...(pricing === undefined ? {} : { pricing }),
            tool_support: true,
        ...(reasoning.defaultLevel === undefined
            ? {}
            : { default_level: reasoning.defaultLevel }),
        ...(reasoning.levelsKnown === undefined
            ? {}
            : { levels_known: reasoning.levelsKnown }),
        levels: reasoning.levels,
    };
}

function readPricing(
    value: unknown,
): ModelPricing | undefined {
    if (!isRecord(value)) return undefined;
    const input = perMillion(value.prompt);
    const output = perMillion(value.completion);
    if (input === undefined || output === undefined) {
        return undefined;
    }
    const cache = perMillion(value.input_cache_read);
    const cacheWrite = perMillion(value.input_cache_write);
    return {
        input,
        output,
        ...(cache === undefined ? {} : { cache }),
        ...(cacheWrite === undefined ? {} : { cacheWrite }),
    };
}

function perMillion(value: unknown): number | undefined {
    if (typeof value !== "string" && typeof value !== "number") {
        return undefined;
    }
    const perToken = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(perToken) || perToken < 0) return undefined;
    const result = perToken * 1_000_000;
    return Number.isFinite(result)
        ? Math.round(result * 1_000_000_000) / 1_000_000_000
        : undefined;
}

interface ReasoningReading {
    readonly levels: readonly ReasoningLevel[];
    /** Present when the listing is the answer: an empty list means no effort, not an unknown one. */
    readonly levelsKnown?: true;
    readonly defaultLevel?: string;
}

function readReasoning(value: unknown, acceptsEffort: boolean): ReasoningReading {
    if (!acceptsEffort) {
        return { levels: [], levelsKnown: true };
    }
    const announced = isRecord(value) && Array.isArray(value.supported_efforts)
        ? value.supported_efforts.filter((entry): entry is string =>
            typeof entry === "string" && entry.length > 0
        )
        : undefined;
    if (announced === undefined || announced.length === 0) {
        // Accepts an effort but names none, so the levels stay unknown for
        // stored details to fill in rather than a table to guess from.
        return { levels: [] };
    }
    const efforts = announced.filter((entry) => entry !== "none");
    if (efforts.length === 0) {
        // It stated its vocabulary and Vera offers none of it. That is an answer.
        return { levels: [], levelsKnown: true };
    }
    const levels = strongestFirst(dedupe(efforts)).map((id) => ({
        id,
        label: LEVEL_LABELS[id] ?? titleCase(id),
    }));
    const declaredDefault = isRecord(value)
            && typeof value.default_effort === "string"
        ? value.default_effort
        : undefined;
    const defaultLevel =
        declaredDefault !== undefined
            && levels.some((level) => level.id === declaredDefault)
            ? declaredDefault
            : undefined;
    return {
        levels,
        ...(defaultLevel === undefined ? {} : { defaultLevel }),
    };
}

function dedupe(ids: readonly string[]): readonly string[] {
    return [...new Set(ids)];
}

function strongestFirst(ids: readonly string[]): readonly string[] {
    const ladder: readonly string[] = EFFORT_LADDER;
    const known = ladder.filter((level) => ids.includes(level)).reverse();
    const unknown = ids.filter((id) => !ladder.includes(id));
    return [...known, ...unknown];
}

function readImageSupport(architecture: unknown): boolean | undefined {
    if (!isRecord(architecture)) {
        return undefined;
    }
    const modalities = architecture.input_modalities;
    if (!Array.isArray(modalities) || modalities.length === 0) {
        return undefined;
    }
    const named = modalities.filter((entry): entry is string =>
        typeof entry === "string"
    );
    return named.length === 0 ? undefined : named.includes("image");
}

const DESCRIPTION_MAX_LENGTH = 96;

function summarize(value: unknown): string | undefined {
    if (typeof value !== "string") {
        return undefined;
    }
    const text = plainText(value);
    if (text.length === 0) {
        return undefined;
    }
    const sentence = text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
    return sentence.length > DESCRIPTION_MAX_LENGTH
        ? `${sentence.slice(0, DESCRIPTION_MAX_LENGTH - 1).trimEnd()}…`
        : sentence;
}

function plainText(markdown: string): string {
    return markdown
        .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replaceAll(/<(https?:\/\/[^>]*)>/g, "$1")
        .replaceAll(/[*_`]/g, "")
        .replaceAll(/\s+/g, " ")
        .trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
