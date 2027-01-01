import type { ModelAdapter } from "../model/types.ts";
import type { ProviderFailure } from "../model/provider-failure.ts";
import { buildModelRequest } from "../model/request-build.ts";
import type { ImageSupportLookup } from "../model/image-support.ts";
import {
    OpenAICompatibleAdapter,
    type ChatProviderProfile,
} from "./openai-compatible.ts";
import type { OpenRouterChatRequest } from "./openrouter-wire.ts";
import type { FailedRequestCapture } from "./failed-request-capture.ts";
import { decodeOpenAiSse, encodeOpenAiMessage } from "./ollama-openai.ts";
import { providerEndpointUrl } from "./endpoint-url.ts";
import type { EffectiveCatalogOptions } from "../model/catalog.ts";
import { listedEffort } from "../model/effort-levels.ts";
import { readModelDetails } from "../model/price-list.ts";
import type { ProviderCacheDefinition } from "./definitions.ts";
import {
    enableThinkingFromEffort,
    joinSettingsOverlay,
    overlayWireForEffort,
    type SettingsOverlay,
} from "../model/settings-overlay.ts";
import { providerHttpDiagnostics, providerHttpError } from "./http-error.ts";

export interface CustomOpenAIAdapterOptions {
    readonly provider: string;
    readonly baseUrl: string;
    readonly apiKey?: string;
    readonly supportsImageInput?: boolean;
    /** Only for a provider declared in config.json, never a shipped one. */
    readonly sendVeraHeaders?: boolean;
    readonly imageSupport?: ImageSupportLookup;
    readonly requestLayers?: readonly string[];
    /** Absent means the server caches on its own and is sent no key. */
    readonly cache?: ProviderCacheDefinition;
    /** Test seam. Absent reads the shipped overlay. */
    readonly overlay?: SettingsOverlay;
    /** Test seam. Absent reads the default provider catalog cache. */
    readonly cacheDir?: string;
    /** Test seam. Absent reads the default stored models.dev file. */
    readonly modelPricesPath?: string;
    readonly fetch?: (
        input: string | URL | Request,
        init?: RequestInit,
    ) => Promise<Response>;
    readonly captureFailedRequest?: FailedRequestCapture;
}

export function createCustomOpenAIAdapter(
    options: CustomOpenAIAdapterOptions,
): ModelAdapter {
    const fetchImplementation = options.fetch ?? globalThis.fetch;
    const endpoint = providerEndpointUrl(options.baseUrl, "/chat/completions");
    const profile: ChatProviderProfile = {
        provider: options.provider,
        api: "openai-chat-completions",
        ...(options.supportsImageInput === undefined
            ? {}
            : { supportsImageInput: options.supportsImageInput }),
        supportsBodyExtensions: true,
        reasoningEffort: (effort) => effort,
        classifyError: classifyCustomProviderError,
    };

    const lookup: EffectiveCatalogOptions = {
        ...(options.overlay === undefined ? {} : { overlay: options.overlay }),
        ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
        ...(options.modelPricesPath === undefined ? {} : { modelPricesPath: options.modelPricesPath }),
    };

    return new OpenAICompatibleAdapter(
        async (request, signal) => {
            const response = await fetchImplementation(endpoint, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    ...(options.apiKey === undefined
                        ? {}
                        : { authorization: `Bearer ${options.apiKey}` }),
                    ...affinityHeader(options.cache, request.cacheKey),
                    ...(options.sendVeraHeaders === true ? veraHeaders(request, options.cache) : {}),
                },
                body: buildModelRequest(() => JSON.stringify(encodeRequest(
                    request,
                    options.requestLayers ?? [],
                    options.provider,
                    lookup,
                    options.cache,
                ))),
                signal,
            });
            if (!response.ok) {
                throw await providerHttpError(options.provider, response);
            }
            if (response.body === null) {
                throw new Error(`${options.provider} returned an empty response body`);
            }
            return decodeOpenAiSse(response.body, options.provider);
        },
        undefined,
        profile,
        undefined,
        options.captureFailedRequest,
        options.imageSupport,
    );
}

