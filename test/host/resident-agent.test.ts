import { expect, test } from "bun:test";

import {
    AgentCommandQueueFullError,
    AgentDetachedError,
    ResidentAgent,
    ResidentAgentClosedError,
    ResidentAgentTurnsHeldError,
} from "../../src/host/resident-agent.ts";
import { EngineEventBus } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import type { HistoryUpdate } from "../../src/engine/protocol.ts";
import { historyPageFromEntries } from "../../src/host/history-page.ts";

test("@core opening interactively or starting a turn acknowledges a cut, passive reads do not", () => {
    let acknowledgments = 0;
    const agent = new ResidentAgent("crow", "/work", { onSessionUsed: () => { acknowledgments++; } });
    try {
        agent.attach().detach();
        expect(acknowledgments).toBe(0);
        agent.interactiveOpened();
        expect(acknowledgments).toBe(1);
        agent.engine.send({ type: "status", state: "working", seq: 1 });
        expect(acknowledgments).toBe(2);
        agent.engine.send({ type: "status", state: "working", seq: 2 });
        expect(acknowledgments).toBe(2);
    } finally {
        agent.close();
    }
});

test("@core a slow attachment skips superseded histories and keeps other updates", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const client = agent.attach();
    try {
        agent.engine.send({ type: "status", state: "working", seq: 1 });
        agent.engine.send({ type: "history", entries: [{ kind: "reasoning", text: "old" }], seq: 1 });
        agent.engine.send({ type: "assistant_delta", text: "live", seq: 2 });
        agent.engine.send({ type: "tool_started", tool: "read", args: {}, seq: 3 });
        agent.engine.send({ type: "tool_finished", tool: "read", output: "done", seq: 4 });
        agent.engine.send({ type: "ui_request", requestId: "q", request: { type: "user_question", question: "Continue?", choices: [] }, seq: 5 });
        agent.engine.send({ type: "ui_request_closed", requestId: "q", seq: 6 });
        agent.engine.send({ type: "history", entries: [{ kind: "assistant", text: "new" }], seq: 6 });
        agent.engine.send({ type: "turn_finished", seq: 7 });
        expect(await client.receive()).toMatchObject({ type: "history", entries: [], seq: 0 });
        expect(await client.receive()).toEqual({ type: "status", state: "working", seq: 1 });
        expect(await client.receive()).toEqual({ type: "assistant_delta", text: "live", seq: 2 });
        expect(await client.receive()).toEqual({ type: "tool_started", tool: "read", args: {}, seq: 3 });
        expect(await client.receive()).toEqual({ type: "tool_finished", tool: "read", output: "done", seq: 4 });
        expect(await client.receive()).toMatchObject({ type: "ui_request", requestId: "q", seq: 5 });
        expect(await client.receive()).toEqual({ type: "ui_request_closed", requestId: "q", seq: 6 });
        expect(await client.receive()).toMatchObject({ type: "history", entries: [{ kind: "assistant", text: "new" }], seq: 6 });
        expect(await client.receive()).toMatchObject({ type: "turn_finished", seq: 7 });
    } finally {
        client.detach();
        agent.close();
    }
});

test("@core a pending history can be cleared before serialization but recovered prompts cannot", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const client = agent.attach();
    try {
        expect((await client.receivePending()).take()).toMatchObject({ type: "history", seq: 0 });
        agent.engine.send({ type: "history", entries: [{ kind: "assistant", text: "old" }], seq: 0 });
        const pending = await client.receivePending();
        agent.engine.send({ type: "history", entries: [], unsentPrompts: [{ content: "recover" }], seq: 0 });
        expect(pending.take()).toBeUndefined();
        const recovered = await client.receivePending();
        agent.engine.send({ type: "history", entries: [{ kind: "assistant", text: "new" }], seq: 0 });
        expect(recovered.take()).toMatchObject({ unsentPrompts: [{ content: "recover" }] });
        expect((await client.receivePending()).take()).toMatchObject({ entries: [{ text: "new" }] });
    } finally {
        client.detach();
        agent.close();
    }
});

test("a slow attachment keeps its initial status before newer histories", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    agent.engine.send({ type: "status", state: "working", seq: 1 });
    const client = agent.attach();
    try {
        agent.engine.send({ type: "history", entries: [{ kind: "assistant", text: "old" }], seq: 1 });
        agent.engine.send({ type: "history", entries: [{ kind: "assistant", text: "new" }], seq: 1 });
        expect(await client.receive()).toMatchObject({ type: "history", status: "working", seq: 0 });
        expect(await client.receive()).toMatchObject({ type: "status", state: "working", seq: 1 });
        expect(await client.receive()).toMatchObject({ type: "history", entries: [{ text: "new" }], seq: 1 });
    } finally {
        client.detach();
        agent.close();
    }
});

test("the history checkpoint isolates mutable fields", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const entry = { kind: "tool_result" as const, tool: "read", output: "large output", isError: false };
    agent.engine.send({ type: "history", entries: [entry], seq: 0 });
    entry.output = "changed";
    const client = agent.attach();
    try {
        expect(await client.receive()).toMatchObject({ entries: [{ output: "large output" }] });
    } finally {
        client.detach();
        agent.close();
    }
});

test("@core history snapshots do not clone tool output strings", async () => {
    const originalClone = globalThis.structuredClone;
    const output = "crow output ".repeat(10_000);
    const clonedOutputs: unknown[] = [];
    globalThis.structuredClone = ((value: unknown, options?: Parameters<typeof structuredClone>[1]) => {
        if (value !== null && typeof value === "object" && "entries" in value) {
            const entries = (value as { entries?: unknown }).entries;
            if (Array.isArray(entries)) {
                for (const entry of entries) {
                    if (entry?.kind === "tool_result") clonedOutputs.push(entry.output);
                }
            }
        }
        return originalClone(value, options);
    }) as typeof structuredClone;
    const agent = new ResidentAgent("agent-1", "/work/one");
    try {
        agent.engine.send({ type: "history", entries: [{ kind: "tool_result", tool: "read", output, isError: false }], seq: 0 });
        const client = agent.attach();
        try {
            expect(await client.receive()).toMatchObject({ entries: [{ output }] });
            expect(clonedOutputs.length).toBeGreaterThan(0);
            expect(clonedOutputs.every((value) => value === "")).toBe(true);
        } finally {
            client.detach();
        }
    } finally {
        agent.close();
        globalThis.structuredClone = originalClone;
    }
});

test("an out-of-band admission question preserves idle resident state", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(agent.engine));
    const router = new InboundCommandRouter(agent.engine, events);
    const attachment = agent.attach();

    try {
        expect((await attachment.receive()).type).toBe("history");
        const result = router.requestUserQuestion({
            question: "Admit this source?",
            choices: [{ id: "once", label: "Once" }],
        }, { outOfBand: true });
        const request = await attachment.receive();
        expect(request).toMatchObject({
            type: "ui_request",
            request: { type: "user_question", outOfBand: true },
        });
        if (request.type !== "ui_request") throw new Error("missing question");
        attachment.send({
            type: "ui_response",
            requestId: request.requestId,
            response: { type: "user_question", outcome: "cancelled" },
        });
        await expect(result).resolves.toEqual({ outcome: "cancelled" });
        expect((await attachment.receive()).type).toBe("ui_request_closed");
        expect(agent.status).toBe("idle");
        expect(agent.idleForReplacement()).toBe(true);
    } finally {
        attachment.detach();
        agent.close();
    }
});

