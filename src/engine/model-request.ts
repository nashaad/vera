import type {
    ModelMessage,
    ModelReasoningEffort,
    ModelRequest,
    ModelTool,
    UserMessage,
} from "../model/types.ts";
import { projectSystemPrompt } from "./assemble.ts";
import {
    memoryMetadata,
    type MemoryMetadata,
    type MemorySnapshot,
} from "./memory.ts";
import {
    instructionMetadata,
    type InstructionMetadata,
    type InstructionSnapshot,
} from "./repo-instructions.ts";
import type { PromptContribution } from "./prompt-contributions.ts";
import type { RuleSnapshot } from "./rules.ts";

export interface ModelRequestSnapshot {
    readonly provider?: string;
    readonly model: string;
    readonly maxTokens: number;
    readonly reasoningEffort?: ModelReasoningEffort;
    readonly messages: readonly ModelMessage[];
    readonly tools: readonly ModelTool[];
    readonly workspace: string;
    readonly chatFolder?: boolean;
    readonly notesOffer?: boolean;
    readonly scratchDir?: string;
    readonly date: Date;
    readonly userInstructions?: InstructionSnapshot;
    readonly repoInstructions: InstructionSnapshot;
    readonly rules?: RuleSnapshot;
    readonly memory?: MemorySnapshot;
    readonly disabledPromptContributions?: readonly string[];
    readonly promptContributionOrder?: readonly string[];
    readonly additionalContextualContributions?: readonly PromptContribution[];
    readonly agentInstructions?: string;
    readonly isSubagent?: boolean;
    readonly signal: AbortSignal;
}

export interface ProjectedModelRequest extends Omit<ModelRequest, "messages"> {
    readonly maxTokens: number;
    readonly systemPrompt: string;
    readonly messages: readonly ModelMessage[];
    readonly tools: readonly ModelTool[];
    readonly projectInstructions: InstructionMetadata;
    readonly memory?: MemoryMetadata;
}

export interface ModelRequestProjection {
    readonly request: ProjectedModelRequest;
    readonly promptContributions: readonly PromptContribution[];
}

export function buildModelRequest(
    snapshot: ModelRequestSnapshot,
): ProjectedModelRequest {
    return projectModelRequest(snapshot).request;
}

export function projectModelRequest(
    snapshot: ModelRequestSnapshot,
): ModelRequestProjection {
    const messages = Object.freeze(snapshot.messages
        .filter(isReplayableModelMessage)
        .map(
            (message): ModelMessage | undefined => {
                if (message.role === "user") {
                    const modelMessage = message.approvalUserText === undefined
                            && message.forwardedFrom === undefined
                            && message.sourceAgentId === undefined
                            && message.brief === undefined
                        ? message
                        : withoutUserOnlyMetadata(message);
                    const sendable = withoutEmptyUserText(modelMessage);
                    if (sendable === undefined) return undefined;
                    return sendable.arrivedDuringTurn === true
                        ? wrapArrivedDuringTurn(sendable)
                        : sendable;
                }
                if (message.role === "assistant" && "stopCause" in message) {
                    const { stopCause: _stopCause, ...modelMessage } = message;
                    return modelMessage;
                }
                if (message.role !== "tool_result") return message;
                return {
                    role: "tool_result",
                    toolCallId: message.toolCallId,
                    toolName: message.toolName,
                    content: message.content,
                    isError: message.isError,
                };
            },
        )
        .filter((message): message is ModelMessage => message !== undefined));
    const tools = Object.freeze([...snapshot.tools]);
    const prompt = projectSystemPrompt({
        tools,
        workspace: snapshot.workspace,
        ...(snapshot.chatFolder === true ? { chatFolder: true } : {}),
        ...(snapshot.notesOffer === true ? { notesOffer: true } : {}),
        ...(snapshot.scratchDir === undefined
            ? {}
            : { scratchDir: snapshot.scratchDir }),
        date: snapshot.date,
        ...(snapshot.userInstructions === undefined
            ? {}
            : { userInstructions: snapshot.userInstructions }),
        projectInstructions: snapshot.repoInstructions,
        ...(snapshot.rules === undefined ? {} : { rules: snapshot.rules }),
        ...(snapshot.memory === undefined ? {} : { memory: snapshot.memory }),
        ...(snapshot.disabledPromptContributions === undefined
            ? {}
            : {
                disabledContributions: snapshot.disabledPromptContributions,
            }),
        ...(snapshot.promptContributionOrder === undefined
            ? {}
            : {
                contributionOrder: snapshot.promptContributionOrder,
            }),
        ...(snapshot.additionalContextualContributions === undefined
            ? {}
            : {
                additionalContextualContributions:
                    snapshot.additionalContextualContributions,
            }),
        ...(snapshot.agentInstructions === undefined
            ? {}
            : { agentInstructions: snapshot.agentInstructions }),
        ...(snapshot.isSubagent === true ? { isSubagent: true } : {}),
    });
    const request = Object.freeze({
        ...(snapshot.provider === undefined ? {} : { provider: snapshot.provider }),
        model: snapshot.model,
        maxTokens: snapshot.maxTokens,
        ...(snapshot.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: snapshot.reasoningEffort }),
        systemPrompt: prompt.systemPrompt,
        messages,
        tools,
        projectInstructions: instructionMetadata(
            snapshot.repoInstructions,
        ),
        ...(snapshot.memory === undefined
            ? {}
            : { memory: memoryMetadata(snapshot.memory) }),
        signal: snapshot.signal,
    });
    return Object.freeze({
        request,
        promptContributions: prompt.contributions,
    });
}

/** Anthropic rejects an empty text block, so an image-only turn must not resend one. */
export function withoutEmptyUserText(message: UserMessage): UserMessage | undefined {
    const content = message.content.filter((block) =>
        block.type !== "text" || block.text.trim().length > 0
    );
    if (content.length === message.content.length) return message;
    // A message left with no blocks says nothing, so it leaves the request too.
    if (content.length === 0) return undefined;
    return { ...message, content };
}

function withoutUserOnlyMetadata(message: UserMessage): UserMessage {
    const {
        approvalUserText: _approvalUserText,
        forwardedFrom: _forwardedFrom,
        sourceAgentId: _sourceAgentId,
        brief: _brief,
        ...rest
    } = message;
    return rest;
}

function wrapArrivedDuringTurn(message: UserMessage): UserMessage {
    const { arrivedDuringTurn: _arrived, ...rest } = message;
    const reminder = (body: string): string => "<system-reminder>\n"
        + "The user sent a new message while you were working:\n"
        + `${body}\n\n`
        + "IMPORTANT: After completing your current task, you MUST"
        + " address the user's message above. Do not ignore it.\n"
        + "</system-reminder>";
    const hasText = message.content.some((block) => block.type === "text");
    // An image-only steer has no text block to carry the reminder, so one is added
    // with an empty body, matching what an empty text block used to send.
    const content: UserMessage["content"] = hasText
        ? message.content.map((block) =>
            block.type === "text"
                ? { type: "text", text: reminder(block.text) }
                : block
        )
        : [{ type: "text", text: reminder("") }, ...message.content];
    return { ...rest, content };
}

function isReplayableModelMessage(message: ModelMessage): boolean {
    if (message.role !== "assistant") {
        return true;
    }
    return message.content.some((block) => {
        if (block.type === "tool_call") {
            return true;
        }
        if (block.type === "thinking") {
            return block.text.length > 0 || block.signature !== undefined;
        }
        return block.text.length > 0;
    });
}
