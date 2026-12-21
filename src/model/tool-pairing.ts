import type { AssistantMessage, ModelMessage, ToolCallContent } from "./types.ts";

/** The calls still waiting for a result, in call order. */
export class UnansweredToolCalls {
    private calls: ToolCallContent[] = [];

    observe(message: ModelMessage): void {
        if (message.role === "assistant") {
            const made = message.content.filter((part) => part.type === "tool_call");
            // A result answers the newest message that used its id, so an older call can no longer get one.
            const olderCalls = this.calls.filter((older) => !made.some((call) => call.id === older.id));
            this.calls = [...olderCalls, ...made];
        } else if (message.role === "tool_result") {
            const answered = this.calls.findIndex((call) => call.id === message.toolCallId);
            if (answered !== -1) this.calls.splice(answered, 1);
        }
    }

    list(): readonly ToolCallContent[] {
        return this.calls;
    }
}

// An id may be used again once its earlier calls are answered, because a provider may repeat ids.
export function assertToolCallsPaired(
    messages: readonly ModelMessage[],
    subject: string,
): void {
    const made = new Set<string>();
    const unanswered = new Map<string, number>();
    for (const message of messages) {
        if (message.role === "tool_result") {
            const id = message.toolCallId;
            const waiting = unanswered.get(id) ?? 0;
            if (waiting === 0) {
                const problem = made.has(id) ? "twice" : "before it is made";
                throw new Error(`${subject} answers tool call ${id} ${problem}`);
            }
            unanswered.set(id, waiting - 1);
        } else if (message.role === "assistant") {
            const ids = toolCallIds(message);
            const early = ids.find((id) => (unanswered.get(id) ?? 0) > 0);
            if (early !== undefined) {
                throw new Error(`${subject} makes tool call ${early} again before it is answered`);
            }
            for (const id of ids) {
                made.add(id);
                unanswered.set(id, (unanswered.get(id) ?? 0) + 1);
            }
        }
    }
    for (const [id, waiting] of unanswered) {
        if (waiting > 0) throw new Error(`${subject} leaves tool call ${id} unanswered`);
    }
}

function toolCallIds(message: AssistantMessage): string[] {
    return message.content.flatMap((part) => part.type === "tool_call" ? [part.id] : []);
}
