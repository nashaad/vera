import { collectSessionEntries } from "../support/session-entries.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EngineEventBus } from "../../src/engine/events.ts";
import { rewindConversationBefore } from "../../src/engine/conversation-rewind.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import {
    createInProcessChannel,
    type MessageChannel,
} from "../../src/engine/message-channel.ts";
import { createProtocolEncoder, type AgentUpdate } from "../../src/engine/protocol.ts";
import type { EngineCommand } from "../../src/engine/timeline-control.ts";
import {
    runHeadlessLoop,
    runTurn,
    type RunTurnState,
} from "../../src/engine/run-turn.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelRequest,
} from "../../src/model/types.ts";
import {
    SessionStore,
    type SessionDeliveryEntry,
} from "../../src/store/session-store.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";
import {
    withoutCallDuration,
    withoutSessionUsage,
} from "../support/wire-usage.ts";

test("the next real prompt drains a delivery preserved across restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-delivery-"));
    const path = join(root, "parent.jsonl");
    const original = await SessionStore.create(path, {
        sessionId: "parent-1",
        cwd: root,
    });
    await original.recordDelivery({
        id: "delivery-1",
        sourceAgentId: "background-1",
        content: "Tests pass <cleanly> & quickly.",
    });
    await original.recordDelivery({
        id: "attention-1",
        sourceAgentId: "background-2",
        content: "Which parser is canonical?",
        kind: "attention",
    });
    const store = await SessionStore.open(path);
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "I saw the result." }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const faux = new FauxAdapter([response]);
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    const state = {
        turnRole: "lead",
        messages: [...store.messages()],
        store,
        deliveryInbox: store,
        toolRuntime: new ToolRuntime(root),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    } satisfies RunTurnState;

    try {
        const turn = runTurn(adapter, "test", state);
        await Bun.sleep(10);
        expect(requests).toHaveLength(0);

        channel.client.send({ type: "prompt", content: "What finished?" });
        while ((await channel.client.receive()).type !== "turn_finished") {
            // Drain protocol updates until the prompted turn completes.
        }
        expect(withoutCallDuration(await turn)).toEqual(response);

        expect(requests[0]?.messages).toEqual([
            {
                role: "user",
                internal: true,
                content: [{
                    type: "text",
                    text: [
                        "<task_notification>",
                        "  <delivery_id>delivery-1</delivery_id>",
                        "  <agent_id>background-1</agent_id>",
                        "  <status>completed</status>",
                        "  <summary>Tests pass &lt;cleanly&gt; &amp; quickly.</summary>",
                        "</task_notification>",
                    ].join("\n"),
                }],
            },
            {
                role: "user",
                internal: true,
                content: [{
                    type: "text",
                    text: [
                        "<agent_message>",
                        "  <delivery_id>attention-1</delivery_id>",
                        "  <agent_id>background-2</agent_id>",
                        "  <status>attention</status>",
                        "  <message>Which parser is canonical?</message>",
                        "</agent_message>",
                    ].join("\n"),
                }],
            },
            {
                role: "user",
                content: [{ type: "text", text: "What finished?" }],
            },
        ]);
        expect(store.pendingDeliveries()).toEqual([]);
        expect((await SessionStore.open(path)).pendingDeliveries()).toEqual([]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a delivery wake starts its turn when the entry reaches the session while the host is asked", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-delivery-late-"));
    const store = await SessionStore.create(join(root, "late.jsonl"), {
        sessionId: "late-1",
        cwd: root,
    });
    const channel = createInProcessChannel();
    const internalClient = channel.client as unknown as MessageChannel<
        EngineCommand,
        AgentUpdate
    >;
    let discarded = 0;
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "The note is read." }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([response]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    void runHeadlessLoop(channel.engine, adapter, "test", "high", {}, {
        sessionStore: store,
        router: {
            // The answer predates the entry: it is recorded while the host replies.
            hasPendingDeliveryTurn: async () => {
                await store.recordDelivery({
                    id: "late-1",
                    sourceAgentId: "background-1",
                    content: "Late note.",
                });
                return false;
            },
            onDeliveryTurnDiscarded: () => {
                discarded += 1;
            },
        },
    });

    try {
        internalClient.send({ type: "trigger_delivery_turn" });
        const finished = (async (): Promise<boolean> => {
            while ((await channel.client.receive()).type !== "turn_finished") {
                // Drain protocol updates until the turn completes.
            }
            return true;
        })();
        const timedOut = Bun.sleep(3_000).then(() => false);
        expect(await Promise.race([finished, timedOut])).toBe(true);
        expect(requests).toHaveLength(1);
        expect(discarded).toBe(0);
        expect(store.pendingDeliveries()).toEqual([]);
    } finally {
        channel.client.send({ type: "abort" });
        await rm(root, { recursive: true, force: true });
    }
});

