import type {
    AssistantMessage,
    ModelMessage,
    ModelTool,
    ModelUsage,
    ToolCallContent,
} from "../model/types.ts";
import {
    apportionPartTokens,
    type ContextPartSeed,
    type ContextProjectionPart,
} from "./context-parts.ts";
import type { ProjectedModelRequest } from "./model-request.ts";
import type { PromptContribution } from "./prompt-contributions.ts";
import { realToolCall } from "../tools/on-demand.ts";
import { CHARACTERS_PER_TOKEN } from "../model/token-estimate.ts";

export type {
    ContextPartScope,
    ContextProjectionPart,
} from "./context-parts.ts";

export interface ContextMeasurement {
    readonly tokens: number;
    readonly capacity?: number;
    readonly estimated: boolean;
    readonly overheadTokens?: number;
    readonly projection?: ContextProjectionMeasurement;
    readonly compaction?: ContextCompactionMeasurement;
}

export interface ContextProjectionComponent {
    readonly kind: "prompt_contribution" | "tool_schema" | "message";
    readonly id: string;
    readonly owner: string;
    readonly source: string;
    readonly displayName: string;
    readonly count: number;
    readonly estimatedTokens: number;
    readonly parts?: readonly ContextProjectionPart[];
}

export interface ContextProjectionMeasurement {
    readonly estimatedTokens: number;
    readonly components: readonly ContextProjectionComponent[];
}

export interface ContextCompactionMeasurement {
    readonly triggerFraction?: number;
    readonly triggerTokens?: number;
}

const TOKENS_PER_MESSAGE = 4;

// Providers bill an image by its pixels, not its bytes; this is a typical screenshot.
export const IMAGE_TOKENS = 1_600;

export function measureProjectedRequest(
    request: ProjectedModelRequest,
    capacity?: number,
    options: {
        readonly promptContributions?: readonly PromptContribution[];
        readonly compaction?: ContextCompactionMeasurement;
        readonly extensionToolNames?: readonly string[];
        readonly contributionParts?: Readonly<Record<string, readonly ContextPartSeed[]>>;
    } = {},
): ContextMeasurement {
    const extensionToolNames = new Set(options.extensionToolNames ?? []);
    // Appends, branch switches, rewinds, and compaction require a fresh index.
    const toolCalls = indexToolCalls(request.messages);
    const parts = [
        ...systemParts(request.systemPrompt, options.promptContributions),
        ...request.tools.map((tool) => ({
            kind: "tool_schema" as const,
            id: `tool:${tool.name}`,
            owner: extensionToolNames.has(tool.name) ? "extension" : "engine",
            source: "tool",
            displayName: tool.name,
            count: 1,
            characters: measureTool(tool),
            fixedTokens: 0,
        })),
        ...request.messages.map((message, index) => ({
            kind: "message" as const,
            id: `message:${index + 1}`,
            owner: "session",
            source: message.role,
            displayName: messageDisplayName(message, toolCalls),
            count: 1,
            characters: measureMessage(message),
            fixedTokens: TOKENS_PER_MESSAGE
                + replayedReasoningTokens(message, request.model),
        })),
    ];
    const characters = parts.reduce((total, part) => total + part.characters, 0);
    const fixedTokens = parts.reduce((total, part) => total + part.fixedTokens, 0);
    const tokens = Math.ceil(characters / CHARACTERS_PER_TOKEN) + fixedTokens;
    return {
        tokens,
        ...(capacity === undefined ? {} : { capacity }),
        estimated: true,
        ...(options.promptContributions === undefined
            ? {}
            : {
                projection: {
                    estimatedTokens: tokens,
                    components: reconcileParts(
                        parts,
                        tokens,
                        options.contributionParts ?? {},
                    ),
                },
            }),
        ...(options.compaction === undefined
            ? {}
            : { compaction: options.compaction }),
    };
}

