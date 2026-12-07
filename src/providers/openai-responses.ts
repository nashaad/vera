import { withoutTopLevelCombinators } from "./anthropic-tool-schema.ts";
import { OpenAICodexStreamDecoder } from "./openai-codex-stream.ts";
import {
    encodeOpenAICodexInput,
    encodeOpenAICodexTools,
    readOpenAICodexEvents,
    type OpenAICodexRequest,
    type OpenAICodexStreamEvent,
} from "./openai-codex-wire.ts";
import { providerEndpointUrl } from "./endpoint-url.ts";
import {
    providerHttpDiagnostics,
    providerHttpError,
    type ProviderHttpError,
} from "./http-error.ts";
import {
    hasErrorCode,
    isReasoningOnlyStop,
    snapshotImageInputs,
    throwIfAborted,
    toError,
} from "./openai-responses-shared.ts";
import {
    effortSubstitutionNotice,
    resolveReasoningSelection,
    type ResolveReasoningOptions,
} from "../model/reasoning-effort.ts";
import { effectiveCatalog } from "../model/catalog.ts";
import {
    ProviderFailureError,
    type ProviderFailure,
} from "../model/provider-failure.ts";
import { ModelEventStream } from "../model/stream.ts";
import { promptCacheKey } from "../model/prompt-cache.ts";
import { transformMessages } from "../model/transform.ts";
import { buildModelRequest } from "../model/request-build.ts";
import type {
    ModelAdapter,
    ModelRequest,
    ModelSource,
} from "../model/types.ts";

const PROVIDER_LABEL = "OpenAI";

export interface OpenAIResponsesRequest extends OpenAICodexRequest {
    readonly max_output_tokens?: number;
}

export type SendOpenAIResponsesResponse = (
    request: OpenAIResponsesRequest,
    signal?: AbortSignal,
) => Promise<AsyncIterable<OpenAICodexStreamEvent>>;

export interface OpenAIResponsesAdapterOptions {
    readonly provider: string;
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly cacheDir?: string;
    readonly fetch?: (
        input: string | URL | Request,
        init?: RequestInit,
    ) => Promise<Response>;
}

export class OpenAIResponsesAdapter implements ModelAdapter {
    private readonly provider: string;
    private readonly sendResponse: SendOpenAIResponsesResponse;
    private readonly catalogCacheDir: string | undefined;

    constructor(
        provider: string,
        sendResponse: SendOpenAIResponsesResponse,
        cacheDir?: string,
    ) {
        this.provider = provider;
        this.sendResponse = sendResponse;
        this.catalogCacheDir = cacheDir;
    }

    stream(request: ModelRequest): ModelEventStream {
        const stream = new ModelEventStream();
        void this.produce(request, stream);
        return stream;
    }

