import { readFile, stat } from "node:fs/promises";

import {
    defaultEventLogPath,
    legacyEventLogPath,
    modelRequestSnapshotPath,
} from "./engine/events.ts";
import type { PromptContributionMetadata } from "./engine/prompt-contributions.ts";
import type { ModelMessage, ModelTool } from "./model/types.ts";
import { readSessionSnapshot } from "./store/session-store.ts";

export interface InspectedModelRequest {
    readonly format_version: 1;
    readonly session_id: string;
    readonly timestamp: string;
    readonly request: {
        readonly model: string;
        readonly max_tokens: number;
        readonly reasoning_effort?: string;
        readonly system_prompt: string;
        readonly messages: readonly ModelMessage[];
        readonly tools: readonly ModelTool[];
        readonly prompt_contributions?: readonly PromptContributionMetadata[];
    };
}

export interface LoggedModelRequest {
    readonly type: "model_request";
    readonly timestamp: string;
    readonly sessionId: string;
    readonly provider?: string;
    readonly model: string;
    readonly maxTokens: number;
    readonly reasoningEffort?: string;
    readonly systemPrompt: string;
    readonly messages: readonly ModelMessage[];
    readonly tools: readonly ModelTool[];
    readonly promptContributions?: readonly PromptContributionMetadata[];
}

export async function inspectLatestModelRequest(
    sessionPath: string,
    eventLogPath?: string,
    eventLogRoot?: string,
): Promise<string> {
    const session = await readSessionSnapshot(sessionPath);
    const path = eventLogPath
        ?? await resolveEventLogPath(
            session.header.id,
            session.header.cwd,
            eventLogRoot,
        );
    const request = await readModelRequest(path, session.header.id);
    const inspected: InspectedModelRequest = {
        format_version: 1,
        session_id: session.header.id,
        timestamp: request.timestamp,
        request: {
            model: request.model,
            max_tokens: request.maxTokens,
            ...(request.reasoningEffort === undefined
                ? {}
                : { reasoning_effort: request.reasoningEffort }),
            system_prompt: request.systemPrompt,
            messages: request.messages,
            tools: request.tools,
            ...(request.promptContributions === undefined
                ? {}
                : { prompt_contributions: request.promptContributions }),
        },
    };
    return `${JSON.stringify(inspected, null, 2)}\n`;
}

async function readModelRequest(
    path: string,
    sessionId: string,
): Promise<LoggedModelRequest> {
    const snapshot = await readModelRequestSnapshot(path, sessionId);
    if (snapshot !== undefined) {
        return snapshot;
    }
    const source = await readFile(path, "utf8");
    return latestModelRequest(source, sessionId, path);
}

/** The full last request a session sent, or undefined when none was saved. */
export async function readModelRequestSnapshot(
    eventLogPath: string,
    sessionId: string,
): Promise<LoggedModelRequest | undefined> {
    const snapshotPath = modelRequestSnapshotPath(eventLogPath);
    const snapshot = await readFile(snapshotPath, "utf8").catch(
        (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
        },
    );
    if (snapshot === undefined) {
        return undefined;
    }
    let value: unknown;
    try {
        value = JSON.parse(snapshot);
    } catch {
        throw new Error(`${snapshotPath} contains malformed JSON`);
    }
    if (!isLoggedModelRequest(value)) {
        throw new Error(`${snapshotPath} contains an invalid model request`);
    }
    return value.sessionId === sessionId ? value : undefined;
}

function latestModelRequest(
    source: string,
    sessionId: string,
    path: string,
): LoggedModelRequest {
    const completeSource = source.endsWith("\n")
        ? source
        : source.slice(0, source.lastIndexOf("\n") + 1);
    const lines = completeSource.trimEnd().split("\n");

    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index];
        if (line === undefined || line.length === 0) {
            continue;
        }
        let value: unknown;
        try {
            value = JSON.parse(line);
        } catch {
            throw new Error(`${path} contains malformed diagnostic JSON`);
        }
        if (isRecord(value) && value.type === "model_request") {
            if (value.sessionId !== sessionId) {
                continue;
            }
            if (value.messages === undefined) {
                throw new Error(`No saved model request for session ${sessionId}. One is saved when a turn ends.`);
            }
            if (!isLoggedModelRequest(value)) {
                throw new Error(`${path} contains an invalid model request`);
            }
            return value;
        }
    }
    throw new Error(`${path} has no model request for session ${sessionId}`);
}

