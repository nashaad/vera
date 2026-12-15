import { randomUUID } from "node:crypto";

import type {
    AgentUpdate,
    TimelineActionRejectionReason,
    TimelineBoundary,
    TimelineReplyUpdate,
} from "../engine/protocol.ts";
import type { AttachedAgentClient } from "./attached-client.ts";
import { attachSettled, receiveWithin, release } from "./session-attach.ts";

const REPLY_WAIT_MS = 5_000;

export interface RewindPoint {
    readonly number: number;
    readonly userMessageId: string;
    readonly timestamp: string;
    readonly prompt: string;
}

export interface RewindResult {
    readonly prompt: string;
    readonly keptMessageCount: number;
    readonly setAsideMessageCount: number;
}

export class RewindRefusedError extends Error {
    override readonly name = "RewindRefusedError";
}

const REJECTION_TEXT: Record<TimelineActionRejectionReason, string> = {
    busy: "the session is working; interrupt it first",
    plan_expired: "the session changed; try again",
    session_changed: "the session changed; try again",
    boundary_missing: "that prompt is gone; list again",
    not_plan_owner: "rewind is not available for this session",
    unavailable: "rewind is not available for this session",
};

// The host lists boundaries oldest first, so the list is numbered in that order from 1.
export async function listRewindPointsThroughHost(socketPath: string, agentId: string): Promise<readonly RewindPoint[]> {
    const session = await attachSettled(socketPath, agentId);
    try {
        return await listPoints(session.client);
    } finally {
        await release(session.client);
    }
}

export async function rewindThroughHost(socketPath: string, agentId: string, target: number | "last"): Promise<RewindResult> {
    const session = await attachSettled(socketPath, agentId);
    try {
        const points = await listPoints(session.client);
        const point = pickPoint(points, target);
        const previewId = randomUUID();
        await session.client.send({
            type: "preview_timeline_action",
            requestId: previewId,
            boundaryId: point.userMessageId,
            action: "rewind_conversation",
        });
        const preview = await awaitTimelineReply(session.client, previewId, "rewind preview");
        if (preview.type === "timeline_action_rejected") throw refusal(preview.reason);
        if (preview.type !== "timeline_action_preview") throw new Error("Host did not answer the rewind preview request");

        const applyId = randomUUID();
        await session.client.send({ type: "apply_timeline_action", requestId: applyId, planId: preview.plan.planId });
        const applied = await awaitTimelineReply(session.client, applyId, "rewind apply");
        if (applied.type === "timeline_action_rejected") throw refusal(applied.reason);
        if (applied.type !== "timeline_action_applied") throw new Error("Host did not answer the rewind apply request");

        return {
            prompt: preview.plan.boundary.prompt,
            keptMessageCount: preview.plan.keptMessageCount,
            setAsideMessageCount: preview.plan.setAsideMessageCount,
        };
    } finally {
        await release(session.client);
    }
}

async function listPoints(client: AttachedAgentClient): Promise<readonly RewindPoint[]> {
    const requestId = randomUUID();
    await client.send({ type: "list_timeline", requestId });
    const reply = await awaitTimelineReply(client, requestId, "timeline");
    if (reply.type !== "timeline") throw new Error("Host did not answer the timeline request");
    return reply.boundaries.map((boundary: TimelineBoundary, index: number) => ({
        number: index + 1,
        userMessageId: boundary.userMessageId,
        timestamp: boundary.timestamp,
        prompt: boundary.prompt,
    }));
}

function pickPoint(points: readonly RewindPoint[], target: number | "last"): RewindPoint {
    if (points.length === 0) throw new RewindRefusedError("nothing to rewind");
    if (target === "last") return points[points.length - 1]!;
    const point = points.find((candidate) => candidate.number === target);
    if (point === undefined) throw new RewindRefusedError(`no prompt ${target}; this session has ${points.length}`);
    return point;
}

function refusal(reason: TimelineActionRejectionReason): RewindRefusedError {
    return new RewindRefusedError(REJECTION_TEXT[reason]);
}

async function awaitTimelineReply(
    client: AttachedAgentClient,
    requestId: string,
    what: string,
): Promise<TimelineReplyUpdate> {
    const deadline = Date.now() + REPLY_WAIT_MS;
    for (;;) {
        const update: AgentUpdate | undefined = await receiveWithin(client, deadline - Date.now());
        if (update === undefined) throw new Error(`Host did not answer the ${what} request`);
        if (isTimelineReply(update) && update.requestId === requestId) return update;
    }
}

function isTimelineReply(update: AgentUpdate): update is TimelineReplyUpdate {
    return update.type === "timeline"
        || update.type === "timeline_action_preview"
        || update.type === "timeline_action_applied"
        || update.type === "timeline_action_rejected";
}
