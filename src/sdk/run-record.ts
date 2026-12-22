import type { EngineEvent } from "../engine/events.ts";
import type {
    SessionModelUsage,
    SessionModelUsageRow,
} from "../engine/protocol.ts";

export interface AgentRunToolCall {
    readonly id: string;
    readonly name: string;
    readonly args: Readonly<Record<string, unknown>>;
    /** Absent when the run stopped before the tool finished. */
    readonly output?: string;
    readonly isError?: boolean;
    readonly exitCode?: number;
    readonly durationMs?: number;
}

/** Tool calls in the order they started. A finished call pairs with the first unfinished one that has its id. */
export class ToolCallRecord {
    private readonly calls: AgentRunToolCall[] = [];

    observe(event: EngineEvent): void {
        if (event.type === "tool_execution_started") {
            this.calls.push({
                id: event.toolCall.id,
                name: event.toolCall.name,
                args: event.toolCall.input,
            });
            return;
        }
        if (event.type !== "tool_execution_finished") return;
        const position = this.calls.findIndex((call) =>
            call.id === event.toolCall.id && call.output === undefined
        );
        const finished: AgentRunToolCall = {
            id: event.toolCall.id,
            name: event.toolCall.name,
            args: event.toolCall.input,
            output: event.result.content.map((part) => part.text).join(""),
            isError: event.result.isError,
            ...(event.result.exitCode === undefined
                ? {}
                : { exitCode: event.result.exitCode }),
            durationMs: event.durationMs,
        };
        if (position === -1) this.calls.push(finished);
        else this.calls[position] = finished;
    }

    list(): readonly AgentRunToolCall[] {
        return [...this.calls];
    }
}

/** Session usage is cumulative; a continued session subtracts what it held before the run. */
export function usageSince(
    before: SessionModelUsage,
    after: SessionModelUsage,
): SessionModelUsage {
    const rows: SessionModelUsageRow[] = [];
    for (const row of after.rows) {
        const prior = before.rows.find((candidate) =>
            candidate.provider === row.provider && candidate.model === row.model
        );
        if (prior === undefined) {
            rows.push(row);
            continue;
        }
        if (row.calls === prior.calls) continue;
        rows.push({
            provider: row.provider,
            model: row.model,
            calls: row.calls - prior.calls,
            durationMs: row.durationMs - prior.durationMs,
            inputTokens: row.inputTokens - prior.inputTokens,
            outputTokens: row.outputTokens - prior.outputTokens,
            cachedInputTokens: row.cachedInputTokens - prior.cachedInputTokens,
            ...(row.cacheWriteInputTokens === undefined
                ? {}
                : {
                    cacheWriteInputTokens: row.cacheWriteInputTokens
                        - (prior.cacheWriteInputTokens ?? 0),
                }),
            reasoningTokens: row.reasoningTokens - prior.reasoningTokens,
            totalTokens: row.totalTokens - prior.totalTokens,
            ...(row.cost === undefined
                ? {}
                : { cost: row.cost - (prior.cost ?? 0) }),
            callsWithoutCost: row.callsWithoutCost - prior.callsWithoutCost,
        });
    }
    return { rows };
}
