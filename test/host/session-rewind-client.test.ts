import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import {
    listRewindPointsThroughHost,
    RewindRefusedError,
    rewindThroughHost,
} from "../../src/host/session-rewind-client.ts";
import type { TimelineBoundary } from "../../src/engine/protocol.ts";
import { socketTest } from "../support/socket-probe.ts";

async function withHost(agent: ResidentAgent, run: (socketPath: string) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-session-rewind-"));
    const socketPath = join(root, "host.sock");
    const server = await startHostServer({
        socketPath,
        lockPath: join(root, "host.json"),
        findAgent: (id) => (id === agent.id ? agent : undefined),
    });
    try {
        await run(socketPath);
    } finally {
        agent.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
}

function boundary(index: number, prompt: string): TimelineBoundary {
    return { userMessageId: `msg-${index}`, timestamp: `2026-12-0${index}T09:00:00Z`, prompt, position: index };
}

const BOUNDARIES = [boundary(1, "chart the tides"), boundary(2, "mend the sail"), boundary(3, "log the catch")];

/** Answers the next owned timeline command, then returns it. */
async function nextTimelineCommand(agent: ResidentAgent): Promise<{ ownerId: string; requestId: string; type: string; boundaryId?: string; planId?: string }> {
    const owned = await agent.engine.receive();
    if (owned.type !== "owned_timeline_command") throw new Error(`expected a timeline command, got ${owned.type}`);
    const command = owned.command as { type: string; requestId: string; boundaryId?: string; planId?: string };
    return { ownerId: owned.ownerId, ...command };
}

socketTest("@core rewind list numbers the boundaries oldest first from one", async () => {
    const agent = new ResidentAgent("lantern", "/work/lantern");
    await withHost(agent, async (socketPath) => {
        const points = listRewindPointsThroughHost(socketPath, agent.id);
        const command = await nextTimelineCommand(agent);
        expect(command).toMatchObject({ type: "list_timeline" });
        agent.sendTimelineReply(command.ownerId, { type: "timeline", requestId: command.requestId, boundaries: BOUNDARIES });
        const listed = await points;
        expect(listed.map((point) => [point.number, point.prompt])).toEqual([
            [1, "chart the tides"],
            [2, "mend the sail"],
            [3, "log the catch"],
        ]);
    });
});

socketTest("rewind last previews the newest boundary and applies the previewed plan", async () => {
    const agent = new ResidentAgent("gull", "/work/gull");
    await withHost(agent, async (socketPath) => {
        const rewind = rewindThroughHost(socketPath, agent.id, "last");
        const listing = await nextTimelineCommand(agent);
        agent.sendTimelineReply(listing.ownerId, { type: "timeline", requestId: listing.requestId, boundaries: BOUNDARIES });
        const preview = await nextTimelineCommand(agent);
        expect(preview).toMatchObject({ type: "preview_timeline_action", boundaryId: "msg-3", action: "rewind_conversation" });
        agent.sendTimelineReply(preview.ownerId, {
            type: "timeline_action_preview",
            requestId: preview.requestId,
            plan: {
                planId: "plan-gull",
                expectedHeadId: "head-1",
                boundary: BOUNDARIES[2]!,
                keptMessageCount: 4,
                setAsideMessageCount: 2,
            },
        });
        const apply = await nextTimelineCommand(agent);
        expect(apply).toMatchObject({ type: "apply_timeline_action", planId: "plan-gull" });
        agent.sendTimelineReply(apply.ownerId, { type: "timeline_action_applied", requestId: apply.requestId, planId: "plan-gull" });
        expect(await rewind).toEqual({ prompt: "log the catch", keptMessageCount: 4, setAsideMessageCount: 2 });
    });
});

socketTest("rewind refuses a number out of range before any preview is sent", async () => {
    const agent = new ResidentAgent("kelp", "/work/kelp");
    await withHost(agent, async (socketPath) => {
        const rewind = rewindThroughHost(socketPath, agent.id, 7);
        const listing = await nextTimelineCommand(agent);
        agent.sendTimelineReply(listing.ownerId, { type: "timeline", requestId: listing.requestId, boundaries: BOUNDARIES });
        await expect(rewind).rejects.toThrow(RewindRefusedError);
        await expect(rewind).rejects.toThrow("no prompt 7; this session has 3");
    });
});

socketTest("rewind surfaces a rejected preview as RewindRefusedError", async () => {
    const agent = new ResidentAgent("reef", "/work/reef");
    await withHost(agent, async (socketPath) => {
        const rewind = rewindThroughHost(socketPath, agent.id, 2);
        const listing = await nextTimelineCommand(agent);
        agent.sendTimelineReply(listing.ownerId, { type: "timeline", requestId: listing.requestId, boundaries: BOUNDARIES });
        const preview = await nextTimelineCommand(agent);
        agent.sendTimelineReply(preview.ownerId, {
            type: "timeline_action_rejected",
            requestId: preview.requestId,
            operation: "preview",
            reason: "busy",
        });
        const failure = rewind.catch((error: unknown) => error);
        const error = await failure;
        expect(error).toBeInstanceOf(RewindRefusedError);
        expect((error as Error).message).toBe("the session is working; interrupt it first");
    });
});

socketTest("rewind surfaces a rejected apply as RewindRefusedError", async () => {
    const agent = new ResidentAgent("shoal", "/work/shoal");
    await withHost(agent, async (socketPath) => {
        const rewind = rewindThroughHost(socketPath, agent.id, 1);
        const listing = await nextTimelineCommand(agent);
        agent.sendTimelineReply(listing.ownerId, { type: "timeline", requestId: listing.requestId, boundaries: BOUNDARIES });
        const preview = await nextTimelineCommand(agent);
        agent.sendTimelineReply(preview.ownerId, {
            type: "timeline_action_preview",
            requestId: preview.requestId,
            plan: { planId: "plan-shoal", expectedHeadId: "head-2", boundary: BOUNDARIES[0]!, keptMessageCount: 1, setAsideMessageCount: 0 },
        });
        const apply = await nextTimelineCommand(agent);
        agent.sendTimelineReply(apply.ownerId, {
            type: "timeline_action_rejected",
            requestId: apply.requestId,
            operation: "apply",
            reason: "session_changed",
        });
        const error = await rewind.catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(RewindRefusedError);
        expect((error as Error).message).toBe("the session changed; try again");
    });
});
