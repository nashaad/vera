import type { EngineEvent } from "../engine/events.ts";
import type {
    AgentUpdate,
    ToolFinishedUpdate,
    ToolStartedUpdate,
    TurnFinishedUpdate,
} from "../engine/protocol.ts";
import type { TurnLimitFacts } from "./session-limits.ts";
import { sessionTurnTextPart } from "../store/session-store.ts";

export interface ToolTruncationFacts {
    readonly originalBytes: number;
    readonly retainedBytes: number;
    readonly spillPath?: string;
}

export interface ToolStartedFacts {
    readonly toolCallId?: string;
}

export interface ToolFinishedFacts {
    readonly toolCallId?: string;
    readonly truncation?: ToolTruncationFacts;
    readonly agentName?: string;
}

export interface TurnFinishedFacts {
    readonly finalText?: string;
    readonly requestId?: string;
    readonly joinedRequestIds?: readonly string[];
    /** The JSON value that fits the prompt's schema. Present with any JSON value, null included. */
    readonly output?: unknown;
    readonly outputError?: string;
    readonly limits?: TurnLimitFacts;
}

export type HostToolStartedUpdate = ToolStartedUpdate & ToolStartedFacts;
export type HostToolFinishedUpdate = ToolFinishedUpdate & ToolFinishedFacts;
export type HostTurnFinishedUpdate = TurnFinishedUpdate & TurnFinishedFacts;

/** Bounds the events waiting for their update. A turn end clears them, so this only binds a stream that never ends a turn. */
const MAX_PENDING_FACTS = 512;

interface StartedCall {
    readonly tool: string;
    readonly argsKey: string;
    readonly facts: ToolStartedFacts;
}

interface FinishedCall {
    readonly tool: string;
    readonly output: string;
    readonly isError: boolean;
    readonly facts: ToolFinishedFacts;
}

function pushBounded<T>(queue: T[], entry: T): void {
    queue.push(entry);
    if (queue.length > MAX_PENDING_FACTS) queue.shift();
}

/**
 * Pairs each engine event with the encoded update it produces. Updates and events travel on
 * separate paths in worker mode, so each kind keeps its own queue. An update claims the earliest
 * queued event whose tool and content match. Events skipped over had no update and are dropped;
 * an update with no queued event carries no facts and leaves the queues alone.
 */
export class EngineUpdateFacts {
    private readonly started: StartedCall[] = [];
    private readonly finished: FinishedCall[] = [];
    private readonly turns: (string | undefined)[] = [];

    observe(event: EngineEvent): void {
        if (event.type === "tool_execution_started") {
            pushBounded(this.started, {
                tool: event.toolCall.name,
                argsKey: JSON.stringify(event.toolCall.input),
                facts: callIdOf(event.toolCall.id),
            });
            return;
        }
        if (event.type === "tool_execution_finished") {
            const agentName = event.toolCall.name === "subagent"
                && typeof event.toolCall.input.agent === "string"
                && event.toolCall.input.agent.length > 0
                ? event.toolCall.input.agent
                : undefined;
            const truncation = event.truncation;
            pushBounded(this.finished, {
                tool: event.toolCall.name,
                output: textOf(event.result.content),
                isError: event.result.isError,
                facts: {
                    ...callIdOf(event.toolCall.id),
                    ...(truncation === undefined ? {} : {
                        truncation: {
                            originalBytes: truncation.originalBytes,
                            retainedBytes: truncation.retainedBytes,
                            ...(truncation.spillPath === undefined ? {} : { spillPath: truncation.spillPath }),
                        },
                    }),
                    ...(agentName === undefined ? {} : { agentName }),
                },
            });
            return;
        }
        if (event.type === "turn_finished") {
            pushBounded(this.turns, sessionTurnTextPart(event.message)?.text);
        }
    }

    annotate(update: AgentUpdate): AgentUpdate {
        if (update.type === "tool_started") {
            const index = this.started.findIndex((call) =>
                call.tool === update.tool && call.argsKey === JSON.stringify(update.args));
            if (index < 0) return update;
            const call = this.started[index]!;
            this.started.splice(0, index + 1);
            const annotated: HostToolStartedUpdate = { ...update, ...call.facts };
            return annotated;
        }
        if (update.type === "tool_finished") {
            const output = update.output ?? "";
            const index = this.finished.findIndex((call) =>
                call.tool === update.tool
                && call.output === output
                && call.isError === (update.isError === true));
            if (index < 0) return update;
            const call = this.finished[index]!;
            this.finished.splice(0, index + 1);
            const annotated: HostToolFinishedUpdate = { ...update, ...call.facts };
            return annotated;
        }
        if (update.type === "turn_finished") {
            const finalText = this.turns.shift();
            this.started.length = 0;
            this.finished.length = 0;
            const annotated: HostTurnFinishedUpdate = finalText === undefined
                ? update
                : { ...update, finalText };
            return annotated;
        }
        if (update.type === "agent_failed") {
            this.started.length = 0;
            this.finished.length = 0;
            this.turns.length = 0;
        }
        return update;
    }
}

/** Clients refuse an update whose call ID is empty. */
function callIdOf(id: string): ToolStartedFacts {
    return id.length === 0 ? {} : { toolCallId: id };
}

function textOf(content: readonly { readonly type: string; readonly text?: string }[]): string {
    return content.flatMap((part) => part.type === "text" && part.text !== undefined
        ? [part.text]
        : []).join("\n");
}