test("resident agent replays a checkpoint and every later update", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const first = agent.attach();

    expect(await first.receive()).toEqual({
        type: "history",
        entries: [],
        seq: 0,
        page: { pageVersion: 1, hasMore: false },
    });

    first.send({ type: "prompt", content: "hello" });
    expect(await agent.engine.receive()).toEqual({
        type: "prompt",
        content: "hello",
    });
    agent.engine.send({ type: "user_prompt", content: "hello", seq: 1 });
    agent.engine.send({ type: "assistant_delta", text: "hello", seq: 2 });

    expect(await first.receive()).toEqual({
        type: "user_prompt",
        content: "hello",
        seq: 1,
    });
    expect(await first.receive()).toEqual({
        type: "assistant_delta",
        text: "hello",
        seq: 2,
    });

    const second = agent.attach();
    // Every replayed checkpoint states the status it is joining, so a turn
    // already running is not left to be inferred from what follows.
    expect(await second.receive()).toEqual({
        type: "history",
        entries: [],
        seq: 0,
        status: "working",
        page: { pageVersion: 1, hasMore: false },
    });
    expect(await second.receive()).toEqual({
        type: "user_prompt",
        content: "hello",
        seq: 1,
    });
    expect(await second.receive()).toEqual({
        type: "assistant_delta",
        text: "hello",
        seq: 2,
    });
    const resumed = agent.attach(1);
    expect(await resumed.receive()).toEqual({
        type: "assistant_delta",
        text: "hello",
        seq: 2,
    });

    const checkpoint: HistoryUpdate = {
        type: "history",
        entries: [
            { kind: "user", text: "hello" },
            { kind: "assistant", text: "hello" },
        ],
        seq: 2,
    };
    agent.engine.send(checkpoint);
    expect(await first.receive()).toEqual({ ...checkpoint, page: { pageVersion: 1, hasMore: false } });
    expect(await second.receive()).toEqual({ ...checkpoint, page: { pageVersion: 1, hasMore: false } });

    const third = agent.attach();
    // The live copies above carry no status: the updates that said the turn
    // started are still ahead of them. This one replaces those updates, so it
    // carries the status instead of losing it with them.
    expect(await third.receive()).toEqual({ ...checkpoint, status: "working", page: { pageVersion: 1, hasMore: false } });
    const notification = {
        type: "task_notification" as const,
        deliveryId: "completion:child-1",
        sourceAgentId: "child-1",
        content: "The tests pass.",
        seq: 3,
    };
    agent.engine.send(notification);
    expect(await first.receive()).toEqual(notification);
    expect(await second.receive()).toEqual(notification);
    expect(await third.receive()).toEqual(notification);

    const fourth = agent.attach();
    expect(await fourth.receive()).toEqual({ ...checkpoint, status: "working", page: { pageVersion: 1, hasMore: false } });
    expect(await fourth.receive()).toEqual(notification);

    const resumedFromCheckpoint = agent.attach(2);
    expect(await resumedFromCheckpoint.receive()).toMatchObject({ type: "history", seq: 2 });
    expect(await resumedFromCheckpoint.receive()).toEqual(notification);
    const resumedBeforeCheckpoint = agent.attach(1);
    expect(await resumedBeforeCheckpoint.receive()).toEqual({
        ...checkpoint,
        status: "working",
        page: { pageVersion: 1, hasMore: false },
    });
    expect(await resumedBeforeCheckpoint.receive()).toEqual(notification);
    expect(() => agent.attach(4)).toThrow("replay cursor is unavailable");
});

test("a reconnect history keeps the last request recipe", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const first = agent.attach();
    await first.receive();
    const projection = {
        estimatedTokens: 100,
        components: [{
            kind: "prompt_contribution" as const,
            id: "core.project-instructions",
            owner: "core",
            source: "contextual",
            displayName: "Project instructions",
            count: 1,
            estimatedTokens: 100,
        }],
    };
    agent.engine.send({
        type: "context",
        measurement: {
            tokens: 100,
            estimated: true,
            projection,
        },
        seq: 1,
    });
    expect((await first.receive()).type).toBe("context");
    agent.engine.send({
        type: "history",
        entries: [],
        context: { tokens: 120, estimated: true },
        seq: 1,
    });
    const liveHistory = await first.receive();
    expect(liveHistory).toMatchObject({
        type: "history",
        context: {
            tokens: 120,
            estimated: true,
            projection: { estimatedTokens: 120 },
        },
    });

    const second = agent.attach();
    expect(await second.receive()).toMatchObject({
        type: "history",
        context: {
            tokens: 120,
            projection: {
                components: [{ id: "core.project-instructions" }],
            },
        },
    });
    first.detach();
    second.detach();
    agent.close();
});

test("resident agent bounds commands waiting for the engine", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one", {
        maxPendingCommands: 1,
    });
    const client = agent.attach();
    await client.receive();

    client.send({ type: "prompt", content: "first" });
    expect(() => client.send({ type: "prompt", content: "second" }))
        .toThrow(AgentCommandQueueFullError);
    expect(await agent.engine.receive()).toEqual({
        type: "prompt",
        content: "first",
    });
    client.send({ type: "prompt", content: "after drain" });
    expect(await agent.engine.receive()).toEqual({
        type: "prompt",
        content: "after drain",
    });
});

test("image attachment results return only to the requesting client", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one", {
        attachImage: async (path) => ({
            id: "hash.png",
            name: path.split("/").at(-1)!,
            mediaType: "image/png",
            bytes: 3,
            width: 2,
            height: 1,
        }),
    });
    const first = agent.attach();
    const second = agent.attach();
    await first.receive();
    await second.receive();

    first.send({
        type: "attach_image",
        requestId: "request-1",
        path: "/tmp/screen.png",
    });

    expect(await first.receive()).toEqual({
        type: "image_attached",
        requestId: "request-1",
        attachment: {
            id: "hash.png",
            name: "screen.png",
            mediaType: "image/png",
            bytes: 3,
            width: 2,
            height: 1,
        },
    });
    second.send({ type: "prompt", content: "still ordered" });
    expect(await agent.engine.receive()).toEqual({
        type: "prompt",
        content: "still ordered",
    });
});

test("an image attachment passes the user's source path to the host", async () => {
    const seen: (string | undefined)[] = [];
    const agent = new ResidentAgent("agent-1", "/work/one", {
        attachImage: async (_path, _signal, sourcePath) => {
            seen.push(sourcePath);
            return { id: "hash.png", name: "map.png", mediaType: "image/png", bytes: 3, width: 2, height: 1 };
        },
    });
    const client = agent.attach();
    await client.receive();

    client.send({
        type: "attach_image",
        requestId: "request-1",
        path: "/tmp/drop/map.png",
        sourcePath: "/Users/crow/Desktop/map.png",
    });
    await client.receive();
    client.send({ type: "attach_image", requestId: "request-2", path: "/tmp/map.png" });
    await client.receive();

    expect(seen).toEqual(["/Users/crow/Desktop/map.png", undefined]);
});

test("detaching cancels that client's in-flight image attachments", async () => {
    let observedSignal: AbortSignal | undefined;
    const cancelled = Promise.withResolvers<void>();
    const agent = new ResidentAgent("agent-1", "/work/one", {
        attachImage: async (_path, signal) => {
            observedSignal = signal;
            await new Promise<void>((_resolve, reject) => {
                signal.addEventListener("abort", () => {
                    cancelled.resolve();
                    reject(signal.reason);
                }, { once: true });
            });
            throw new Error("unreachable");
        },
    });
    const client = agent.attach();
    await client.receive();
    client.send({
        type: "attach_image",
        requestId: "request-1",
        path: "/tmp/screen.png",
    });

    client.detach();
    await cancelled.promise;

    expect(observedSignal?.aborted).toBe(true);
});