test("a failed delivery append leaves live context unchanged", async () => {
    const delivery: SessionDeliveryEntry = {
        type: "delivery",
        id: "delivery-1",
        sourceAgentId: "background-1",
        content: "Finished.",
        timestamp: "2026-07-19T12:00:00.000Z",
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        deliveryInbox: {
            pendingDeliveries: () => [delivery],
            appendDeliveryMessage: () =>
                Promise.reject(new Error("delivery append failed")),
        },
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };
    let modelCalled = false;
    const adapter: ModelAdapter = {
        stream() {
            modelCalled = true;
            throw new Error("model should not run");
        },
    };

    channel.client.send({ type: "prompt", content: "continue" });
    await expect(runTurn(adapter, "test", state)).rejects.toThrow(
        "delivery append failed",
    );
    expect(state.messages).toEqual([]);
    expect(modelCalled).toBe(false);
});

test("rewind redelivers an abandoned completion once on the new branch", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-delivery-rewind-"));
    const path = join(root, "parent.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "parent-1",
        cwd: root,
        createId: values(
            "message-1",
            "message-2",
            "message-3",
            "message-4",
            "message-5",
        ),
    });
    const firstPrompt = {
        role: "user" as const,
        content: [{ type: "text" as const, text: "Start the work." }],
    };
    const firstBoundary = await store.appendMessage(firstPrompt);
    await store.appendMessage(response("Work started."));
    await store.recordDelivery({
        id: "delivery-1",
        sourceAgentId: "background-1",
        content: "Background work finished.",
    });

    const faux = new FauxAdapter([
        response("I saw the first delivery."),
        response("I saw the redelivery."),
    ]);
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const protocol = createProtocolEncoder(channel.engine);
    events.subscribe(protocol);
    const state = {
        turnRole: "lead",
        messages: [...store.messages()],
        store,
        deliveryInbox: store,
        toolRuntime: new ToolRuntime(root),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    } satisfies RunTurnState;

    try {
        const firstTurn = runTurn(adapter, "test", state);
        await Bun.sleep(10);
        channel.client.send({ type: "prompt", content: "What finished?" });
        while ((await channel.client.receive()).type !== "turn_finished") {
            // Drain protocol updates until the prompted turn completes.
        }
        await firstTurn;

        await rewindConversationBefore(state, protocol, firstBoundary.id);
        const reopened = await SessionStore.open(path, {
            createId: values(
                "message-6",
                "message-7",
                "message-8",
                "message-9",
            ),
        });
        expect(reopened.pendingDeliveries()).toHaveLength(1);
        await reopened.recordDelivery({
            id: "delivery-2",
            sourceAgentId: "background-2",
            content: "Newer background work finished.",
        });
        expect(reopened.pendingDeliveries().map((delivery) => delivery.id))
            .toEqual(["delivery-1", "delivery-2"]);

        const replacementChannel = createInProcessChannel();
        const replacementEvents = new EngineEventBus();
        replacementEvents.subscribe(
            createProtocolEncoder(replacementChannel.engine),
        );
        const replacementState = {
            turnRole: "lead",
            messages: [...reopened.messages()],
            store: reopened,
            deliveryInbox: reopened,
            toolRuntime: new ToolRuntime(root),
            inbound: new InboundCommandRouter(
                replacementChannel.engine,
                replacementEvents,
            ),
            events: replacementEvents,
            hooks: new ToolHooks(),
            approvalMode: "auto",
        } satisfies RunTurnState;
        const replacementTurn = runTurn(adapter, "test", replacementState);
        await Bun.sleep(10);
        replacementChannel.client.send({
            type: "prompt",
            content: "Continue on the replacement branch.",
        });
        while (
            (await replacementChannel.client.receive()).type
                !== "turn_finished"
        ) {
            // Drain replacement-turn updates after the simulated restart.
        }
        await replacementTurn;

        expect(requests[1]?.messages).toEqual([
            {
                role: "user",
                internal: true,
                content: [{
                    type: "text",
                    text: [
                        "<task_notification>",
                        "  <delivery_id>delivery-1</delivery_id>",
                        "  <agent_id>background-1</agent_id>",
                        "  <status>completed</status>",
                        "  <summary>Background work finished.</summary>",
                        "</task_notification>",
                    ].join("\n"),
                }],
            },
            {
                role: "user",
                internal: true,
                content: [{
                    type: "text",
                    text: [
                        "<task_notification>",
                        "  <delivery_id>delivery-2</delivery_id>",
                        "  <agent_id>background-2</agent_id>",
                        "  <status>completed</status>",
                        "  <summary>Newer background work finished.</summary>",
                        "</task_notification>",
                    ].join("\n"),
                }],
            },
            {
                role: "user",
                content: [{
                    type: "text",
                    text: "Continue on the replacement branch.",
                }],
            },
        ]);
        expect(
            reopened.activeEntries().filter(
                (entry) => entry.deliveryId === "delivery-1",
            ),
        ).toHaveLength(1);
        expect(
            (await collectSessionEntries(reopened)).filter(
                (entry) => entry.deliveryId === "delivery-1",
            ),
        ).toHaveLength(2);
        expect(
            reopened.activeEntries().filter(
                (entry) => entry.deliveryId === "delivery-2",
            ),
        ).toHaveLength(1);
        expect((await SessionStore.open(path)).pendingDeliveries()).toEqual([]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

function response(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function values<T>(...items: T[]): () => T {
    return () => {
        const item = items.shift();
        if (item === undefined) {
            throw new Error("No scripted value remains");
        }
        return item;
    };
}

test("a project thread report waits for the next turn instead of joining the running one", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-delivery-project-thread-"));
    const path = join(root, "coordinator.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "coordinator-1",
        cwd: root,
    });
    await store.recordDelivery({
        id: "project-thread:thread-1:1",
        sourceAgentId: "thread-1",
        content: "PROJECT-THREAD-REPORT",
        kind: "completion",
        sourceKind: "project_thread",
    });
    await store.recordDelivery({
        id: "background-1",
        sourceAgentId: "background-1",
        content: "PLAIN-COMPLETION",
    });
    // The reports arrive after the turn starts, as they do when a thread finishes during it.
    let calls = 0;
    const appended: string[] = [];
    const deliveryInbox = {
        pendingDeliveries: () => {
            calls += 1;
            return calls === 1 ? [] : store.pendingDeliveries();
        },
        appendDeliveryMessage: async (
            id: string,
            message: Parameters<SessionStore["appendDeliveryMessage"]>[1],
            options?: { turnStart?: true },
        ) => {
            appended.push(id);
            return await store.appendDeliveryMessage(id, message, options);
        },
    };
    const tool: RegisteredTool = {
        definition: {
            name: "test_call",
            description: "Record that the turn reached a tool.",
            inputSchema: { type: "object", properties: {} },
        },
        execute: async () => ({ kind: "output", output: "Called", isError: false }),
    };
    const faux = new FauxAdapter([
        {
            role: "assistant",
            content: [{ type: "tool_call", id: "call-1", name: "test_call", input: {} }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        },
        {
            role: "assistant",
            content: [{ type: "text", text: "Turn finished." }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "stop",
        },
    ]);
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    const state = {
        turnRole: "lead",
        messages: [],
        store,
        deliveryInbox,
        toolRuntime: new ToolRuntime(root),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        reviewToolCall: async () => ({
            decision: "allow", reason: "Allowed for the test", riskLevel: "low", userAuthorization: "unknown",
        }),
        extensionTools: [tool],
    } satisfies RunTurnState;

    try {
        const turn = runTurn(adapter, "test", state);
        channel.client.send({ type: "prompt", content: "Do the work." });
        while ((await channel.client.receive()).type !== "turn_finished") {
            // Drain protocol updates until the prompted turn completes.
        }
        await turn;

        expect(requests).toHaveLength(2);
        expect(JSON.stringify(requests[1]!.messages)).toContain("PLAIN-COMPLETION");
        expect(JSON.stringify(requests[1]!.messages)).not.toContain("PROJECT-THREAD-REPORT");
        expect(appended).toEqual(["background-1"]);
        expect(store.pendingDeliveries().map((delivery) => delivery.id)).toEqual([
            "project-thread:thread-1:1",
        ]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
