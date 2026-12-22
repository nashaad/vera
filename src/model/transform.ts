import type {
    AssistantContent,
    AssistantMessage,
    ModelInputMessage,
    ModelSource,
    ModelInputToolResultMessage,
    ToolCallContent,
    ToolResultMessage,
} from "./types.ts";

export interface TransformMessagesOptions {
    readonly target: ModelSource;
    readonly normalizeToolCallId?: (id: string) => string;
}

// Some providers reject a longer tool-call id.
const TOOL_CALL_ID_LIMIT = 64;

// One tool call in the history. `sentId` is unique in the request, because a provider may give two
// calls the same id. A skipped call belongs to a failed message, so neither it nor its result is sent.
interface TrackedCall {
    readonly originalId: string;
    readonly sentId: string;
    readonly name: string;
    readonly skipped: boolean;
    answered: boolean;
}

// Both maps are keyed by the message's position in the history.
interface TrackedHistory {
    readonly callsMade: ReadonlyMap<number, readonly TrackedCall[]>;
    readonly callAnswered: ReadonlyMap<number, TrackedCall>;
}

export function transformMessages(
    messages: readonly ModelInputMessage[],
    options: TransformMessagesOptions,
): ModelInputMessage[] {
    const history = trackToolCalls(messages, options);
    const transformed: ModelInputMessage[] = [];

    for (let index = 0; index < messages.length; index += 1) {
        const message = messages[index]!;
        if (message.role === "assistant") {
            if (shouldSkip(message)) continue;
            const calls = history.callsMade.get(index)!;
            transformed.push(transformAssistant(message, calls, options.target));
            const adjacent = adjacentResults(messages, index + 1, calls, history);
            const results = resultsInCallOrder(calls, adjacent);
            if (results !== undefined) {
                transformed.push(...results);
                index += adjacent.length;
                continue;
            }
            for (const call of calls) {
                if (!call.answered) transformed.push(missingToolResult(call));
            }
            continue;
        }

        if (message.role === "tool_result") {
            const call = history.callAnswered.get(index);
            if (call?.skipped) continue;
            transformed.push(call === undefined ? { ...message } : { ...message, toolCallId: call.sentId });
            continue;
        }

        transformed.push(message);
    }

    return transformed;
}

// Matches each result to the nearest earlier message that made a call with its id. Results for calls
// that share an id within one message are matched in call order.
function trackToolCalls(
    messages: readonly ModelInputMessage[],
    options: TransformMessagesOptions,
): TrackedHistory {
    const callsMade = new Map<number, readonly TrackedCall[]>();
    const callAnswered = new Map<number, TrackedCall>();
    const latestCalls = new Map<string, TrackedCall[]>();
    const uniqueId = createUniqueIds();

    messages.forEach((message, index) => {
        if (message.role === "assistant") {
            const skipped = shouldSkip(message);
            const calls = message.content.filter((block) => block.type === "tool_call").map((block) => ({
                originalId: block.id,
                sentId: skipped ? block.id : uniqueId(options.normalizeToolCallId?.(block.id) ?? block.id),
                name: block.name,
                skipped,
                answered: false,
            }));
            callsMade.set(index, calls);
            for (const call of calls) {
                latestCalls.set(call.originalId, calls.filter((other) => other.originalId === call.originalId));
            }
        } else if (message.role === "tool_result") {
            const candidates = latestCalls.get(message.toolCallId);
            // A second result for an answered call keeps that call's id.
            const call = candidates?.find((candidate) => !candidate.answered) ?? candidates?.at(-1);
            if (call === undefined) return;
            call.answered = true;
            callAnswered.set(index, call);
        }
    });
    return { callsMade, callAnswered };
}

// The first use of an id keeps it; later uses get `_2`, `_3` and so on. The same history always
// gives the same ids, so an unchanged prefix stays cached.
function createUniqueIds(): (id: string) => string {
    const used = new Set<string>();
    const uses = new Map<string, number>();
    return (id) => {
        let use = (uses.get(id) ?? 0) + 1;
        let candidate = numberedId(id, use);
        while (used.has(candidate)) {
            use += 1;
            candidate = numberedId(id, use);
        }
        uses.set(id, use);
        used.add(candidate);
        return candidate;
    };
}

function numberedId(id: string, use: number): string {
    if (use === 1) return id;
    const suffix = `_${use}`;
    return id.slice(0, TOOL_CALL_ID_LIMIT - suffix.length) + suffix;
}

interface AdjacentResult {
    readonly call: TrackedCall;
    readonly result: ModelInputToolResultMessage;
}

function adjacentResults(
    messages: readonly ModelInputMessage[],
    start: number,
    calls: readonly TrackedCall[],
    history: TrackedHistory,
): AdjacentResult[] {
    const adjacent: AdjacentResult[] = [];
    for (let index = start; index < messages.length; index += 1) {
        const result = messages[index]!;
        const call = history.callAnswered.get(index);
        if (result.role !== "tool_result" || call === undefined || !calls.includes(call)) break;
        adjacent.push({ call, result });
    }
    return adjacent;
}

// When some calls have no result and the rest directly follow in call order, the missing ones are
// filled in at their place. Any other arrangement returns undefined.
function resultsInCallOrder(
    calls: readonly TrackedCall[],
    adjacent: readonly AdjacentResult[],
): ModelInputToolResultMessage[] | undefined {
    const answered = calls.filter((call) => call.answered);
    const inOrder = adjacent.length === answered.length
        && adjacent.every(({ call }, position) => call === answered[position]);
    if (adjacent.length === 0 || answered.length === calls.length || !inOrder) return undefined;
    const resultByCall = new Map(adjacent.map(({ call, result }) => [call, result]));
    return calls.map((call) => {
        const result = resultByCall.get(call);
        return result === undefined ? missingToolResult(call) : { ...result, toolCallId: call.sentId };
    });
}

function transformAssistant(
    message: AssistantMessage,
    calls: readonly TrackedCall[],
    target: ModelSource,
): AssistantMessage {
    const sameWireFormat = message.source.provider === target.provider && message.source.api === target.api;
    let position = 0;
    const content = message.content.map((block): AssistantContent => {
        if (block.type === "thinking") {
            return sameWireFormat ? block : { type: "text", text: block.text };
        }
        if (block.type !== "tool_call") return block;
        const id = calls[position]!.sentId;
        position += 1;
        const toolCall: ToolCallContent = { type: "tool_call", id, name: block.name, input: block.input };
        return sameWireFormat && block.signature !== undefined
            ? { ...toolCall, signature: block.signature }
            : toolCall;
    });
    return { ...message, content };
}

function shouldSkip(message: AssistantMessage): boolean {
    return message.stopReason === "error" || message.stopReason === "aborted";
}

function missingToolResult(call: TrackedCall): ToolResultMessage {
    return {
        role: "tool_result",
        toolCallId: call.sentId,
        toolName: call.name,
        content: [{ type: "text", text: "Tool call did not receive a result." }],
        isError: true,
    };
}