test("detaching one client leaves the resident agent and peers alive", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const first = agent.attach();
    const second = agent.attach();
    await first.receive();
    await second.receive();

    first.detach();
    first.detach();
    expect(() => first.send({ type: "abort" })).toThrow(AgentDetachedError);
    await expect(first.receive()).rejects.toBeInstanceOf(AgentDetachedError);
    expect(await agent.engine.receive()).toMatchObject({
        type: "timeline_owner_detached",
    });

    second.send({ type: "prompt", content: "still here" });
    expect(await agent.engine.receive()).toEqual({
        type: "prompt",
        content: "still here",
    });
    agent.engine.send({ type: "turn_finished", seq: 1 });
    expect(await second.receive()).toEqual({ type: "turn_finished", seq: 1 });
});

test("close after the last detach still delivers the abort to the running turn", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const client = agent.attach();
    await client.receive();
    // The engine takes the detach and has not asked again when close runs.
    const detachReceived = agent.engine.receive();
    client.detach();
    agent.close();

    expect(await detachReceived).toMatchObject({
        type: "timeline_owner_detached",
    });
    expect(await agent.engine.receive()).toEqual({ type: "abort" });
    await expect(agent.engine.receive()).rejects.toBeInstanceOf(
        ResidentAgentClosedError,
    );
});

test("closing a resident agent discards buffered commands and updates", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const client = agent.attach();
    await client.receive();
    client.send({ type: "prompt", content: "do not run" });
    agent.engine.send({ type: "assistant_delta", text: "stale", seq: 1 });

    agent.close();
    agent.close();

    expect(await agent.engine.receive()).toEqual({ type: "abort" });
    await expect(agent.engine.receive()).rejects.toBeInstanceOf(
        ResidentAgentClosedError,
    );
    await expect(client.receive()).rejects.toBeInstanceOf(
        ResidentAgentClosedError,
    );
    expect(() => agent.attach()).toThrow(ResidentAgentClosedError);
});

test("failing a resident agent drains one typed terminal update", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const first = agent.attach();
    const second = agent.attach();
    await first.receive();
    await second.receive();
    agent.engine.send({ type: "assistant_delta", text: "partial", seq: 1 });

    agent.fail("failure-1", "Resident agent stopped unexpectedly");
    agent.fail("failure-2", "duplicate");

    for (const attachment of [first, second]) {
        expect(await attachment.receive()).toEqual({
            type: "assistant_delta",
            text: "partial",
            seq: 1,
        });
        expect(await attachment.receive()).toEqual({
            type: "agent_failed",
            failureId: "failure-1",
            detail: "Resident agent stopped unexpectedly",
            seq: 2,
        });
        await expect(attachment.receive()).rejects.toBeInstanceOf(
            ResidentAgentClosedError,
        );
    }
    expect(agent.status).toBe("idle");
    expect(agent.failed).toBeTrue();
    expect(agent.closed).toBeFalse();

    const replay = agent.attach();
    expect((await replay.receive()).type).toBe("history");
    expect((await replay.receive()).type).toBe("assistant_delta");
    expect(await replay.receive()).toMatchObject({
        type: "agent_failed",
        failureId: "failure-1",
    });
    expect(() => replay.send({ type: "prompt", content: "too late" }))
        .toThrow(ResidentAgentClosedError);
    agent.close();
    expect(agent.closed).toBeTrue();
});

test("failing an idle resident agent reports its terminal state", () => {
    const changes: string[] = [];
    const agent = new ResidentAgent("agent-1", "/work/one", {
        onRunStateChanged: () => changes.push(
            agent.failed ? "failed" : agent.status,
        ),
    });

    agent.fail("failure-1", "Resident agent stopped unexpectedly");

    expect(changes).toEqual(["failed"]);
});

test("resident agent snapshots commands and isolates attached clients", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const first = agent.attach();
    const second = agent.attach();
    await first.receive();
    await second.receive();

    const command = { type: "prompt" as const, content: "original" };
    first.send(command);
    command.content = "changed";
    expect(await agent.engine.receive()).toEqual({
        type: "prompt",
        content: "original",
    });

    const update = {
        type: "tool_started" as const,
        tool: "write",
        args: { nested: { value: "original" } },
        seq: 1,
    };
    agent.engine.send(update);
    update.args.nested.value = "changed outside";
    const firstUpdate = await first.receive();
    if (firstUpdate.type !== "tool_started") {
        throw new Error("Expected tool update");
    }
    (firstUpdate.args.nested as { value: string }).value = "changed by client";
    expect(await second.receive()).toEqual({
        type: "tool_started",
        tool: "write",
        args: { nested: { value: "original" } },
        seq: 1,
    });

    const later = agent.attach();
    await later.receive();
    expect(await later.receive()).toEqual({
        type: "tool_started",
        tool: "write",
        args: { nested: { value: "original" } },
        seq: 1,
    });
});

test("resident agent rejects malformed producer sequences before broadcast", async () => {
    for (const invalidSequence of [0, 2]) {
        const agent = new ResidentAgent("agent-1", "/work/one");
        const client = agent.attach();
        await client.receive();

        expect(() => agent.engine.send({
            type: "assistant_delta",
            text: "invalid",
            seq: invalidSequence,
        })).toThrow(
            `Invalid resident update sequence: expected 1, received ${invalidSequence}`,
        );

        const valid = {
            type: "assistant_delta" as const,
            text: "valid",
            seq: 1,
        };
        agent.engine.send(valid);
        expect(await client.receive()).toEqual(valid);
        agent.close();
    }

    for (const invalidSequence of [
        -1,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.MAX_SAFE_INTEGER + 1,
    ]) {
        const agent = new ResidentAgent("agent-1", "/work/one");
        expect(() => agent.engine.send({
            type: "status",
            state: "working",
            seq: invalidSequence,
        })).toThrow(
            "Invalid resident update sequence: expected a non-negative safe integer",
        );
        agent.close();
    }

    const agent = new ResidentAgent("agent-1", "/work/one");
    const client = agent.attach();
    await client.receive();
    agent.engine.send({ type: "status", state: "working", seq: 1 });
    expect(await client.receive()).toMatchObject({ seq: 1 });
    for (const invalidSequence of [1, 3, 0]) {
        expect(() => agent.engine.send({
            type: "status",
            state: "idle",
            seq: invalidSequence,
        })).toThrow(
            `Invalid resident update sequence: expected 2, received ${invalidSequence}`,
        );
    }
    agent.fail("failure-1", "Resident agent stopped unexpectedly");
    expect(await client.receive()).toMatchObject({
        type: "agent_failed",
        failureId: "failure-1",
        seq: 2,
    });
    agent.close();
});

test("resident agent checkpoints cannot jump away from current sequence", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const client = agent.attach();
    await client.receive();
    agent.engine.send({ type: "status", state: "working", seq: 1 });
    expect(await client.receive()).toMatchObject({ seq: 1 });

    expect(() => agent.engine.send({
        type: "history",
        entries: [],
        seq: 2,
    })).toThrow(
        "Invalid resident update sequence: expected 1, received 2",
    );

    const checkpoint = { type: "history" as const, entries: [], seq: 1 };
    agent.engine.send(checkpoint);
    expect(await client.receive()).toEqual({ ...checkpoint, page: { pageVersion: 1, hasMore: false } });
    agent.close();
});

