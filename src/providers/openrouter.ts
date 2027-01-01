import type { ChatMessages, ChatRequestEffort } from "@openrouter/sdk/models";

import { loadOpenRouterSdk, loadedOpenRouterErrors } from "./openrouter-sdk.ts";
import { classifyOpenRouterError } from "./openrouter-error-classifier.ts";
import { OpenRouterStreamDecoder } from "./openrouter-stream.ts";
import type {
    FailedRequestCapture,
    FailedRequestOutcome,
} from "./failed-request-capture.ts";
import { ProviderFailureError } from "../model/provider-failure.ts";
import type { ProviderFailure } from "../model/provider-failure.ts";
import type {
    OpenRouterAllowanceGuard,
    OpenRouterAllowanceRequest,
} from "./openrouter-allowance-guard.ts";
import {
    effortSubstitutionNotice,
    resolveReasoningSelection,
} from "../model/reasoning-effort.ts";
import type { EffortLevelsLookup } from "../model/effort-levels.ts";
import type { ImageSupportLookup } from "../model/image-support.ts";
import { ModelEventStream } from "../model/stream.ts";
import { cacheRetention, promptCacheKey } from "../model/prompt-cache.ts";
import { transformMessages } from "../model/transform.ts";
import { buildModelRequest, requestBuildFailure } from "../model/request-build.ts";
import {
    encodeOpenRouterMessages,
    encodeOpenRouterTools,
    modelNamespace,
    normalizeOpenRouterToolCallId,
    openRouterCompatibility,
    type OpenRouterChatRequest,
    type SendOpenRouterChat,
} from "./openrouter-wire.ts";
import type {
    AssistantMessage,
    ModelAdapter,
    ModelRequest,
    ModelReasoningEffort,
    ModelSource,
} from "../model/types.ts";
import { openRouterProviderPreferences } from "./request-options.ts";

export type { SendOpenRouterChat } from "./openrouter-wire.ts";

export interface OpenRouterAdapterOptions {
    readonly apiKey: string;
    readonly baseUrl?: string;
    readonly reasoningMappings?: ReadonlyMap<
        string,
        ReadonlyMap<ModelReasoningEffort, string>
    >;
    readonly effortLevels?: EffortLevelsLookup;
    readonly imageSupport?: ImageSupportLookup;
    readonly captureFailedRequest?: FailedRequestCapture;
    readonly allowanceGuard?: OpenRouterAllowanceGuard;
    readonly allowanceScope?: string;
    readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}

export interface ChatProviderProfile {
    readonly provider: string;
    readonly api: string;
    readonly supportsImageInput?: boolean;
    readonly supportsBodyExtensions?: boolean;
    readonly reasoningEffort?: (
        effort: ModelReasoningEffort,
        model: string,
    ) => string | undefined;
    readonly classifyError?: (value: unknown) => ProviderFailure;
}

const OPENROUTER_PROFILE: ChatProviderProfile = {
    provider: "openrouter",
    api: "openrouter-chat",
    supportsImageInput: true,
};

export class OpenRouterAdapter implements ModelAdapter {
    readonly supportsImageInput?: boolean;
    constructor(
        private readonly sendChat: SendOpenRouterChat,
        private readonly reasoningMappings?: ReadonlyMap<
            string,
            ReadonlyMap<ModelReasoningEffort, string>
        >,
        private readonly profile: ChatProviderProfile = OPENROUTER_PROFILE,
        private readonly effortLevels?: EffortLevelsLookup,
        private readonly captureFailedRequest?: FailedRequestCapture,
        private readonly imageSupport?: ImageSupportLookup,
        private readonly allowanceGuard?: OpenRouterAllowanceGuard,
        private readonly allowanceScope?: string,
    ) {
        this.supportsImageInput = profile.supportsImageInput;
    }

    imageInputSupport(model: string): boolean | undefined {
        return this.imageSupport?.(model);
    }

    stream(request: ModelRequest): ModelEventStream {
        const stream = new ModelEventStream();
        void this.produce(request, stream);
        return stream;
    }