    private async produce(
        request: ModelRequest,
        stream: ModelEventStream,
    ): Promise<void> {
        const source: ModelSource = {
            provider: this.provider,
            api: "responses",
            model: request.model,
        };
        const decoder = new OpenAICodexStreamDecoder(
            source,
            stream,
            PROVIDER_LABEL,
        );
        stream.push({ type: "start" });

        try {
            throwIfAborted(request.signal);
            request = buildModelRequest(() => snapshotImageInputs(request));
            const messages = buildModelRequest(() =>
                transformMessages(request.messages, { target: source })
            );
            const reasoning = request.reasoningEffort === undefined
                ? undefined
                : await resolveReasoningSelection(
                    "openai",
                    request.model,
                    request.reasoningEffort,
                    reasoningLevels(
                        this.provider,
                        request.model,
                        this.catalogCacheDir,
                    ),
                );
            const substituted = reasoning === undefined
                ? undefined
                : effortSubstitutionNotice(reasoning);
            if (substituted !== undefined) {
                stream.push(substituted);
            }
            const providerRequest: OpenAIResponsesRequest = buildModelRequest(() => {
                const cacheKey = promptCacheKey(request);
                return {
                    model: request.model,
                    instructions: request.systemPrompt ?? "",
                    input: encodeOpenAICodexInput(
                        messages,
                        request.model,
                        PROVIDER_LABEL,
                    ),
                    tools: encodeOpenAICodexTools(
                        (request.tools ?? []).map((tool) => ({
                            ...tool,
                            inputSchema: withoutTopLevelCombinators(tool.inputSchema),
                        })),
                    ),
                    tool_choice: "auto",
                    parallel_tool_calls: true,
                    reasoning: {
                        ...(reasoning?.providerEffort === undefined
                            ? {}
                            : { effort: reasoning.providerEffort }),
                        summary: "auto",
                    },
                    store: false,
                    stream: true,
                    include: ["reasoning.encrypted_content"],
                    ...(cacheKey === undefined ? {} : { prompt_cache_key: cacheKey }),
                    ...(request.maxTokens === undefined
                        ? {}
                        : { max_output_tokens: request.maxTokens }),
                };
            });

            const events = await this.sendResponse(
                providerRequest,
                request.signal,
            );
            for await (const event of events) {
                throwIfAborted(request.signal);
                decoder.accept(event);
            }

            const message = decoder.finish();
            if (isReasoningOnlyStop(message)) {
                const failure: ProviderFailure = {
                    kind: "unknown",
                    resolution: "retry",
                    message: `${PROVIDER_LABEL} returned no visible response or structured tool call`,
                    partialOutputReplaceable: true,
                };
                const error = new ProviderFailureError(
                    failure,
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
            stream.push({ type: "done", message });
        } catch (value) {
            const error = request.signal?.aborted
                ? toError(value)
                : value instanceof ProviderFailureError
                    ? value
                    : new ProviderFailureError(
                        classifyOpenAIResponsesError(value),
                        value,
                    );
            const stopReason = request.signal?.aborted ? "aborted" : "error";
            stream.push({
                type: "error",
                error,
                message: decoder.partial(stopReason, error.message),
            });
        }
    }
}

export function createOpenAIResponsesAdapter(
    options: OpenAIResponsesAdapterOptions,
): OpenAIResponsesAdapter {
    const fetchRequest = options.fetch ?? globalThis.fetch;
    const endpoint = providerEndpointUrl(options.baseUrl, "/responses");
    return new OpenAIResponsesAdapter(
        options.provider,
        async (request, signal) => {
            const response = await fetchRequest(endpoint, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${options.apiKey}`,
                    Accept: "text/event-stream",
                    "Content-Type": "application/json",
                },
                body: buildModelRequest(() => JSON.stringify(request)),
                signal,
            });
            if (!response.ok) {
                throw await providerHttpError(PROVIDER_LABEL, response);
            }
            if (response.body === null) {
                throw new Error(`${PROVIDER_LABEL} response omitted its event stream`);
            }
            return readOpenAICodexEvents(
                response.body,
                signal,
                PROVIDER_LABEL,
            );
        },
        options.cacheDir,
    );
}

function classifyOpenAIResponsesError(value: unknown): ProviderFailure {
    const error = toError(value);
    if (
        typeof value === "object" && value !== null
        && typeof (value as { status?: unknown }).status === "number"
    ) {
        return httpFailure(value as ProviderHttpError);
    }
    if (error.name === "TimeoutError") {
        return {
            kind: "timeout",
            resolution: "retry",
            message: error.message,
        };
    }
    if (value instanceof TypeError || hasErrorCode(value)) {
        return {
            kind: "connection",
            resolution: "retry",
            message: error.message,
        };
    }
    return {
        kind: "unknown",
        resolution: "none",
        message: error.message,
    };
}

function httpFailure(error: ProviderHttpError): ProviderFailure {
    const statusCode = error.status;
    const diagnostics = providerHttpDiagnostics(error);
    if (statusCode === 408) {
        return {
            kind: "timeout",
            resolution: "retry",
            message: error.message,
            statusCode,
            ...diagnostics,
        };
    }
    if (statusCode === 429 && diagnostics.providerCode === "insufficient_quota") {
        return {
            kind: "payment_required",
            resolution: "user_action",
            message: `${PROVIDER_LABEL} quota is exhausted: ${diagnostics.providerMessage ?? "insufficient_quota"}`,
            statusCode,
            providerErrorType: "insufficient_quota",
            ...diagnostics,
            userAction: `Add ${PROVIDER_LABEL} credits or raise this key's limit, then retry.`,
        };
    }
    if (statusCode === 429 || statusCode >= 500) {
        return {
            kind: statusCode === 429 ? "rate_limit" : "server",
            resolution: "retry",
            message: error.message,
            statusCode,
            ...diagnostics,
        };
    }
    const kinds: Readonly<Partial<Record<number, ProviderFailure["kind"]>>> = {
        401: "authentication",
        402: "payment_required",
        403: "permission",
        404: "not_found",
        413: "request_too_large",
    };
    return {
        kind: kinds[statusCode] ?? "invalid_request",
        resolution: "user_action",
        message: error.message,
        statusCode,
        ...diagnostics,
    };
}

function reasoningLevels(
    provider: string,
    model: string,
    cacheDir: string | undefined,
): ResolveReasoningOptions {
    const catalog = effectiveCatalog(
        provider,
        cacheDir === undefined ? {} : { cacheDir },
    );
    const catalogModel = catalog.models.find((candidate) => candidate.id === model);
    if (catalogModel === undefined || catalogModel.levels.length === 0) {
        return {};
    }
    const providerEfforts = Object.fromEntries(
        catalogModel.levels.flatMap((level) => level.wire === undefined
            ? []
            : [[level.id, level.wire] as const]),
    );
    return {
        supportedEfforts: catalogModel.levels.map((level) => level.id),
        ...(catalogModel.default_level === undefined
            ? {}
            : { defaultLevel: catalogModel.default_level }),
        ...(Object.keys(providerEfforts).length === 0
            ? {}
            : { providerEfforts }),
    };
}