test("timeline replies stay private without creating shared sequence gaps", async () => {
    const attachmentIds = values("owner-a", "owner-b", "owner-c");
    const agent = new ResidentAgent("agent-1", "/work/one", {
        createAttachmentId: attachmentIds,
    });
    const first = agent.attach();
    const second = agent.attach();
    await first.receive();
    await second.receive();

    first.send({ type: "list_timeline", requestId: "list-1" });
    expect(await agent.engine.receive()).toEqual({
        type: "owned_timeline_command",
        ownerId: "owner-a",
        command: { type: "list_timeline", requestId: "list-1" },
    });
    const reply = {
        type: "timeline" as const,
        requestId: "list-1",
        boundaries: [],
    };
    agent.sendTimelineReply("owner-a", reply);
    agent.engine.send({ type: "status", state: "idle", seq: 1 });

    expect(await first.receive()).toEqual(reply);
    expect(await first.receive()).toEqual({
        type: "status",
        state: "idle",
        seq: 1,
    });
    expect(await second.receive()).toEqual({
        type: "status",
        state: "idle",
        seq: 1,
    });

    const later = agent.attach();
    expect(await later.receive()).toMatchObject({
        type: "history",
        entries: [],
        seq: 0,
    });
    expect(await later.receive()).toEqual({
        type: "status",
        state: "idle",
        seq: 1,
    });
    expect(() => agent.engine.send(reply)).toThrow(
        "Timeline replies must target one attachment",
    );

    later.detach();
    expect(await agent.engine.receive()).toEqual({
        type: "timeline_owner_detached",
        ownerId: "owner-c",
    });
});

test("session name replies stay private to their requesting attachment", async () => {
    const attachmentIds = values("owner-a", "owner-b");
    const agent = new ResidentAgent("agent-1", "/work/one", {
        createAttachmentId: attachmentIds,
    });
    const first = agent.attach();
    const second = agent.attach();
    await first.receive();
    await second.receive();

    first.send({
        type: "update_session_name",
        requestId: "same-id",
        name: "First",
    });
    expect(await agent.engine.receive()).toEqual({
        type: "owned_session_name_command",
        ownerId: "owner-a",
        command: {
            type: "update_session_name",
            requestId: "same-id",
            name: "First",
        },
    });
    const reply = {
        type: "session_name" as const,
        requestId: "same-id",
        name: "First",
    };
    agent.sendSessionNameReply("owner-a", reply);
    agent.engine.send({ type: "status", state: "idle", seq: 1 });

    expect(await first.receive()).toEqual(reply);
    expect(await first.receive()).toMatchObject({ type: "status", seq: 1 });
    expect(await second.receive()).toMatchObject({ type: "status", seq: 1 });
    agent.close();
});

test("shutdown idleness includes attachments, queued prompts, and starting turns", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    expect(agent.idleForShutdown()).toBeTrue();
    expect(agent.idleForReplacement()).toBeTrue();

    const attachment = agent.attach();
    await attachment.receive();
    expect(agent.idleForShutdown()).toBeFalse();
    expect(agent.idleForReplacement()).toBeTrue();

    attachment.send({ type: "prompt", content: "hello" });
    attachment.detach();
    expect(agent.idleForShutdown()).toBeFalse();
    expect(agent.idleForReplacement()).toBeFalse();
    expect(await agent.engine.receive()).toEqual({
        type: "prompt",
        content: "hello",
    });
    expect(agent.idleForShutdown()).toBeFalse();

    agent.engine.send({
        type: "user_prompt",
        content: "hello",
        seq: 1,
    });
    expect(agent.idleForShutdown()).toBeFalse();
    agent.engine.send({ type: "turn_finished", seq: 2 });
    expect(agent.idleForShutdown()).toBeTrue();
    agent.close();
});

test("one reserved delivery wake survives a full user command queue", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one", {
        maxPendingCommands: 1,
    });
    const attachment = agent.attach();
    await attachment.receive();
    attachment.send({ type: "prompt", content: "queued user work" });

    agent.triggerDeliveryTurn();
    agent.triggerDeliveryTurn();
    expect(agent.idleForShutdown()).toBeFalse();
    expect(await agent.engine.receive()).toEqual({
        type: "prompt",
        content: "queued user work",
    });
    expect(await agent.engine.receive()).toEqual({
        type: "trigger_delivery_turn",
    });
    agent.engine.send({ type: "user_prompt", content: "queued user work", seq: 1 });
    agent.engine.send({ type: "turn_finished", seq: 2 });
    agent.engine.send({ type: "status", state: "working", seq: 3 });
    agent.engine.send({ type: "turn_finished", seq: 4 });
    attachment.detach();
    expect(await agent.engine.receive()).toMatchObject({
        type: "timeline_owner_detached",
    });
    expect(agent.idleForShutdown()).toBeTrue();
    agent.close();
});

test("detached attachment IDs cannot be reused", async () => {
    const attachmentIds = values("owner-a", "owner-a", "owner-b");
    const agent = new ResidentAgent("agent-1", "/work/one", {
        createAttachmentId: attachmentIds,
    });
    const first = agent.attach();
    await first.receive();

    first.detach();
    expect(await agent.engine.receive()).toEqual({
        type: "timeline_owner_detached",
        ownerId: "owner-a",
    });
    expect(() => agent.attach()).toThrow(
        "Attachment ID owner-a was already issued",
    );

    const second = agent.attach();
    await second.receive();
    agent.sendTimelineReply("owner-a", {
        type: "timeline",
        requestId: "stale-reply",
        boundaries: [],
    });
    agent.engine.send({ type: "status", state: "idle", seq: 1 });
    expect(await second.receive()).toEqual({
        type: "status",
        state: "idle",
        seq: 1,
    });

    second.send({ type: "list_timeline", requestId: "list-2" });
    expect(await agent.engine.receive()).toEqual({
        type: "owned_timeline_command",
        ownerId: "owner-b",
        command: { type: "list_timeline", requestId: "list-2" },
    });
});

test("a turn that finishes without starting stops blocking shutdown", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const attachment = agent.attach();
    await attachment.receive();

    attachment.send({ type: "prompt", content: "look at this image" });
    attachment.detach();
    expect(await agent.engine.receive()).toEqual({
        type: "prompt",
        content: "look at this image",
    });
    expect(await agent.engine.receive()).toMatchObject({
        type: "timeline_owner_detached",
    });
    expect(agent.idleForShutdown()).toBeFalse();

    // Attachment hydration failed, so the turn ends without ever sending a
    // user_prompt or a working status.
    agent.engine.send({ type: "turn_finished", seq: 1 });
    expect(agent.idleForShutdown()).toBeTrue();
    agent.close();
});

test("a delivery wake the engine discards stops blocking shutdown", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const attachment = agent.attach();
    await attachment.receive();

    attachment.send({ type: "prompt", content: "hello" });
    attachment.detach();
    expect(await agent.engine.receive()).toMatchObject({ type: "prompt" });
    expect(await agent.engine.receive()).toMatchObject({
        type: "timeline_owner_detached",
    });
    agent.engine.send({ type: "user_prompt", content: "hello", seq: 1 });

    // The wake lands mid-turn, and that turn drains the delivery, so the
    // router discards the wake when it reaches it after the turn.
    agent.triggerDeliveryTurn();
    expect(await agent.engine.receive()).toEqual({
        type: "trigger_delivery_turn",
    });
    agent.engine.send({ type: "turn_finished", seq: 2 });
    expect(agent.idleForShutdown()).toBeFalse();
    agent.deliveryTurnDiscarded();
    expect(agent.idleForShutdown()).toBeTrue();
    agent.close();
});

