import type {
    ChatContentItems,
    ChatMessages,
    ChatFunctionTool,
    ChatStreamChunk,
    ChatUsage,
    ReasoningDetailUnion,
    ProviderPreferences,
} from "@openrouter/sdk/models";

import type {
    ModelInputMessage,
    ModelInputUserMessage,
    ModelStopReason,
    ModelTool,
    ModelUsage,
    ModelRequestRole,
} from "../model/types.ts";
import type { ProviderReasoningEffort } from "../model/reasoning-effort.ts";
import type { CacheRetention } from "../model/prompt-cache.ts";
import { ProviderFailureError } from "../model/provider-failure.ts";
import type { JsonValue } from "../sdk/hooks.ts";
import { normalizeGoogleToolSchema } from "./google-tool-schema.ts";
import {
    providerDefinition,
    type ProviderCompatibilityLayers,
    type ToolSchemaDialect,
} from "./definitions.ts";

export interface OpenRouterChatRequest {
    readonly requestRole?: ModelRequestRole;
    readonly sessionId?: string;
    readonly model: string;
    readonly maxTokens?: number;
    readonly messages: ChatMessages[];
    readonly reasoning?: {
        readonly effort: ProviderReasoningEffort;
    };
    readonly tools?: ChatFunctionTool[];
    readonly bodyExtensions?: Readonly<Record<string, JsonValue>>;
    readonly provider?: ProviderPreferences;
    /** Already clamped, and absent when retention is none. */
    readonly cacheKey?: string;
    readonly cacheRetention: CacheRetention;
}

export type SendOpenRouterChat = (
    request: OpenRouterChatRequest,
    signal?: AbortSignal,
) => Promise<AsyncIterable<ChatStreamChunk>>;

export function encodeOpenRouterMessages(
    systemPrompt: string | undefined,
    messages: readonly ModelInputMessage[],
    model?: string,
): ChatMessages[] {
    const encoded: ChatMessages[] = [];
    if (systemPrompt) {
        encoded.push({ role: "system", content: systemPrompt });
    }

    for (const message of messages) {
        if (message.role === "user") {
            encoded.push({
                role: "user",
                content: encodeUserContent(message.content),
            });
            continue;
        }
        if (message.role === "tool_result") {
            encoded.push({
                role: "tool",
                toolCallId: message.toolCallId,
                content: joinText(message.content),
            });
            continue;
        }

        const text = message.content
            .filter((block) => block.type === "text")
            .map((block) => block.text)
            .join("");
        const replayable = model === undefined || message.source.model === model;
        const reasoning = replayable
            ? message.content
                .filter((block) => block.type === "thinking")
                .map((block) => block.text)
                .join("")
            : "";
        const reasoningDetails = replayable
            ? message.content
                .flatMap((block) => block.type === "thinking" && block.signature !== undefined
                    ? decodeReasoningDetails(block.signature)
                    : [])
            : [];
        const toolCalls = message.content
            .filter((block) => block.type === "tool_call")
            .map((block) => ({
                id: block.id,
                type: "function" as const,
                function: {
                    name: block.name,
                    arguments: JSON.stringify(block.input),
                },
            }));
        if (
            text.length === 0 && reasoning.length === 0
            && reasoningDetails.length === 0 && toolCalls.length === 0
        ) {
            continue;
        }
        encoded.push({
            role: "assistant",
            content: text,
            ...(reasoning && reasoningDetails.length === 0 ? { reasoning } : {}),
            ...(reasoningDetails.length > 0 ? { reasoningDetails } : {}),
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
        });
    }

    return encoded;
}