    private async produce(request: ModelRequest, stream: ModelEventStream): Promise<void> {
        const source: ModelSource = {
            provider: this.profile.provider,
            api: this.profile.api,
            model: request.model,
        };
        const decoder = new OpenRouterStreamDecoder(source, stream);
        stream.push({ type: "start" });
        const rawChunks: unknown[] = [];
        let rawTruncated = false;
        let sentRequest: unknown;
        let dispatched = false;
        let allowanceRequest: OpenRouterAllowanceRequest | undefined;
        const capture = (
            outcome: FailedRequestOutcome,
            detail: { error?: string; failure?: ProviderFailure },
        ): string | undefined =>
            this.captureFailedRequest?.({
                provider: this.profile.provider,
                api: this.profile.api,
                model: request.model,
                outcome,
                ...detail,
                request: sentRequest,
                response: rawChunks,
                ...(rawTruncated ? { responseTruncated: true } : {}),
            });

        try {
            throwIfAborted(request.signal);
            const { providerPreferences, messages, profileEffort } = buildModelRequest(() => {
                const preferences = this.profile.provider === "openrouter"
                    && request.bodyExtensions !== undefined
                    ? openRouterProviderPreferences(
                        request.bodyExtensions,
                        "OpenRouter request body",
                    )
                    : undefined;
                if (
                    request.bodyExtensions !== undefined
                    && this.profile.provider !== "openrouter"
                    && !this.profile.supportsBodyExtensions
                ) {
                    throw new Error(
                        `Provider ${this.profile.provider} does not support model request contributions`,
                    );
                }
                return {
                    providerPreferences: preferences,
                    messages: transformMessages(request.messages, {
                        target: source,
                        normalizeToolCallId: normalizeOpenRouterToolCallId,
                    }),
                    profileEffort: request.reasoningEffort === undefined
                        ? undefined
                        : this.profile.reasoningEffort?.(
                            request.reasoningEffort,
                            request.model,
                        ),
                };
            });
            const verifiedMapping = request.reasoningEffort === undefined
                ? undefined
                : profileEffort ?? this.reasoningMappings
                    ?.get(request.model)
                    ?.get(request.reasoningEffort);
            const reasoning = request.reasoningEffort === undefined
                ? undefined
                : verifiedMapping === undefined
                    ? this.profile.provider === "openrouter"
                        ? await resolveReasoningSelection(
                            "openrouter",
                            request.model,
                            request.reasoningEffort,
                            this.effortLevels?.(
                                request.model,
                                request.reasoningEffort,
                            ) ?? {},
                        )
                        : undefined
                    : { providerEffort: verifiedMapping };
            const substituted = reasoning === undefined
                    || !("inferred" in reasoning)
                ? undefined
                : effortSubstitutionNotice(reasoning);
            if (substituted !== undefined) {
                stream.push(substituted);
            }
            const providerRequest = buildModelRequest(() => {
                const cacheKey = promptCacheKey(request);
                return {
                    model: request.model,
                    ...(request.requestRole === undefined ? {} : { requestRole: request.requestRole }),
                    ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
                    ...(request.maxTokens === undefined
                        ? {}
                        : { maxTokens: request.maxTokens }),
                    messages: encodeOpenRouterMessages(
                        request.systemPrompt,
                        messages,
                        request.model,
                    ),
                    ...(reasoning?.providerEffort === undefined
                        ? {}
                        : { reasoning: { effort: reasoning.providerEffort } }),
                    ...(request.tools === undefined || request.tools.length === 0
                        ? {}
                        : { tools: encodeOpenRouterTools(request.tools, request.model) }),
                    ...(request.bodyExtensions === undefined
                        ? {}
                        : { bodyExtensions: request.bodyExtensions }),
                    ...(providerPreferences === undefined
                        ? {}
                        : { provider: providerPreferences }),
                    ...(cacheKey === undefined ? {} : { cacheKey }),
                    cacheRetention: cacheRetention(request),
                };
            });

            allowanceRequest = buildModelRequest(() => this.allowanceScope === undefined
                ? undefined
                : {
                    scope: this.allowanceScope,
                    model: request.model,
                    promptBytes: Buffer.byteLength(
                        JSON.stringify(providerRequest),
                        "utf8",
                    ),
                    ...(request.maxTokens === undefined
                        ? {}
                        : { maxTokens: request.maxTokens }),
                });
            const preflight = allowanceRequest === undefined
                ? undefined
                : this.allowanceGuard?.preflight(allowanceRequest);
            if (preflight !== undefined) {
                throw new ProviderFailureError(
                    preflight,
                    new Error(preflight.message),
                );
            }

            if (request.bodyExtensions === undefined) {
                sentRequest = providerRequest;
            } else {
                const { provider: _provider, ...captureRequest } = providerRequest;
                sentRequest = {
                    ...captureRequest,
                    ...(providerPreferences === undefined
                        ? {}
                        : { provider: "[redacted]" }),
                    bodyExtensions: Object.fromEntries(
                        Object.keys(request.bodyExtensions)
                            .map((namespace) => [namespace, "[redacted]"]),
                    ),
                };
            }

            dispatched = true;
            const chunks = await this.sendChat(providerRequest, request.signal);
            for await (const chunk of chunks) {
                throwIfAborted(request.signal);
                if (this.captureFailedRequest !== undefined) {
                    if (rawChunks.length < MAX_CAPTURED_CHUNKS) {
                        rawChunks.push(chunk);
                    } else {
                        rawTruncated = true;
                    }
                }
                decoder.accept(chunk);
            }

            const message = decoder.finish();
            if (message.stopReason === "error") {
                const path = capture("provider_error", {
                    error: "the provider ended the stream with an error",
                });
                const error = new Error(
                    withCapturePath(
                        `Provider ${this.profile.provider} stopped with an error`,
                        path,
                    ),
                );
                stream.push({
                    type: "error",
                    error,
                    message: { ...message, errorMessage: error.message },
                });
            } else {
                if (isReasoningOnlyStop(message)) {
                    const failure: ProviderFailure = {
                        kind: "unknown",
                        resolution: "retry",
                        message: `Provider ${this.profile.provider} returned no visible response or structured tool call`,
                        partialOutputReplaceable: true,
                    };
                    const path = capture("empty_response", {
                        error: `the provider returned no content (stop reason ${message.stopReason})`,
                        failure,
                    });
                    const error = new ProviderFailureError(
                        {
                            ...failure,
                            message: withCapturePath(failure.message, path),
                        },
                        new Error(failure.message),
                    );
                    stream.push({
                        type: "error",
                        error,
                        message: {
                            ...message,
                            stopReason: "error",
                            errorMessage: error.message,
                        },
                    });
                    return;
                }
                if (isEmptyResponse(message)) {
                    capture("empty_response", {
                        error: `the provider returned no content (stop reason ${message.stopReason})`,
                    });
                }
                stream.push({ type: "done", message });
            }
        } catch (value) {
            if (dispatched && !request.signal?.aborted && this.profile.classifyError === undefined
                && loadedOpenRouterErrors() === undefined) {
                await loadOpenRouterSdk().catch(() => undefined);
            }
            const error = request.signal?.aborted
                ? toError(value)
                : value instanceof ProviderFailureError
                    ? value
                    : new ProviderFailureError(
                        this.profile.classifyError?.(value)
                            ?? classifyOpenRouterError(value, loadedOpenRouterErrors()),
                        value,
                    );
            if (
                error instanceof ProviderFailureError
                && error.failure.allowance !== undefined
                && error.failure.providerErrorType !== "cached_allowance"
                && allowanceRequest !== undefined
            ) {
                this.allowanceGuard?.observe(
                    allowanceRequest,
                    error.failure.allowance,
                );
            }
            const stopReason = request.signal?.aborted ? "aborted" : "error";
            const path = stopReason === "aborted"
                ? undefined
                : capture("provider_error", {
                    error: error.message,
                    ...(error instanceof ProviderFailureError
                        ? { failure: error.failure }
                        : {}),
                });
            stream.push({
                type: "error",
                error,
                message: decoder.partial(
                    stopReason,
                    withCapturePath(error.message, path),
                ),
            });
        }
    }
}

