import { attachSettled, release, withinHostWait } from "./session-attach.ts";
import type { UiRequestUpdate } from "../engine/protocol.ts";

export interface SessionPending {
    readonly requestId: string;
    readonly kind: "approval" | "question";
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
    readonly pending?: SessionPending;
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
        const pending = pendingFrom(request);
        const context = history.context;
        return {
            state: history.status ?? "idle",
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
            ...(pending === undefined ? {} : { pending }),
        };
    } finally {
        await release(session.client);
    }
}

// Configuration requests are not approvals or questions, so they report no pending item.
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
    return undefined;
}

function truncate(text: string): string {
    return text.slice(0, SUMMARY_LIMIT);
}