// Pass the model the request goes to: providers replay signed reasoning only to the model that produced it.
export function measureMessages(
    messages: readonly ModelMessage[],
    model?: string,
): number {
    let characters = 0;
    let reasoning = 0;
    for (const message of messages) {
        characters += measureMessage(message);
        reasoning += replayedReasoningTokens(message, model);
    }
    return Math.ceil(characters / CHARACTERS_PER_TOKEN)
        + messages.length * TOKENS_PER_MESSAGE
        + reasoning;
}

// A signed thinking block is replayed as the provider's own reasoning item, billed at its reasoning tokens, not the visible summary.
function replayedReasoningTokens(
    message: ModelMessage,
    model: string | undefined,
): number {
    if (
        message.role !== "assistant"
        || (model !== undefined && message.source.model !== model)
    ) {
        return 0;
    }
    let summaryCharacters = 0;
    let signed = false;
    for (const block of message.content) {
        if (block.type !== "thinking") continue;
        summaryCharacters += block.text.length;
        signed ||= block.signature !== undefined && block.signature.length > 0;
    }
    const reasoningTokens = message.usage.reasoningTokens;
    if (!signed || !Number.isSafeInteger(reasoningTokens)) {
        return 0;
    }
    return Math.max(
        0,
        reasoningTokens - Math.ceil(summaryCharacters / CHARACTERS_PER_TOKEN),
    );
}

export function measureCompletedAssistant(message: AssistantMessage): number {
    return Math.max(
        measureMessages([message]),
        message.usage.outputTokens > 0
            ? message.usage.outputTokens + TOKENS_PER_MESSAGE
            : 0,
    );
}

export function measureReportedUsage(
    usage: ModelUsage,
    capacity?: number,
): ContextMeasurement | undefined {
    if (!Number.isSafeInteger(usage.inputTokens) || usage.inputTokens <= 0) {
        return undefined;
    }
    return {
        tokens: usage.inputTokens,
        ...(capacity === undefined ? {} : { capacity }),
        estimated: false,
    };
}

export function isContextMeasurement(
    value: unknown,
): value is ContextMeasurement {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const measurement = value as Record<string, unknown>;
    const tokens = measurement.tokens;
    const projection = measurement.projection;
    return Number.isSafeInteger(tokens)
        && (measurement.tokens as number) >= 0
        && (measurement.capacity === undefined
            || (Number.isSafeInteger(measurement.capacity)
                && (measurement.capacity as number) > 0))
        && (measurement.overheadTokens === undefined
            || (Number.isSafeInteger(measurement.overheadTokens)
                && (measurement.overheadTokens as number) >= 0))
        && typeof measurement.estimated === "boolean"
        && isProjection(projection)
        && (projection === undefined
            || (
                projection.estimatedTokens === tokens
                && projection.components.reduce(
                    (total, component) => total + component.estimatedTokens,
                    0,
                ) === tokens
            ))
        && isCompaction(measurement.compaction);
}

interface MeasuredPart {
    readonly kind: ContextProjectionComponent["kind"];
    readonly id: string;
    readonly owner: string;
    readonly source: string;
    readonly displayName: string;
    readonly count: number;
    readonly characters: number;
    readonly fixedTokens: number;
}

function systemParts(
    systemPrompt: string,
    contributions: readonly PromptContribution[] | undefined,
): readonly MeasuredPart[] {
    if (contributions === undefined || contributions.length === 0) {
        return [{
            kind: "prompt_contribution",
            id: "system.prompt",
            owner: "engine",
            source: "system",
            displayName: "System prompt",
            count: 1,
            characters: systemPrompt.length,
            fixedTokens: 0,
        }];
    }
    return contributions.map((contribution, index) => ({
        kind: "prompt_contribution",
        id: contribution.id,
        owner: contribution.owner,
        source: contribution.target,
        displayName: safeContributionDisplayName(contribution),
        count: 1,
        characters: renderContribution(contribution).length
            + (index === 0 ? 0 : 2),
        fixedTokens: 0,
    }));
}

function renderContribution(contribution: PromptContribution): string {
    return `## ${contribution.title}\n${contribution.content}`;
}

function safeContributionDisplayName(
    contribution: PromptContribution,
): string {
    const title = contribution.title.trim();
    if (
        title.length === 0
        || title.length > 80
        || /[\\/\u0000-\u001f\u007f]/u.test(title)
    ) {
        return "Prompt contribution";
    }
    return title;
}