export function createOpenRouterAdapter(
    options: OpenRouterAdapterOptions,
): OpenRouterAdapter {
    let client: InstanceType<typeof import("@openrouter/sdk").OpenRouter> | undefined;

    return new OpenRouterAdapter(async (request, signal) => {
        const { sdk, errors } = await loadOpenRouterSdk();
        client ??= new sdk.OpenRouter({
            apiKey: options.apiKey,
            retryConfig: { strategy: "none" },
            ...(options.baseUrl === undefined ? {} : { serverURL: options.baseUrl }),
            ...(options.fetch === undefined
                ? {}
                : { httpClient: new sdk.HTTPClient({ fetcher: options.fetch }) }),
        });
        try {
            return await client.chat.send(
                {
                    chatRequest: {
                        model: request.model,
                        ...(request.maxTokens === undefined
                            ? {}
                            : { maxTokens: request.maxTokens }),
                        messages: buildModelRequest(() => openRouterCacheMessages(request)),
                        ...buildModelRequest(() => openRouterCacheFields(request)),
                        ...(request.reasoning === undefined
                            ? {}
                            : {
                                reasoning: {
                                    effort: request.reasoning.effort as ChatRequestEffort,
                                },
                            }),
                        ...(request.tools === undefined || request.tools.length === 0
                            ? {}
                            : { tools: request.tools }),
                        ...(request.provider === undefined
                            ? {}
                            : { provider: request.provider }),
                        stream: true,
                    },
                },
                { signal },
            );
        } catch (cause) {
            if (cause instanceof errors.SDKValidationError) throw requestBuildFailure(cause);
            throw cause;
        }
    },
    options.reasoningMappings,
    OPENROUTER_PROFILE,
    options.effortLevels,
    options.captureFailedRequest,
    options.imageSupport,
    options.allowanceGuard,
    options.allowanceScope);
}

