import { attachSettled, release, withinHostWait } from "./session-attach.ts";
import type { TranscriptEntry, UiRequestUpdate } from "../engine/protocol.ts";

export interface SessionPending {
    readonly requestId: string;
    readonly kind: "approval" | "question" | "configuration";
    readonly summary: string;
}

export interface SessionStatus {
    readonly state: "idle" | "working" | "waiting";
    readonly contextTokens?: number;
    readonly contextCapacity?: number;
    readonly spendUsd?: number;
    readonly subagentsRunning: number;
    readonly backgroundCommands: number;
    readonly queuedPrompts: number;
    // Queued prompts that run only when someone releases them, as after an interrupt.
    readonly heldPrompts: number;
    readonly pending?: SessionPending;
    // The error that ended the last turn, until the next turn starts.
    readonly failure?: string;
}

const SUMMARY_LIMIT = 200;

export async function readSessionStatusThroughHost(
    socketPath: string,
    agentId: string,
): Promise<SessionStatus> {
    const session = await attachSettled(socketPath, agentId);
    try {
        const { client, history, queue, request } = session;
        const costs = (history.usage?.rows ?? [])
            .map((row) => row.cost)
            .filter((cost): cost is number => cost !== undefined);
        const state = history.status ?? "idle";
        const pending = pendingFrom(request);
        // While a turn runs, the next queued prompt is released when it ends, and the last error is stale.
        const held = state === "idle" ? queue?.prompts.filter((prompt) => prompt.state === "held").length ?? 0 : 0;
        const failure = state === "idle" ? lastTurnFailure(history.entries) : undefined;
        const context = history.context;
        return {
            state,
            ...(context === undefined ? {} : {
                contextTokens: context.tokens,
                ...(context.capacity === undefined ? {} : { contextCapacity: context.capacity }),
            }),
            ...(costs.length === 0
                ? {}
                : { spendUsd: costs.reduce((sum, cost) => sum + cost, 0) }),
            subagentsRunning: client.backgroundAgents.running,
            backgroundCommands: await withinHostWait(client.readBackgroundCommandCount(), "background command count"),
            queuedPrompts: queue?.prompts.length ?? 0,
            heldPrompts: held,
            ...(pending === undefined ? {} : { pending }),
            ...(failure === undefined ? {} : { failure }),
        };
    } finally {
        await release(session.client);
    }
}

function pendingFrom(update: UiRequestUpdate | undefined): SessionPending | undefined {
    if (update === undefined) return undefined;
    const body = update.request;
    if (body.type === "tool_approval") {
        const input = JSON.stringify(body.toolCall.input);
        return {
            requestId: update.requestId,
            kind: "approval",
            summary: truncate(`${body.toolCall.name} ${input}`),
        };
    }
    if (body.type === "user_question") {
        return { requestId: update.requestId, kind: "question", summary: truncate(body.question) };
    }
    if (body.type === "configuration_required") {
        return { requestId: update.requestId, kind: "configuration", summary: truncate(body.reason) };
    }
    return undefined;
}

const SIDE_ENTRY_KINDS: ReadonlySet<TranscriptEntry["kind"]> = new Set(["harness", "hook_context", "delivery", "model_substitution"]);

// An interrupted turn ends with outcome "aborted" and is not a failure.
function lastTurnFailure(entries: readonly TranscriptEntry[]): string | undefined {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index]!;
        if (SIDE_ENTRY_KINDS.has(entry.kind)) continue;
        if (entry.kind !== "error" || entry.outcome !== "error") return undefined;
        return truncate(entry.detail ?? "The turn failed");
    }
    return undefined;
}

function truncate(text: string): string {
    return text.length <= SUMMARY_LIMIT ? text : `${text.slice(0, SUMMARY_LIMIT - 1)}…`;
}