test("a discarded wake leaves the conversation busy while a later wake is still outstanding", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    agent.attach().detach();
    await agent.engine.receive();

    agent.triggerDeliveryTurn();
    expect(await agent.engine.receive()).toEqual({ type: "trigger_delivery_turn" });
    agent.triggerDeliveryTurn();
    expect(await agent.engine.receive()).toEqual({ type: "trigger_delivery_turn" });

    agent.deliveryTurnDiscarded();
    expect(agent.idleForReplacement()).toBeFalse();
    agent.deliveryTurnDiscarded();
    expect(agent.idleForReplacement()).toBeTrue();

    // A report with nothing outstanding does not owe the next wake a credit.
    agent.deliveryTurnDiscarded();
    agent.triggerDeliveryTurn();
    await agent.engine.receive();
    expect(agent.idleForReplacement()).toBeFalse();
    agent.deliveryTurnDiscarded();
    expect(agent.idleForReplacement()).toBeTrue();
    agent.close();
});

test("a turn that starts settles one wake and leaves the others outstanding", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    agent.attach().detach();
    await agent.engine.receive();

    agent.triggerDeliveryTurn();
    await agent.engine.receive();
    agent.triggerDeliveryTurn();
    await agent.engine.receive();
    expect(agent.idleForReplacement()).toBeFalse();

    agent.engine.send({ type: "status", state: "working", seq: 1 });
    agent.engine.send({ type: "turn_finished", seq: 2 });
    expect(agent.idleForReplacement()).toBeFalse();

    agent.deliveryTurnDiscarded();
    expect(agent.idleForReplacement()).toBeTrue();
    agent.close();
});

test("a wake queued behind a delivery turn that is starting is not lost to that turn's start", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    agent.attach().detach();
    await agent.engine.receive();

    agent.triggerDeliveryTurn();
    await agent.engine.receive();
    // Claimed by the router, not yet started: the next wake arrives in that gap.
    agent.triggerDeliveryTurn();
    await agent.engine.receive();
    agent.engine.send({ type: "status", state: "working", seq: 1 });
    agent.engine.send({ type: "turn_finished", seq: 2 });
    expect(agent.idleForReplacement()).toBeFalse();

    agent.engine.send({ type: "status", state: "working", seq: 3 });
    expect(agent.idleForReplacement()).toBeFalse();
    agent.engine.send({ type: "turn_finished", seq: 4 });
    expect(agent.idleForReplacement()).toBeTrue();
    agent.close();
});

test("a delivery turn that finishes without starting stops counting its wake", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    agent.attach().detach();
    await agent.engine.receive();

    agent.triggerDeliveryTurn();
    await agent.engine.receive();
    expect(agent.idleForReplacement()).toBeFalse();

    // Image hydration failed, so the turn ends without a working status.
    agent.engine.send({ type: "turn_finished", seq: 1 });
    expect(agent.idleForReplacement()).toBeTrue();
    agent.close();
});

test("a wake the router holds behind a running turn keeps the conversation busy until it is settled", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    let pending = true;
    const router = new InboundCommandRouter(agent.engine, new EngineEventBus(), {
        hasPendingDeliveryTurn: () => pending,
        onDeliveryTurnDiscarded: () => agent.deliveryTurnDiscarded(),
    });
    const attachment = agent.attach();
    await attachment.receive();

    const first = router.startTurn();
    attachment.send({ type: "prompt", content: "work" });
    await first;
    agent.engine.send({ type: "user_prompt", content: "work", seq: 1 });
    agent.triggerDeliveryTurn();
    await settle();

    agent.engine.send({ type: "turn_finished", seq: 2 });
    router.finishTurn();
    expect(agent.idleForReplacement()).toBeFalse();

    // The turn that just ended drained the delivery, so the router drops the wake it held.
    pending = false;
    const next = router.startTurn();
    attachment.send({ type: "prompt", content: "after" });
    expect((await next).prompt.content).toBe("after");
    expect(agent.idleForReplacement()).toBeFalse();
    agent.engine.send({ type: "user_prompt", content: "after", seq: 3 });
    agent.engine.send({ type: "turn_finished", seq: 4 });
    router.finishTurn();
    expect(agent.idleForReplacement()).toBeTrue();
    attachment.detach();
    agent.close();
});

test("an abort drops a wake held behind the turn, so the conversation goes idle and the next prompt starts at once", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const router = new InboundCommandRouter(agent.engine, new EngineEventBus(), {
        hasPendingDeliveryTurn: () => true,
        onDeliveryTurnDiscarded: () => agent.deliveryTurnDiscarded(),
    });
    const attachment = agent.attach();
    await attachment.receive();

    const first = router.startTurn();
    attachment.send({ type: "prompt", content: "work" });
    const active = await first;
    agent.engine.send({ type: "user_prompt", content: "work", seq: 1 });
    agent.triggerDeliveryTurn();
    await settle();
    expect(agent.idleForReplacement()).toBeFalse();

    attachment.send({ type: "abort" });
    await settle();
    expect(active.signal.aborted).toBeTrue();
    agent.engine.send({ type: "turn_finished", seq: 2 });
    router.finishTurn("aborted");
    await settle();
    expect(agent.idleForReplacement()).toBeTrue();

    // Nothing runs on its own, and a prompt typed now is not held behind the dropped wake.
    const next = router.startTurn();
    expect(await Promise.race([next, Bun.sleep(100).then(() => "held")])).toBe("held");
    attachment.send({ type: "prompt", content: "after" });
    expect((await next).prompt.content).toBe("after");
    agent.engine.send({ type: "user_prompt", content: "after", seq: 3 });
    agent.engine.send({ type: "turn_finished", seq: 4 });
    router.finishTurn();
    attachment.detach();
    await settle();
    expect(agent.idleForShutdown()).toBeTrue();
    agent.close();
});

test("an abort with the wake as the only queued item leaves nothing to release", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const router = new InboundCommandRouter(agent.engine, new EngineEventBus(), {
        hasPendingDeliveryTurn: () => true,
        onDeliveryTurnDiscarded: () => agent.deliveryTurnDiscarded(),
    });
    const attachment = agent.attach();
    await attachment.receive();

    const first = router.startTurn();
    attachment.send({ type: "prompt", content: "work" });
    await first;
    agent.engine.send({ type: "user_prompt", content: "work", seq: 1 });
    agent.triggerDeliveryTurn();
    await settle();
    attachment.send({ type: "abort" });
    await settle();
    agent.engine.send({ type: "turn_finished", seq: 2 });
    router.finishTurn("aborted");
    await settle();

    attachment.send({ type: "release_queued_prompts", mode: "all" });
    await settle();
    expect(agent.idleForReplacement()).toBeTrue();
    attachment.detach();
    agent.close();
});

async function settle(): Promise<void> {
    for (let turn = 0; turn < 20; turn += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
}

test("two prompts accepted before either starts keep their own pending state", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const attachment = agent.attach();
    await attachment.receive();

    attachment.send({ type: "prompt", content: "first" });
    attachment.send({ type: "prompt", content: "second" });
    attachment.detach();
    expect(await agent.engine.receive()).toMatchObject({ content: "first" });
    expect(await agent.engine.receive()).toMatchObject({ content: "second" });
    expect(await agent.engine.receive()).toMatchObject({
        type: "timeline_owner_detached",
    });

    agent.engine.send({ type: "user_prompt", content: "first", seq: 1 });
    agent.engine.send({ type: "turn_finished", seq: 2 });
    expect(agent.idleForShutdown()).toBeFalse();

    agent.engine.send({ type: "user_prompt", content: "second", seq: 3 });
    expect(agent.idleForShutdown()).toBeFalse();
    agent.engine.send({ type: "turn_finished", seq: 4 });
    expect(agent.idleForShutdown()).toBeTrue();
    agent.close();
});