const MAX_CAPTURED_CHUNKS = 200;

// Anthropic models cache only at marked points: one on the system prompt, which covers the
// tools ahead of it, and the top-level marker that follows the end of the conversation.
function anthropicCacheControl(
    request: OpenRouterChatRequest,
): { type: "ephemeral"; ttl?: "1h" } | undefined {
    const namespace = modelNamespace(request.model);
    const markers = openRouterCompatibility().cache_markers ?? [];
    if (
        namespace === undefined
        || !markers.includes(namespace)
        || request.cacheRetention === "none"
    ) {
        return undefined;
    }
    return request.cacheRetention === "long"
        ? { type: "ephemeral", ttl: "1h" }
        : { type: "ephemeral" };
}

function openRouterCacheFields(
    request: OpenRouterChatRequest,
): { sessionId?: string; promptCacheKey?: string; cacheControl?: { type: "ephemeral"; ttl?: "1h" } } {
    const cacheControl = anthropicCacheControl(request);
    return {
        // The session id also keeps every request on one upstream, so its cache stays warm.
        ...(request.cacheKey === undefined
            ? {}
            : { sessionId: request.cacheKey, promptCacheKey: request.cacheKey }),
        ...(cacheControl === undefined ? {} : { cacheControl }),
    };
}

function openRouterCacheMessages(request: OpenRouterChatRequest): ChatMessages[] {
    const cacheControl = anthropicCacheControl(request);
    const first = request.messages[0];
    if (
        cacheControl === undefined
        || first === undefined
        || first.role !== "system"
        || typeof first.content !== "string"
    ) {
        return request.messages;
    }
    return [
        { ...first, content: [{ type: "text", text: first.content, cacheControl }] },
        ...request.messages.slice(1),
    ];
}

function isEmptyResponse(message: AssistantMessage): boolean {
    if (message.stopReason === "aborted") {
        return false;
    }
    return message.content.every((block) =>
        block.type === "thinking"
        || (block.type === "text" && block.text.trim().length === 0)
    );
}

function isReasoningOnlyStop(message: AssistantMessage): boolean {
    return message.stopReason === "stop"
        && isEmptyResponse(message)
        && message.content.some((block) =>
            block.type === "thinking"
            && (
                block.text.trim().length > 0
                || (block.signature?.length ?? 0) > 0
            )
        );
}

function withCapturePath(message: string, path: string | undefined): string {
    return path === undefined ? message : `${message} (request captured at ${path})`;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
        throw signal.reason ?? new Error("Model request aborted");
    }
}

function toError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value));
}