const TOOL_SCHEMA_NORMALIZERS: Readonly<
    Record<ToolSchemaDialect, (schema: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>>
> = {
    "google-tool-schema": normalizeGoogleToolSchema,
};

/** The lower-cased namespace of a model id, without a leading "~". */
export function modelNamespace(model: string): string | undefined {
    const id = model.toLowerCase().replace(/^~/, "");
    const slash = id.indexOf("/");
    return slash <= 0 ? undefined : id.slice(0, slash);
}

export function openRouterCompatibility(): ProviderCompatibilityLayers {
    const definition = providerDefinition("openrouter");
    if (definition === undefined) throw new Error("OpenRouter provider definition is missing");
    return definition.compatibility;
}

export function encodeOpenRouterTools(
    tools: readonly ModelTool[],
    model?: string,
): ChatFunctionTool[] {
    const namespace = model === undefined ? undefined : modelNamespace(model);
    const dialects = openRouterCompatibility().tool_schema ?? {};
    const dialect = namespace !== undefined && Object.hasOwn(dialects, namespace)
        ? dialects[namespace]
        : undefined;
    const normalize = dialect === undefined
        ? (schema: Readonly<Record<string, unknown>>) => schema
        : TOOL_SCHEMA_NORMALIZERS[dialect];
    return tools.map((tool) => ({
        type: "function",
        function: {
            name: tool.name,
            description: tool.description,
            parameters: normalize(tool.inputSchema),
        },
    }));
}

export function normalizeOpenRouterToolCallId(id: string): string {
    return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function openRouterStopReason(reason: string): ModelStopReason | undefined {
    const reasons: Readonly<Partial<Record<string, ModelStopReason>>> = {
        stop: "stop",
        length: "length",
        tool_calls: "tool_use",
        content_filter: "content_filter",
        error: "error",
    };
    return reasons[reason];
}

export function openRouterUsage(usage: ChatUsage): ModelUsage {
    return {
        inputTokens: usage.promptTokens ?? 0,
        outputTokens: usage.completionTokens ?? 0,
        cachedInputTokens: usage.promptTokensDetails?.cachedTokens ?? 0,
        ...(usage.promptTokensDetails?.cacheWriteTokens == null
            ? {}
            : { cacheWriteInputTokens: usage.promptTokensDetails.cacheWriteTokens }),
        reasoningTokens: usage.completionTokensDetails?.reasoningTokens ?? 0,
        totalTokens: usage.totalTokens ?? 0,
        ...(usage.cost == null ? {} : { cost: usage.cost }),
    };
}

export function encodeReasoningDetails(details: readonly ReasoningDetailUnion[]): string {
    return JSON.stringify(details);
}

function decodeReasoningDetails(value: string): ReasoningDetailUnion[] {
    let parsed: unknown;

    try {
        parsed = JSON.parse(value);
    } catch {
        throw new Error("Stored OpenRouter reasoning details are invalid JSON");
    }
    if (!Array.isArray(parsed)) {
        throw new Error("Stored OpenRouter reasoning details must be an array");
    }
    return parsed as ReasoningDetailUnion[];
}

export function parseOpenRouterToolInput(
    value: string,
    index: number,
    provider = "OpenRouter",
): Readonly<Record<string, unknown>> {
    let parsed: unknown;

    try {
        parsed = JSON.parse(value);
    } catch (cause) {
        throw malformedOpenRouterToolCall(
            `Provider ${provider} returned invalid JSON for tool call at index ${index}`,
            cause,
        );
    }

    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw malformedOpenRouterToolCall(
            `Provider ${provider} returned non-object input for tool call at index ${index}`,
            undefined,
        );
    }

    return parsed as Record<string, unknown>;
}

export function malformedOpenRouterToolCall(
    message: string,
    cause: unknown,
): ProviderFailureError {
    return new ProviderFailureError(
        {
            kind: "unknown",
            resolution: "retry",
            message,
            partialOutputReplaceable: true,
        },
        cause,
    );
}

function encodeUserContent(
    content: ModelInputUserMessage["content"],
): string | ChatContentItems[] {
    if (content.every((block) => block.type === "text")) {
        return joinText(content);
    }

    return content.map((block) => {
        if (block.type === "text") {
            return { type: "text" as const, text: block.text };
        }
        if (block.type === "image_attachment") {
            throw new Error("Image attachment was not hydrated");
        }
        return {
            type: "image_url" as const,
            imageUrl: {
                url: `data:${block.mediaType};base64,${
                    Buffer.from(block.data).toString("base64")
                }`,
            },
        };
    });
}

function joinText(content: readonly { readonly type: string; readonly text?: string }[]): string {
    return content.flatMap((block) => block.type === "text" && block.text !== undefined
        ? [block.text]
        : []).join("");
}