function reconcileParts(
    parts: readonly MeasuredPart[],
    totalTokens: number,
    contributionParts: Readonly<Record<string, readonly ContextPartSeed[]>>,
): readonly ContextProjectionComponent[] {
    if (parts.length === 0) return [];
    const raw = parts.reduce((total, part) => total + part.characters, 0);
    const fixedTokens = parts.reduce(
        (total, part) => total + part.fixedTokens,
        0,
    );
    const characterTokens = Math.max(0, totalTokens - fixedTokens);
    let assignedCharacterTokens = 0;
    const components = parts.map((part, index) => {
        const proportional = raw === 0
            ? 0
            : Math.floor(characterTokens * part.characters / raw);
        const allocatedCharacterTokens = index === parts.length - 1
            ? characterTokens - assignedCharacterTokens
            : proportional;
        assignedCharacterTokens += allocatedCharacterTokens;
        const estimatedTokens = part.fixedTokens + allocatedCharacterTokens;
        const seeds = contributionParts[part.id];
        return {
            kind: part.kind,
            id: part.id,
            owner: part.owner,
            source: part.source,
            displayName: part.displayName,
            count: part.count,
            estimatedTokens,
            ...(seeds === undefined || seeds.length === 0
                ? {}
                : { parts: apportionPartTokens(seeds, estimatedTokens) }),
        } satisfies ContextProjectionComponent;
    });
    return components;
}

export function scaleProjectionTo(
    projection: ContextProjectionMeasurement,
    targetTokens: number,
): ContextProjectionMeasurement {
    const fromTotal = projection.components.reduce(
        (total, component) => total + component.estimatedTokens,
        0,
    );
    if (
        projection.estimatedTokens === targetTokens
        && fromTotal === targetTokens
    ) {
        return projection;
    }
    const scaleFrom = fromTotal > 0 ? fromTotal : projection.estimatedTokens;
    const components = scaleTokenShares(
        projection.components,
        scaleFrom,
        targetTokens,
    );
    return {
        estimatedTokens: targetTokens,
        components: components.map((component, index) => {
            const original = projection.components[index];
            if (original?.parts === undefined) return component;
            return {
                ...component,
                parts: scaleTokenShares(
                    original.parts,
                    original.estimatedTokens,
                    component.estimatedTokens,
                ),
            };
        }),
    };
}

function scaleTokenShares<T extends { readonly estimatedTokens: number }>(
    items: readonly T[],
    fromTotal: number,
    toTotal: number,
): T[] {
    if (items.length === 0) return [];
    let assigned = 0;
    return items.map((item, index) => {
        const estimatedTokens = index === items.length - 1
            ? Math.max(0, toTotal - assigned)
            : fromTotal <= 0
                ? 0
                : Math.floor(item.estimatedTokens * toTotal / fromTotal);
        assigned += estimatedTokens;
        return { ...item, estimatedTokens };
    });
}

function isProjection(value: unknown): value is ContextProjectionMeasurement | undefined {
    if (value === undefined) return true;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const projection = value as Record<string, unknown>;
    return Number.isSafeInteger(projection.estimatedTokens)
        && (projection.estimatedTokens as number) >= 0
        && Array.isArray(projection.components)
        && projection.components.every(isProjectionComponent);
}

export function isProjectionComponent(value: unknown): boolean {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const component = value as Record<string, unknown>;
    return (component.kind === "prompt_contribution"
        || component.kind === "tool_schema"
        || component.kind === "message")
        && typeof component.id === "string"
        && typeof component.owner === "string"
        && typeof component.source === "string"
        && typeof component.displayName === "string"
        && Number.isSafeInteger(component.count)
        && (component.count as number) >= 0
        && Number.isSafeInteger(component.estimatedTokens)
        && (component.estimatedTokens as number) >= 0
        && isProjectionParts(component.parts);
}

