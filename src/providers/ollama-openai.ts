import type { ChatMessages, ChatStreamChunk } from "@openrouter/sdk/models";

import type { ModelAdapter, ModelReasoningEffort } from "../model/types.ts";
import type { ProviderFailure } from "../model/provider-failure.ts";
import { buildModelRequest } from "../model/request-build.ts";
import {
    OpenRouterAdapter,
    type ChatProviderProfile,
} from "./openrouter.ts";
import type { OpenRouterChatRequest } from "./openrouter-wire.ts";
import type { FailedRequestCapture } from "./failed-request-capture.ts";
import { providerHttpDiagnostics, providerHttpError } from "./http-error.ts";
import { endpointRequest, normalizeOllamaHost, providerEndpointUrl } from "./endpoint-url.ts";

export { normalizeOllamaHost } from "./endpoint-url.ts";

export interface OllamaAdapterOptions {
    readonly host?: string;
    readonly preserveUrlCredentials?: boolean;
    readonly fetch?: (
        input: string | URL | Request,
        init?: RequestInit,
    ) => Promise<Response>;
    readonly log?: (
        entry: { readonly type: string } & Record<string, unknown>,
    ) => void;
    readonly captureFailedRequest?: FailedRequestCapture;
}

const OLLAMA_PROFILE: ChatProviderProfile = {
    provider: "ollama",
    api: "openai-chat-completions",
    supportsImageInput: false,
    reasoningEffort: ollamaReasoningEffort,
    classifyError: classifyOllamaError,
};

export function createOllamaAdapter(
    options: OllamaAdapterOptions = {},
): ModelAdapter {
    const fetchImplementation = options.fetch ?? globalThis.fetch;
    const host = normalizeOllamaHost(options.host ?? "http://127.0.0.1:11434", options.preserveUrlCredentials);
    const endpoint = providerEndpointUrl(host, "/v1/chat/completions");
    const thinking = new Map<string, boolean>();
    const log = options.log ?? (() => {});
    return new OpenRouterAdapter(
        async (request, signal) => {
            const supportsThinking = await resolveThinkingSupport(
                thinking,
                fetchImplementation,
                host,
                request.model,
                log,
                options.preserveUrlCredentials === true,
            );
            if (request.reasoning !== undefined && !supportsThinking) {
                log({
                    type: "ollama_reasoning_effort_dropped",
                    model: request.model,
                    effort: request.reasoning.effort,
                });
            }
            const init: RequestInit = {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: buildModelRequest(() => JSON.stringify(encodeRequest(request, supportsThinking))),
                signal,
            };
            const prepared = options.preserveUrlCredentials === true
                ? endpointRequest(endpoint, init) : { url: endpoint, init };
            const response = await fetchImplementation(prepared.url, prepared.init);
            if (!response.ok) {
                throw await providerHttpError("Ollama", response);
            }
            if (response.body === null) {
                throw new Error("Ollama returned an empty response body");
            }
            return decodeOpenAiSse(response.body);
        },
        undefined,
        OLLAMA_PROFILE,
        undefined,
        options.captureFailedRequest,
    );
}

async function resolveThinkingSupport(
    cache: Map<string, boolean>,
    fetchImplementation: (
        input: string | URL | Request,
        init?: RequestInit,
    ) => Promise<Response>,
    host: string,
    model: string,
    log: (
        entry: { readonly type: string } & Record<string, unknown>,
    ) => void,
    preserveUrlCredentials: boolean,
): Promise<boolean> {
    const cached = cache.get(model);
    if (cached !== undefined) return cached;
    let capabilities: readonly unknown[] | undefined;
    try {
        const url = providerEndpointUrl(host, "/api/show");
        const init: RequestInit = {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model }),
            signal: AbortSignal.timeout(750),
        };
        const prepared = preserveUrlCredentials ? endpointRequest(url, init) : { url, init };
        const response = await fetchImplementation(prepared.url, prepared.init);
        if (!response.ok) {
            log({
                type: "ollama_thinking_probe",
                model,
                thinking: "unknown",
                reason: `HTTP ${response.status}`,
            });
            return true;
        }
        const body = await response.json() as { capabilities?: unknown };
        if (!Array.isArray(body.capabilities)) {
            cache.set(model, true);
            log({
                type: "ollama_thinking_probe",
                model,
                thinking: "unknown",
                reason: "no capabilities field",
            });
            return true;
        }
        capabilities = body.capabilities;
    } catch (error) {
        log({
            type: "ollama_thinking_probe",
            model,
            thinking: "unknown",
            reason: error instanceof Error ? error.message : String(error),
        });
        return true;
    }
    const supported = capabilities.includes("thinking");
    cache.set(model, supported);
    log({
        type: "ollama_thinking_probe",
        model,
        thinking: supported,
        capabilities,
    });
    return supported;
}

function encodeRequest(
    request: OpenRouterChatRequest,
    supportsThinking: boolean,
): Record<string, unknown> {
    return {
        model: request.model,
        stream: true,
        stream_options: { include_usage: true },
        messages: request.messages.map(encodeOpenAiMessage),
        ...(request.maxTokens === undefined
            ? {}
            : { max_tokens: request.maxTokens }),
        ...(request.reasoning === undefined || !supportsThinking
            ? {}
            : { reasoning_effort: request.reasoning.effort }),
        ...(request.tools === undefined || request.tools.length === 0
            ? {}
            : { tools: request.tools }),
    };
}