test("a withdraw command reaches the engine and its answer reaches every attachment", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const asking = agent.attach();
    const watching = agent.attach();
    await asking.receive();
    await watching.receive();

    asking.send({ type: "withdraw_queued_prompt", requestId: "r1" });
    expect(await agent.engine.receive()).toEqual({
        type: "withdraw_queued_prompt",
        requestId: "r1",
    });

    const answer = {
        type: "prompt_withdrawn" as const,
        requestId: "r1",
        content: "queued text",
        seq: 1,
    };
    agent.engine.send(answer);
    expect(await asking.receive()).toEqual(answer);
    expect(await watching.receive()).toEqual(answer);
    asking.detach();
    watching.detach();
    agent.close();
});

function values<T>(...items: T[]): () => T {
    return () => {
        const item = items.shift();
        if (item === undefined) {
            throw new Error("No scripted value remains");
        }
        return item;
    };
}

test("resident agent reports every start and stop of its turn, once each", () => {
    const changes: string[] = [];
    const agent = new ResidentAgent("agent-1", "/work/one", {
        onRunStateChanged: () => changes.push(agent.status),
    });

    agent.engine.send({ type: "user_prompt", content: "hello", seq: 1 });
    // Already working: the same state twice is not a change.
    agent.engine.send({ type: "status", state: "working", seq: 2 });
    agent.engine.send({ type: "assistant_delta", text: "hi", seq: 3 });
    agent.engine.send({
        type: "ui_request",
        request: { type: "user_question", question: "which?", choices: [] },
        requestId: "q-1",
        seq: 4,
    });
    agent.engine.send({ type: "ui_request_closed", requestId: "q-1", seq: 5 });
    agent.engine.send({ type: "turn_finished", seq: 6 });
    agent.close();

    expect(changes).toEqual([
        "working",
        "waiting",
        "working",
        "idle",
        "idle",
    ]);
});

test("a cleared selection refuses a prompt and selecting again recovers", async () => {
    let cleared = true;
    const agent = new ResidentAgent("model-clear", "/tmp", { clientPromptRefusal: () => cleared ? "No model selected" : undefined });
    const attachment = agent.attach();
    try {
        await attachment.receive();
        attachment.send({ type: "prompt", content: "first" });
        expect(await attachment.receive()).toEqual({ type: "prompt_rejected", reason: "No model selected" });
        cleared = false;
        attachment.send({ type: "prompt", content: "second" });
        expect(await agent.engine.receive()).toMatchObject({ type: "prompt", content: "second" });
    } finally { attachment.detach(); agent.close(); }
});

test("model settings replies restore live host facts omitted by the engine projection", async () => {
    let cleared = true;
    const catalogs = [{ id: "remaining", label: "Remaining" }];
    const agent = new ResidentAgent("catalog-agent", "/work/one", {
        modelCatalogFacts: () => ({ providerCatalogs: catalogs, selectionCleared: cleared }),
    });
    const attachment = agent.attach();
    try {
        await attachment.receive();
        agent.engine.send({ type: "model_settings", requestId: "first", pending: false,
            settings: { provider: "removed", model: "previous" }, seq: 1 });
        expect(await attachment.receive()).toMatchObject({ type: "model_settings",
            settings: { selectionCleared: true, providerCatalogs: catalogs } });
        cleared = false;
        agent.engine.send({ type: "model_settings", requestId: "next", pending: false,
            settings: { provider: "remaining", model: "next" }, seq: 2 });
        expect(await attachment.receive()).toMatchObject({ type: "model_settings",
            settings: { model: "next", selectionCleared: false } });
    } finally { attachment.detach(); agent.close(); }
});

test("a started compaction is reported once, after clients have it", async () => {
    const seen: string[] = [];
    const agent = new ResidentAgent("agent-1", "/work/one", {
        onCompactionStarted: (update) => {
            seen.push(`${update.trigger} ${update.tokens}/${update.capacity}`);
        },
    });
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(agent.engine));
    const first = agent.attach();
    await first.receive();

    events.emit({
        type: "compaction_started",
        strategy: "full-summary",
        trigger: "automatic",
        tokens: 182_000,
        capacity: 200_000,
    });
    events.emit({
        type: "compaction_finished",
        strategy: "full-summary",
        outcome: "compacted",
        before: 182_000,
        after: 20_000,
    });

    expect(await first.receive()).toMatchObject({
        type: "compaction",
        phase: "started",
        trigger: "automatic",
        tokens: 182_000,
        capacity: 200_000,
    });
    expect(await first.receive()).toMatchObject({ phase: "finished" });
    expect(seen).toEqual(["automatic 182000/200000"]);
    first.detach();
    agent.close();
});

test("the turn-holding request and latest context are readable, and fact changes are reported", async () => {
    let factChanges = 0;
    const agent = new ResidentAgent("agent-1", "/work/one", {
        onSessionFactsChanged: () => {
            factChanges += 1;
        },
    });
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(agent.engine));
    const router = new InboundCommandRouter(agent.engine, events);
    const attachment = agent.attach();

    try {
        expect((await attachment.receive()).type).toBe("history");
        expect(agent.waitingRequest).toBeUndefined();
        expect(agent.context).toBeUndefined();

        void router.requestUserQuestion({
            question: "Admit the gull?",
            choices: [{ id: "once", label: "Once" }],
        }, { outOfBand: true });
        expect((await attachment.receive()).type).toBe("ui_request");
        expect(agent.status).toBe("idle");
        expect(agent.waitingRequest).toBeUndefined();

        void router.requestToolApproval(
            { id: "call-1", name: "bash", input: { command: "ls ~/treasure" } },
            "Reads outside the workspace",
            { timeoutMs: 60_000 },
        );
        expect((await attachment.receive()).type).toBe("ui_request");
        expect(agent.status).toBe("waiting");
        expect(agent.waitingRequest).toMatchObject({
            type: "tool_approval",
            toolCall: { name: "bash" },
        });

        events.emit({
            type: "context_measured",
            model: "faux/test",
            measurement: { tokens: 42_000, capacity: 200_000, estimated: false },
        });
        expect((await attachment.receive()).type).toBe("context");
        expect(agent.context).toEqual({
            tokens: 42_000,
            capacity: 200_000,
            estimated: false,
        });

        const before = factChanges;
        events.emit({
            type: "tool_execution_started",
            toolCall: { type: "tool_call", id: "call-2", name: "read", input: {} },
        });
        expect((await attachment.receive()).type).toBe("tool_started");
        expect(factChanges).toBe(before);
        expect(before).toBe(3);
    } finally {
        attachment.detach();
        agent.close();
    }
});

test("a paging attach gets a page marker even on an empty session", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const attachment = agent.attach();
    try {
        expect(await attachment.receive()).toEqual({
            type: "history",
            entries: [],
            seq: 0,
            page: { pageVersion: 1, hasMore: false },
        });
    } finally {
        attachment.detach();
        agent.close();
    }
});

