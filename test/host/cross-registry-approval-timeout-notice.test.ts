import { expect, test } from "bun:test";
import { AsyncQueue } from "../../src/engine/async-queue.ts";
import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { childApproval } from "../../src/host/agent-registry/subagent-endpoint.ts";
import { deliverBackgroundResult } from "../../src/host/agent-registry/subagent.ts";
import type { RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";
import { recordDeliveryAndNotify } from "../../src/host/delivery-notifier.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import type { PendingDelivery, SessionStore } from "../../src/store/session-store.ts";

const TIMEOUT_TEXT = (childId: string, tool: string) =>
    `Subagent ${childId} could not run ${tool}: nobody answered the approval within 60 seconds. It is continuing without it.`;

function crossRegistry(relayDelayMs: number) {
    const parentEvents = new EngineEventBus();
    const childEvents = new EngineEventBus();
    const childChannel = createInProcessChannel();
    const childRouter = new InboundCommandRouter(childChannel.engine, childEvents);
    const updates = new AsyncQueue<EngineEvent | { type: "turn_finished"; outcome: "aborted" }>();
    let childRequestId: string | undefined;
    childEvents.subscribe((event) => {
        if (event.type === "ui_request") childRequestId = event.requestId;
        updates.push(event);
    });
    let wakeCount = 0;
    const deliveries = new Map<string, PendingDelivery>();
    const parentStore = {
        recordDelivery: async (delivery: PendingDelivery) => {
            const existing = deliveries.get(delivery.id);
            if (existing !== undefined) {
                if (JSON.stringify(existing) !== JSON.stringify(delivery)) throw new Error("Conflicting delivery");
                return false;
            }
            deliveries.set(delivery.id, delivery);
            return true;
        },
    } as unknown as SessionStore;
    const parentInbound = {
        requestToolApproval: (
            _tool: unknown,
            _reason: unknown,
            options: { readonly signal?: AbortSignal },
        ) => new Promise((resolve) => {
            if (options.signal?.aborted) {
                resolve({ behavior: "deny", cause: "cancelled" });
                return;
            }
            const timer = setTimeout(() => resolve({ behavior: "deny", cause: "timeout" }), relayDelayMs);
            options.signal?.addEventListener("abort", () => {
                clearTimeout(timer);
                resolve({ behavior: "deny", cause: "cancelled" });
            }, { once: true });
        }),
        settleToolApproval: () => false,
    } as unknown as InboundCommandRouter;
    const childEntry = {
        agent: { id: "child", hasPendingTurn: () => false },
        store: {
            header: { cwd: "/work" },
            activeHeadId: () => null,
            selectedAgent: () => ({ name: "explorer" }),
        },
        parentId: "parent",
        kind: "background",
        pendingAsyncTurns: 1,
        pendingCompletionDeliveries: 0,
        completionSequence: 1,
    } as unknown as RegisteredAgentEntry;
    const parentEntry = {
        agent: {
            id: "parent",
            closed: false,
            failed: false,
            triggerDeliveryTurn: () => { wakeCount += 1; },
        },
        store: parentStore,
        events: parentEvents,
        inbound: parentInbound,
    } as unknown as RegisteredAgentEntry;
    const parentRegistry = {
        agents: new Map([["parent", parentEntry]]),
        suppressedCompletionDeliveries: new WeakSet([childEntry]),
        closingCompletionRecipients: new WeakSet(),
        spawnNotices: new Map(),
        options: {},
        subagentSessions: {
            childApproval: (
                parentId: string,
                update: Parameters<typeof childApproval>[2],
                childId: string,
                task: string,
                signal?: AbortSignal,
            ) => childApproval(parentRegistry, parentId, update, childId, task, signal),
            notifyParent: async (_parentId: string, delivery: PendingDelivery) => {
                await recordDeliveryAndNotify(parentStore, parentEvents, delivery);
                parentEntry.agent.triggerDeliveryTurn();
                return true;
            },
            parentClosing: async () => false,
        },
    } as unknown as AgentRegistry;
    const childRegistry = {
        agents: new Map([["child", childEntry]]),
    } as unknown as AgentRegistry;
    const attachment = {
        receive: () => updates.receive(),
        send: (command: unknown) => childChannel.client.send(command as never),
        detach: () => {},
    } as unknown as AgentAttachment;
    const monitor = deliverBackgroundResult(
        parentRegistry,
        { id: "parent", store: parentStore },
        childEntry,
        attachment,
        1,
    );
    return {
        childEvents, childRouter, childEntry, childRegistry, parentRegistry,
        monitor, updates, deliveries,
        get wakeCount() { return wakeCount; },
        get childRequestId() { return childRequestId; },
        request: (childTimeoutMs: number) => childRouter.requestToolApproval(
            { id: "call", name: "bash", input: { command: "printf crow" } },
            "approval",
            { timeoutMs: childTimeoutMs },
        ),
    };
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
    const deadline = Date.now() + 2_000;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
        await Bun.sleep(5);
    }
}

async function finish(f: ReturnType<typeof crossRegistry>): Promise<void> {
    f.updates.push({ type: "turn_finished", outcome: "aborted" });
    await f.monitor;
}

test("@core a parent in another registry sends one relay-timeout notice for a background child", async () => {
    const f = crossRegistry(20);
    try {
        expect(f.parentRegistry.agents.has("child")).toBe(false);
        expect(f.childRegistry.agents.has("child")).toBe(true);
        const pending = f.request(5_000);
        await waitFor(() => f.childRequestId !== undefined, "the child approval request");
        await waitFor(() => f.deliveries.size === 1, "the relay timeout notice");
        expect([...f.deliveries.values()]).toEqual([{
            id: `attention:approval-timeout:child:${f.childRequestId}`,
            sourceAgentId: "child",
            kind: "attention",
            content: TIMEOUT_TEXT("child", "bash"),
            agentName: "explorer",
        }]);
        expect(f.wakeCount).toBe(1);
        expect((await pending).behavior).toBe("deny");
        await finish(f);
        expect(f.deliveries.size).toBe(1);
        expect(f.wakeCount).toBe(1);
    } finally {
        await f.childRouter.stopReceivingCommands();
    }
});

test("@core a parent in another registry sends one child-timeout notice for a background child", async () => {
    const f = crossRegistry(5_000);
    try {
        const pending = f.request(20);
        await waitFor(() => f.childRequestId !== undefined, "the child approval request");
        await waitFor(() => f.deliveries.size === 1, "the child timeout notice");
        expect([...f.deliveries.values()]).toEqual([{
            id: `attention:approval-timeout:child:${f.childRequestId}`,
            sourceAgentId: "child",
            kind: "attention",
            content: TIMEOUT_TEXT("child", "bash"),
            agentName: "explorer",
        }]);
        expect(f.wakeCount).toBe(1);
        expect(await pending).toMatchObject({ behavior: "deny", cause: "timeout" });
        await finish(f);
        expect(f.deliveries.size).toBe(1);
        expect(f.wakeCount).toBe(1);
    } finally {
        await f.childRouter.stopReceivingCommands();
    }
});