export function encodeOpenAiMessage(
    message: ChatMessages,
): Record<string, unknown> {
    const value = message as unknown as Record<string, unknown>;
    return {
        role: value.role,
        content: encodeOpenAiContent(value.content),
        ...(value.name === undefined ? {} : { name: value.name }),
        ...(value.toolCallId === undefined
            ? {}
            : { tool_call_id: value.toolCallId }),
        ...(value.toolCalls === undefined
            ? {}
            : { tool_calls: value.toolCalls }),
        ...(value.reasoning === undefined
            ? {}
            : { reasoning: value.reasoning }),
    };
}

// The chat SDK field is imageUrl. These servers read image_url, and an
// empty lookup is decoded as base64 and fails the whole request.
function encodeOpenAiContent(content: unknown): unknown {
    if (!Array.isArray(content)) return content;
    return content.map((part) => {
        if (typeof part !== "object" || part === null || Array.isArray(part)) {
            return part;
        }
        const record = part as Record<string, unknown>;
        if (!Object.hasOwn(record, "imageUrl")) return part;
        const { imageUrl, ...rest } = record;
        return { ...rest, image_url: imageUrl };
    });
}

export async function* decodeOpenAiSse(
    body: ReadableStream<Uint8Array>,
    provider = "Ollama",
): AsyncIterable<ChatStreamChunk> {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let buffered = "";
    for await (const bytes of body) {
        buffered += decoder.decode(bytes, { stream: true });
        let match: RegExpExecArray | null;
        while ((match = /\r?\n\r?\n/.exec(buffered)) !== null) {
            const event = buffered.slice(0, match.index);
            buffered = buffered.slice(match.index + match[0].length);
            const chunk = parseOpenAiSseEvent(event, provider);
            if (chunk !== undefined) yield chunk;
        }
    }
    buffered += decoder.decode();
    if (buffered.trim().length > 0) {
        const chunk = parseOpenAiSseEvent(buffered, provider);
        if (chunk !== undefined) yield chunk;
    }
}

function parseOpenAiSseEvent(
    event: string,
    provider: string,
): ChatStreamChunk | undefined {
    const data = event.replace(/\r\n?/g, "\n").split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
    if (data.length === 0 || data === "[DONE]") return undefined;
    return normalizeChunk(JSON.parse(data), provider);
}

function normalizeChunk(value: unknown, provider: string): ChatStreamChunk {
    if (typeof value !== "object" || value === null) {
        throw new Error(`${provider} returned an invalid stream chunk`);
    }
    const chunk = value as Record<string, unknown>;
    const choices = Array.isArray(chunk.choices)
        ? chunk.choices.map((choice) => {
            const record = choice as Record<string, unknown>;
            const delta = record.delta as Record<string, unknown> | undefined;
            const reasoningContent = typeof delta?.reasoning_content === "string"
                ? delta.reasoning_content
                : undefined;
            return {
                ...record,
                ...(record.finish_reason === undefined
                    ? {}
                    : { finishReason: record.finish_reason }),
                ...(delta === undefined
                    ? {}
                    : {
                        delta: {
                            ...delta,
                            ...(reasoningContent === undefined
                                || delta?.reasoning !== undefined
                                ? {}
                                : { reasoning: reasoningContent }),
                            ...(delta.tool_calls === undefined
                                ? {}
                                : { toolCalls: delta.tool_calls }),
                        },
                    }),
            };
        })
        : [];
    // Pulled off the rest rather than overwritten: a provider that sends `"usage": null` would otherwise keep that null through the spread, and every reader downstream would have to.
    const { usage: rawUsage, ...rest } = chunk;
    const usage = rawUsage as Record<string, unknown> | null | undefined;
    return {
        ...rest,
        choices,
        ...(usage == null
            ? {}
            : {
                usage: {
                    promptTokens: usage.prompt_tokens,
                    completionTokens: usage.completion_tokens,
                    totalTokens: usage.total_tokens,
                    ...promptTokensDetails(usage),
                    ...completionTokensDetails(usage),
                    ...(typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0
                        ? { cost: usage.cost } : {}),
                },
            }),
    } as unknown as ChatStreamChunk;
}

// OpenAI-style servers report cache use under prompt_tokens_details; DeepSeek and DigitalOcean use their own fields.
function promptTokensDetails(
    usage: Record<string, unknown>,
): { promptTokensDetails?: { cachedTokens?: number; cacheWriteTokens?: number } } {
    const details = isRecord(usage.prompt_tokens_details)
        ? usage.prompt_tokens_details
        : {};
    const cachedTokens = count(details.cached_tokens)
        ?? count(usage.prompt_cache_hit_tokens)
        ?? count(usage.cache_read_input_tokens);
    const cacheWriteTokens = count(details.cache_write_tokens)
        ?? count(usage.cache_created_input_tokens);
    if (cachedTokens === undefined && cacheWriteTokens === undefined) return {};
    return {
        promptTokensDetails: {
            ...(cachedTokens === undefined ? {} : { cachedTokens }),
            ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
        },
    };
}

function completionTokensDetails(
    usage: Record<string, unknown>,
): { completionTokensDetails?: { reasoningTokens: number } } {
    const details = isRecord(usage.completion_tokens_details)
        ? usage.completion_tokens_details
        : {};
    const reasoningTokens = count(details.reasoning_tokens);
    return reasoningTokens === undefined
        ? {}
        : { completionTokensDetails: { reasoningTokens } };
}

function count(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? value
        : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeHost(value: string, preserveUrlCredentials = false): string {
    return normalizeOllamaHost(value, preserveUrlCredentials);
}

function ollamaReasoningEffort(effort: ModelReasoningEffort): string {
    return effort === "off" ? "none" : effort;
}

function classifyOllamaError(value: unknown): ProviderFailure {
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
    const kind = statusCode === 404 ? "not_found"
        : statusCode === 429 ? "rate_limit"
        : statusCode === 408 ? "timeout"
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