test("@core an attach gets the tail and older pages follow the cursor", async () => {
    const entries = Array.from({ length: 500 }, (_, index) => ({
        kind: "assistant" as const,
        id: `message-${index}#0`,
        text: `message ${index}`,
    }));
    const agent = new ResidentAgent("agent-1", "/work/one", {
        historyPageSource: (before) => historyPageFromEntries(entries, before),
    });
    agent.engine.send({ type: "history", entries, seq: 0 });
    const paging = agent.attach();
    try {
        const tail = await paging.receive();
        if (tail.type !== "history") throw new Error("expected history");
        expect(tail.entries).toHaveLength(240);
        expect(tail.entries[0]!.id).toBe("message-260#0");
        expect(tail.page).toEqual({
            pageVersion: 1,
            hasMore: true,
            olderBefore: "message-260#0",
            headId: "message-499",
            tailId: "message-499#0",
        });

        const older = await agent.historyPage(tail.page!.olderBefore!);
        if (older.kind !== "page") throw new Error("expected a page");
        expect(older.entries).toHaveLength(240);
        expect(older.entries[0]!.id).toBe("message-20#0");
        expect(older.page.olderBefore).toBe("message-20#0");

        const oldest = await agent.historyPage(older.page.olderBefore!);
        if (oldest.kind !== "page") throw new Error("expected a page");
        expect(oldest.entries).toHaveLength(20);
        expect(oldest.page.hasMore).toBe(false);
    } finally {
        paging.detach();
        agent.close();
    }
});

test("@core a paging attach to a huge history sends a bounded tail", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const body = "x".repeat(410 * 1024);
    const entries = Array.from({ length: 200 }, (_, index) => ({
        kind: "assistant" as const,
        id: `message-${index}#0`,
        text: body,
    }));
    agent.engine.send({ type: "history", entries, seq: 0 });
    const attachment = agent.attach();
    try {
        const tail = await attachment.receive();
        if (tail.type !== "history") throw new Error("expected history");
        expect(tail.entries).toHaveLength(2);
        expect(Buffer.byteLength(JSON.stringify(tail.entries))).toBeLessThan(
            1024 * 1024,
        );
        expect(tail.page?.hasMore).toBe(true);
        expect(tail.page?.olderBefore).toBe("message-198#0");
    } finally {
        attachment.detach();
        agent.close();
    }
});

test("a paging attach at the current cursor still sends the tail", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    agent.engine.send({
        type: "history",
        entries: [{ kind: "assistant", id: "message-0#0", text: "hello" }],
        seq: 0,
    });
    const attachment = agent.attach(0);
    try {
        expect(await attachment.receive()).toMatchObject({
            type: "history",
            entries: [{ kind: "assistant", id: "message-0#0", text: "hello" }],
            page: { pageVersion: 1, hasMore: false },
        });
    } finally {
        attachment.detach();
        agent.close();
    }
});

test("a page outside the checkpoint comes from the owner's store source", async () => {
    const calls: string[] = [];
    const fallback = {
        kind: "page" as const,
        entries: [{ kind: "assistant" as const, id: "older#0", text: "older" }],
        page: {
            pageVersion: 1,
            hasMore: false,
            headId: "newest",
            tailId: "older#0",
        },
    };
    const agent = new ResidentAgent("agent-1", "/work/one", {
        historyPageSource: (before) => {
            calls.push(before);
            return fallback;
        },
    });
    agent.engine.send({
        type: "history",
        entries: [{ kind: "assistant", id: "newest#0", text: "newest" }],
        seq: 0,
    });
    try {
        await expect(agent.historyPage("older#0")).resolves.toEqual(fallback);
        expect(calls).toEqual(["older#0"]);
        const fromCheckpoint = await agent.historyPage("newest#0");
        expect(fromCheckpoint.kind).toBe("page");
        expect(calls).toEqual(["older#0"]);
    } finally {
        agent.close();
    }
});

test("the resident agent keeps only the latest page of a history", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const entries = Array.from({ length: 500 }, (_, index) => ({
        kind: "tool_result" as const,
        id: `message-${index}#0`,
        tool: "read",
        output: `output ${index}`,
        isError: false,
    }));
    agent.engine.send({ type: "history", entries, seq: 0 });
    entries[499]!.output = "changed";
    const first = agent.attach();
    const second = agent.attach();
    try {
        const one = await first.receive();
        const two = await second.receive();
        if (one.type !== "history" || two.type !== "history") throw new Error("expected history");
        expect(one.entries).toHaveLength(240);
        expect(one.entries[0]!.id).toBe("message-260#0");
        expect(one.entries.at(-1)).toMatchObject({ output: "output 499" });
        expect(two.entries).toBe(one.entries);
        expect(await agent.historyPage("message-0#0")).toEqual({ kind: "cursor_not_found" });
    } finally {
        first.detach();
        second.detach();
        agent.close();
    }
});

test("a latest page that reaches the first live entry points older when the file holds more", async () => {
    const agent = new ResidentAgent("agent-1", "/work/one", {
        olderHistoryOnDisk: () => true,
        historyPageSource: () => ({ kind: "page", entries: [], page: { pageVersion: 1, hasMore: false } }),
    });
    agent.engine.send({
        type: "history",
        entries: [{ kind: "assistant", id: "summary#0", text: "summary" }],
        seq: 0,
    });
    const attachment = agent.attach();
    try {
        expect(await attachment.receive()).toMatchObject({
            page: { hasMore: true, olderBefore: "summary#0" },
        });
        expect(await agent.historyPage("summary#0")).toEqual({
            kind: "page",
            entries: [],
            page: { pageVersion: 1, hasMore: false },
        });
    } finally {
        attachment.detach();
        agent.close();
    }
});

test("work row facts track live turn, waiting, and tool events", () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const originalNow = Date.now;
    let now = 1000;
    Date.now = () => now;
    try {
        expect(agent.workRowFacts).toEqual({});
        agent.engine.send({ type: "history", entries: [{ kind: "tool_result", tool: "old", output: "", isError: false }], status: "working", seq: 0 });
        expect(agent.workRowFacts).toEqual({});
        agent.engine.send({ type: "user_prompt", content: "hello", seq: 1 });
        now = 2000;
        agent.engine.send({ type: "status", state: "working", seq: 2 });
        agent.engine.send({ type: "ui_request", requestId: "oob", request: { type: "user_question", question: "Outside?", choices: [], outOfBand: true }, seq: 3 });
        expect(agent.workRowFacts).toEqual({ turn_started_at: 1000 });
        agent.engine.send({ type: "ui_request", requestId: "q", request: { type: "user_question", question: "Continue?", choices: [] }, seq: 4 });
        now = 3000;
        agent.engine.send({ type: "ui_request_closed", requestId: "oob", seq: 5 });
        expect(agent.workRowFacts).toEqual({ turn_started_at: 1000, waiting_started_at: 2000 });
        agent.engine.send({ type: "ui_request_closed", requestId: "q", seq: 6 });
        agent.engine.send({ type: "tool_started", tool: "read", args: {}, seq: 7 });
        expect(agent.workRowFacts).toEqual({ turn_started_at: 1000, last_tool: { name: "read", at: 3000 } });
        now = 4000;
        agent.engine.send({ type: "tool_finished", tool: "read", output: "", seq: 8 });
        agent.engine.send({ type: "turn_finished", seq: 9 });
        expect(agent.workRowFacts).toEqual({ last_tool: { name: "read", at: 3000 } });
        agent.engine.send({ type: "status", state: "working", seq: 10 });
        agent.engine.send({ type: "ui_request", requestId: "q2", request: { type: "user_question", question: "Again?", choices: [] }, seq: 11 });
        expect(agent.workRowFacts).toEqual({ turn_started_at: 4000, waiting_started_at: 4000, last_tool: { name: "read", at: 3000 } });
        agent.fail("failure", "failed");
        expect(agent.workRowFacts).toEqual({ last_tool: { name: "read", at: 3000 } });
    } finally {
        Date.now = originalNow;
        agent.close();
    }
});