function isProjectionParts(value: unknown): boolean {
    if (value === undefined) return true;
    if (!Array.isArray(value)) return false;
    return value.every((part) => {
        if (typeof part !== "object" || part === null || Array.isArray(part)) {
            return false;
        }
        const entry = part as Record<string, unknown>;
        return typeof entry.id === "string"
            && typeof entry.displayName === "string"
            && (entry.scope === "project"
                || entry.scope === "user"
                || entry.scope === "agent"
                || entry.scope === "memory"
                || entry.scope === "skill")
            && Number.isSafeInteger(entry.bytes)
            && (entry.bytes as number) >= 0
            && Number.isSafeInteger(entry.estimatedTokens)
            && (entry.estimatedTokens as number) >= 0
            && (entry.imported === undefined || entry.imported === true);
    });
}

function isCompaction(value: unknown): value is ContextCompactionMeasurement | undefined {
    if (value === undefined) return true;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const compaction = value as Record<string, unknown>;
    return (compaction.triggerFraction === undefined
        || (typeof compaction.triggerFraction === "number"
            && Number.isFinite(compaction.triggerFraction)
            && compaction.triggerFraction > 0
            && compaction.triggerFraction <= 1))
        && (compaction.triggerTokens === undefined
            || (Number.isSafeInteger(compaction.triggerTokens)
                && (compaction.triggerTokens as number) > 0));
}

/** A tool schema's size in the unit the context report shows. */
export function estimateToolTokens(tool: ModelTool): number {
    return Math.ceil(measureTool(tool) / CHARACTERS_PER_TOKEN);
}

function measureTool(tool: ModelTool): number {
    return tool.name.length
        + tool.description.length
        + JSON.stringify(tool.inputSchema).length;
}

function messageDisplayName(
    message: ModelMessage,
    toolCalls: ReadonlyMap<string, ToolCallContent>,
): string {
    if (message.role !== "tool_result") {
        return `${message.role} message`;
    }
    const name = safeToolLabel(message.toolName);
    const path = toolResultPath(message.toolCallId, toolCalls);
    return path === undefined ? `${name} result` : `${name} ${path}`;
}

function indexToolCalls(
    messages: readonly ModelMessage[],
): ReadonlyMap<string, ToolCallContent> {
    const calls = new Map<string, ToolCallContent>();
    for (const message of messages) {
        if (message.role !== "assistant") continue;
        for (const block of message.content) {
            if (block.type === "tool_call" && !calls.has(block.id)) {
                calls.set(block.id, realToolCall(block));
            }
        }
    }
    return calls;
}

function toolResultPath(
    toolCallId: string,
    toolCalls: ReadonlyMap<string, ToolCallContent>,
): string | undefined {
    const call = toolCalls.get(toolCallId);
    if (call === undefined) return undefined;
    const path = call.input.path;
    return typeof path === "string" ? safeToolLabel(basename(path)) : undefined;
}

function basename(path: string): string {
    const trimmed = path.trim();
    const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

function safeToolLabel(value: string): string {
    const label = value.trim();
    if (
        label.length === 0
        || label.length > 80
        || /[\\/\u0000-\u001f\u007f]/u.test(label)
    ) {
        return "tool";
    }
    return label;
}

function measureMessage(message: ModelMessage): number {
    if (message.role === "tool_result") {
        return message.toolName.length
            + sum(message.content, (block) => block.text.length);
    }
    if (message.role === "user") {
        return sum(
            message.content,
            (block) => block.type === "text"
                ? block.text.length
                : IMAGE_TOKENS * CHARACTERS_PER_TOKEN,
        );
    }
    return sum(message.content, (block) => {
        if (block.type === "text" || block.type === "thinking") {
            return block.text.length;
        }
        return block.name.length + JSON.stringify(block.input).length;
    });
}

function sum<T>(items: readonly T[], size: (item: T) => number): number {
    return items.reduce((total, item) => total + size(item), 0);
}

export function measureToolResultBytes(
    messages: readonly ModelMessage[],
): number {
    let bytes = 0;
    for (const message of messages) {
        if (message.role !== "tool_result") {
            continue;
        }
        for (const block of message.content) {
            bytes += Buffer.byteLength(block.text, "utf8");
        }
    }
    return bytes;
}