function encodeRequest(
    request: OpenRouterChatRequest,
    layers: readonly string[],
    provider: string,
    lookup: EffectiveCatalogOptions,
    cache?: ProviderCacheDefinition,
): Record<string, unknown> {
    const reasoning = request.reasoning?.effort;
    const renameReasoning = layers.includes("reasoning-content")
        || readModelDetails(provider, request.model, lookup.modelPricesPath)?.reasoning_field === "reasoning_content";
    const messages = request.messages.map((message) => {
        const encoded = encodeOpenAiMessage(message);
        if (!renameReasoning || encoded.reasoning === undefined) {
            return encoded;
        }
        const { reasoning: reasoningContent, ...rest } = encoded;
        return { ...rest, reasoning_content: reasoningContent };
    });
    const overlayRow = joinSettingsOverlay({
        provider,
        listingId: request.model,
        ...(lookup.overlay === undefined ? {} : { overlay: lookup.overlay }),
    });
    const reasoningFields = overlayThinkingFields(reasoning, overlayRow)
        ?? (layers.includes("thinking-object")
            ? thinkingObjectFields(provider, request.model, reasoning, lookup)
            : catalogThinkingFields(provider, request.model, reasoning, lookup));
    return {
        ...(request.bodyExtensions ?? {}),
        model: request.model,
        stream: true,
        stream_options: { include_usage: true },
        messages,
        ...(request.maxTokens === undefined
            ? {}
            : layers.includes("completion-token-field")
                ? { max_completion_tokens: request.maxTokens }
                : { max_tokens: request.maxTokens }),
        ...reasoningFields,
        ...(request.tools === undefined || request.tools.length === 0
            ? {}
            : { tools: request.tools }),
        ...(cache?.mode === "key" && request.cacheKey !== undefined
            ? { prompt_cache_key: request.cacheKey }
            : {}),
    };
}

function affinityHeader(
    cache: ProviderCacheDefinition | undefined,
    cacheKey: string | undefined,
): Record<string, string> {
    if (cache?.affinity_header === undefined || cacheKey === undefined) return {};
    return { [cache.affinity_header]: cacheKey };
}

function veraHeaders(
    request: OpenRouterChatRequest,
    cache: ProviderCacheDefinition | undefined,
): Record<string, string> {
    const sessionId = request.cacheKey ?? request.sessionId;
    // The affinity header already carries the cache key; a second spelling would join the two values.
    const alreadySent = request.cacheKey !== undefined
        && cache?.affinity_header?.toLowerCase() === "x-session-id";
    return {
        ...(request.requestRole === undefined ? {} : { "x-vera-role": request.requestRole }),
        ...(sessionId === undefined || alreadySent ? {} : { "x-session-id": sessionId }),
    };
}

function catalogThinkingFields(
    provider: string,
    model: string,
    effort: string | undefined,
    lookup: EffectiveCatalogOptions,
): Record<string, unknown> {
    if (effort === undefined) return {};
    const listed = listedEffort(provider, model, effort, lookup);
    return listed === undefined ? {} : { reasoning_effort: listed.wire };
}

function overlayThinkingFields(
    effort: string | undefined,
    row: ReturnType<typeof joinSettingsOverlay>,
): Record<string, unknown> | undefined {
    if (row === undefined) return undefined;
    if (row.thinking.request_layer === "enable-thinking-kwargs") {
        const enabled = enableThinkingFromEffort(effort);
        if (enabled === undefined) return {};
        return { chat_template_kwargs: { enable_thinking: enabled } };
    }
    const wire = overlayWireForEffort(row, effort);
    if (wire === undefined) return {};
    return { reasoning_effort: wire };
}

function thinkingObjectFields(
    provider: string,
    model: string,
    effort: string | undefined,
    lookup: EffectiveCatalogOptions,
): Record<string, unknown> {
    if (effort === undefined) return {};
    const listed = listedEffort(provider, model, effort, lookup);
    if (listed === undefined) return {};
    if (listed.id === "off") return { thinking: { type: "disabled" } };
    return {
        thinking: { type: "enabled" },
        reasoning_effort: listed.wire,
    };
}

function classifyCustomProviderError(value: unknown): ProviderFailure {
    const message = value instanceof Error ? value.message : String(value);
    const statusCode = typeof value === "object" && value !== null
            && typeof (value as { status?: unknown }).status === "number"
        ? (value as { status: number }).status
        : undefined;
    if (statusCode === undefined) {
        return { kind: "connection", resolution: "retry", message };
    }
    if (statusCode >= 500) {
        return {
            kind: "server",
            resolution: "retry",
            message,
            statusCode,
            ...providerHttpDiagnostics(value),
        };
    }
    const kind = statusCode === 401 || statusCode === 403 ? "authentication"
        : statusCode === 404 ? "not_found"
        : statusCode === 408 ? "timeout"
        : statusCode === 429 ? "rate_limit"
        : "invalid_request";
    return {
        kind,
        resolution: statusCode === 408 || statusCode === 429
            ? "retry"
            : "user_action",
        message,
        statusCode,
        ...providerHttpDiagnostics(value),
    };
}