test("an out-of-band question that outlives a turn does not mark the agent working", () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    try {
        agent.engine.send({ type: "ui_request", requestId: "oob", request: { type: "user_question", question: "Admit?", choices: [], outOfBand: true }, seq: 1 });
        expect(agent.status).toBe("idle");
        agent.engine.send({ type: "user_prompt", content: "hello", seq: 2 });
        agent.engine.send({ type: "status", state: "working", seq: 3 });
        agent.engine.send({ type: "turn_finished", seq: 4 });
        expect(agent.status).toBe("idle");
        agent.engine.send({ type: "ui_request_closed", requestId: "oob", seq: 5 });
        expect(agent.status).toBe("idle");
    } finally {
        agent.close();
    }
});

test("an out-of-band question stays pending after a turn finishes and a turn question does not", () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    try {
        agent.engine.send({ type: "ui_request", requestId: "oob", request: { type: "user_question", question: "Admit?", choices: [], outOfBand: true }, seq: 1 });
        agent.engine.send({ type: "user_prompt", content: "hello", seq: 2 });
        agent.engine.send({ type: "status", state: "working", seq: 3 });
        agent.engine.send({ type: "ui_request", requestId: "plain", request: { type: "user_question", question: "Continue?", choices: [] }, seq: 4 });
        agent.engine.send({ type: "turn_finished", seq: 5 });
        expect(agent.pendingRequests).toEqual([{ type: "user_question", question: "Admit?", choices: [], outOfBand: true }]);
        agent.engine.send({ type: "ui_request_closed", requestId: "oob", seq: 6 });
        expect(agent.pendingRequests).toEqual([]);
    } finally {
        agent.close();
    }
});

test("work row turn start is absent while idle and resets for the next turn", () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    const originalNow = Date.now;
    let now = 1000;
    Date.now = () => now;
    try {
        agent.engine.send({ type: "status", state: "working", seq: 1 });
        expect(agent.workRowFacts.turn_started_at).toBe(1000);
        now = 2000;
        agent.engine.send({ type: "status", state: "idle", seq: 2 });
        expect(agent.workRowFacts.turn_started_at).toBeUndefined();
        now = 3000;
        agent.engine.send({ type: "status", state: "working", seq: 3 });
        expect(agent.workRowFacts.turn_started_at).toBe(3000);
    } finally {
        Date.now = originalNow;
        agent.close();
    }
});

test("work row facts use context measurements from live events and restored histories", () => {
    const agent = new ResidentAgent("agent-1", "/work/one");
    try {
        agent.engine.send({ type: "history", entries: [], context: { tokens: 17, estimated: true }, seq: 0 });
        expect(agent.workRowFacts).toEqual({ context: { used: 17 } });
        agent.engine.send({ type: "context", measurement: { tokens: 31, capacity: 100, estimated: true, projection: { estimatedTokens: 30, components: [
            { kind: "message", id: "a", owner: "session", source: "user", displayName: "User", count: 1, estimatedTokens: 12 },
            { kind: "tool_schema", id: "b", owner: "engine", source: "tool", displayName: "Read", count: 1, estimatedTokens: 18 },
        ] } }, seq: 1 });
        expect(agent.workRowFacts).toEqual({ context: { used: 31, window: 100 } });
        agent.engine.send({ type: "history", entries: [], context: { tokens: 50, capacity: 200, estimated: false }, seq: 1 });
        expect(agent.workRowFacts).toEqual({ context: { used: 50, window: 200 } });
    } finally {
        agent.close();
    }
});

test("held turns refuse a new prompt and leave the delivery wake for the next host", async () => {
    let held = false;
    const agent = new ResidentAgent("agent-1", "/work/one", {
        turnsHeld: () => held,
    });
    try {
        held = true;
        expect(() => agent.sendPrompt("hello")).toThrow(ResidentAgentTurnsHeldError);
        expect(() => agent.triggerDeliveryTurn()).not.toThrow();
        expect(agent.status).toBe("idle");
        expect(agent.idleForReplacement()).toBe(true);
    } finally {
        agent.close();
    }
});

test("@core an accepted prompt that has not started its turn reports working to readers and new attaches", async () => {
    const seen: string[] = [];
    const agent: ResidentAgent = new ResidentAgent("agent-1", "/work/one", {
        onRunStateChanged: () => seen.push(agent.reportedStatus),
    });
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(agent.engine));
    const router = new InboundCommandRouter(agent.engine, events);
    const sender = agent.attach();
    try {
        await sender.receive();
        sender.send({ type: "prompt", content: "work", requestId: "first" });
        let admission = await sender.receive();
        while (admission.type !== "prompt_admission") admission = await sender.receive();
        expect(admission).toMatchObject({ requestId: "first", status: "accepted" });
        expect(agent.reportedStatus).toBe("working");
        expect(seen).toEqual(["working"]);
        // Host policy still reads the turn state, which has not started.
        expect(agent.status).toBe("idle");
        const late = agent.attach();
        try {
            expect(await late.receive()).toMatchObject({ type: "history", status: "working" });
        } finally {
            late.detach();
        }

        const turn = await router.startTurn();
        expect(turn.prompt.content).toBe("work");
        agent.engine.send({ type: "user_prompt", content: "work", seq: agent.sequence + 1 });
        expect(agent.status).toBe("working");
        expect(agent.reportedStatus).toBe("working");
        agent.engine.send({ type: "turn_finished", seq: agent.sequence + 1 });
        router.finishTurn();
        await settle();
        expect(agent.reportedStatus).toBe("idle");
        expect(seen.at(-1)).toBe("idle");
    } finally {
        sender.detach();
        agent.close();
    }
});

test("@core a prompt held in the queue of an idle conversation leaves it idle", async () => {
    const seen: string[] = [];
    const agent: ResidentAgent = new ResidentAgent("agent-1", "/work/one", {
        onRunStateChanged: () => seen.push(agent.reportedStatus),
    });
    const attachment = agent.attach();
    try {
        await attachment.receive();
        attachment.send({ type: "prompt", content: "later" });
        await agent.engine.receive();
        agent.engine.send({
            type: "prompt_queue",
            queue: { prompts: [{ content: "later", state: "held" }], draining: false },
            seq: 1,
        });
        await settle();
        expect(agent.reportedStatus).toBe("idle");
        expect(seen).not.toContain("working");
        expect(agent.idleForReplacement()).toBeFalse();
    } finally {
        attachment.detach();
        agent.close();
    }
});

test("@core a failed session restored after a restart shows its unread stop notice", async () => {
    const notice = {
        kind: "delivery", deliveryId: "session-stop:1", sourceAgentId: "vera.activmem",
        deliveryKind: "attention", content: "vera.activmem stopped this turn: too slow",
    } as const;
    const agent = new ResidentAgent("crow", "/work", { unreadStopNotices: () => [notice] });
    try {
        agent.restoreFailure({ type: "history", entries: [], seq: 0 }, "boom", "the session could not load");

        expect(await agent.attach().receive()).toMatchObject({ type: "history", entries: [notice] });
    } finally {
        agent.close();
    }
});