function isLoggedModelRequest(value: unknown): value is LoggedModelRequest {
    if (!isRecord(value)) {
        return false;
    }
    return value.type === "model_request"
        && typeof value.timestamp === "string"
        && typeof value.sessionId === "string"
        && (value.provider === undefined
            || (typeof value.provider === "string" && value.provider.length > 0))
        && typeof value.model === "string"
        && value.model.length > 0
        && typeof value.maxTokens === "number"
        && Number.isInteger(value.maxTokens)
        && value.maxTokens > 0
        && (value.reasoningEffort === undefined
            || isReasoningEffort(value.reasoningEffort))
        && typeof value.systemPrompt === "string"
        && Array.isArray(value.messages)
        && value.messages.every(isModelMessage)
        && Array.isArray(value.tools)
        && value.tools.every(isModelTool)
        && (value.promptContributions === undefined
            || (
                Array.isArray(value.promptContributions)
                && value.promptContributions.every((entry, order) =>
                    isPromptContributionMetadata(entry)
                    && entry.order === order
                )
            ));
}

function isPromptContributionMetadata(
    value: unknown,
): value is PromptContributionMetadata {
    return isRecord(value)
        && typeof value.id === "string"
        && value.id.length > 0
        && typeof value.owner === "string"
        && value.owner.length > 0
        && (value.target === "stable"
            || value.target === "contextual"
            || value.target === "turn")
        && typeof value.order === "number"
        && Number.isSafeInteger(value.order)
        && value.order >= 0
        && typeof value.bytes === "number"
        && Number.isSafeInteger(value.bytes)
        && value.bytes >= 0
        && typeof value.sha256 === "string"
        && /^[a-f0-9]{64}$/.test(value.sha256);
}

function isModelMessage(value: unknown): value is ModelMessage {
    if (!isRecord(value) || !Array.isArray(value.content)) {
        return false;
    }
    if (value.role === "user") {
        return (value.internal === undefined || typeof value.internal === "boolean")
            && (value.approvalUserText === undefined || typeof value.approvalUserText === "string")
            && (value.compactionBarrier === undefined
                || typeof value.compactionBarrier === "boolean")
            && (value.arrivedDuringTurn === undefined
                || typeof value.arrivedDuringTurn === "boolean")
            && value.content.every((block) =>
                isTextContent(block) || isImageAttachmentContent(block)
            );
    }
    if (value.role === "tool_result") {
        return typeof value.toolCallId === "string"
            && typeof value.toolName === "string"
            && typeof value.isError === "boolean"
            && (value.processId === undefined
                || (typeof value.processId === "string"
                    && value.processId.length > 0))
            && value.content.every(isTextContent);
    }
    if (value.role !== "assistant") {
        return false;
    }
    return isModelSource(value.source)
        && isModelUsage(value.usage)
        && isStopReason(value.stopReason)
        && (value.errorMessage === undefined
            || typeof value.errorMessage === "string")
        && value.content.every(isAssistantContent);
}

function isTextContent(value: unknown): boolean {
    return isRecord(value)
        && value.type === "text"
        && typeof value.text === "string";
}

function isImageAttachmentContent(value: unknown): boolean {
    return isRecord(value)
        && value.type === "image_attachment"
        && typeof value.attachmentId === "string"
        && value.attachmentId.length > 0;
}

function isAssistantContent(value: unknown): boolean {
    if (!isRecord(value)) {
        return false;
    }
    if (value.type === "text") {
        return typeof value.text === "string";
    }
    if (value.type === "thinking") {
        return typeof value.text === "string"
            && (value.signature === undefined
                || typeof value.signature === "string");
    }
    return value.type === "tool_call"
        && typeof value.id === "string"
        && typeof value.name === "string"
        && isRecord(value.input)
        && (value.signature === undefined || typeof value.signature === "string");
}

function isModelSource(value: unknown): boolean {
    return isRecord(value)
        && typeof value.provider === "string"
        && typeof value.api === "string"
        && typeof value.model === "string"
        && (value.responseModel === undefined
            || typeof value.responseModel === "string");
}

function isModelUsage(value: unknown): boolean {
    return isRecord(value)
        && typeof value.inputTokens === "number"
        && typeof value.outputTokens === "number"
        && typeof value.cachedInputTokens === "number"
        && (value.cacheWriteInputTokens === undefined
            || typeof value.cacheWriteInputTokens === "number")
        && typeof value.reasoningTokens === "number"
        && typeof value.totalTokens === "number"
        && (value.cost === undefined || typeof value.cost === "number");
}

function isStopReason(value: unknown): boolean {
    return value === "stop"
        || value === "length"
        || value === "tool_use"
        || value === "content_filter"
        || value === "aborted"
        || value === "error";
}

function isModelTool(value: unknown): value is ModelTool {
    return isRecord(value)
        && typeof value.name === "string"
        && typeof value.description === "string"
        && isRecord(value.inputSchema);
}

function isReasoningEffort(value: unknown): boolean {
    return typeof value === "string" && value.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function resolveEventLogPath(
    sessionId: string,
    cwd: string,
    root?: string,
): Promise<string> {
    const sharded = root === undefined
        ? defaultEventLogPath(sessionId, cwd)
        : defaultEventLogPath(sessionId, cwd, root);
    try {
        await stat(sharded);
        return sharded;
    } catch {
        return root === undefined
            ? legacyEventLogPath(sessionId)
            : legacyEventLogPath(sessionId, root);
    }
}
