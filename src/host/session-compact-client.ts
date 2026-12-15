import { randomUUID } from "node:crypto";

import type { AgentUpdate, CompactionUpdate } from "../engine/protocol.ts";
import { attachSettled, receiveWithin, release } from "./session-attach.ts";

export type CompactOutcome = NonNullable<CompactionUpdate["outcome"]>;

export interface CompactResult {
    readonly outcome: CompactOutcome;
    readonly before?: number;
    readonly after?: number;
    readonly reason?: string;
}

export interface CompactTiming {
    readonly startWaitMs?: number;
    readonly finishWaitMs?: number;
}

const START_WAIT_MS = 5_000;
const FINISH_WAIT_MS = 600_000;

// The host answers compact with progress updates only, so the outcome is read from the finished phase.
export async function compactThroughHost(
    socketPath: string,
    agentId: string,
    timing: CompactTiming = {},
): Promise<CompactResult> {
    const startWaitMs = timing.startWaitMs ?? START_WAIT_MS;
    const finishWaitMs = timing.finishWaitMs ?? FINISH_WAIT_MS;
    const session = await attachSettled(socketPath, agentId);
    try {
        await session.client.send({ type: "compact", requestId: randomUUID() });
        let started = false;
        let deadline = Date.now() + startWaitMs;
        for (;;) {
            const update: AgentUpdate | undefined = await receiveWithin(session.client, deadline - Date.now());
            if (update === undefined) {
                throw new Error(started ? "the compaction did not finish in time" : "the session did not start compacting");
            }
            if (update.type !== "compaction") continue;
            if (update.phase === "started") {
                started = true;
                deadline = Date.now() + finishWaitMs;
                continue;
            }
            const outcome = update.outcome;
            if (outcome === undefined) throw new Error("the compaction finished without an outcome");
            return toResult(outcome, update);
        }
    } finally {
        await release(session.client);
    }
}

function toResult(outcome: CompactOutcome, update: CompactionUpdate): CompactResult {
    return {
        outcome,
        ...(update.before === undefined ? {} : { before: update.before }),
        ...(update.after === undefined ? {} : { after: update.after }),
        ...(update.reason === undefined ? {} : { reason: update.reason }),
    };
}
