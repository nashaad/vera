import { expect, test } from "bun:test";
import { AsyncQueue } from "../../src/engine/async-queue.ts";
import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { recordDeliveryAndNotify } from "../../src/host/delivery-notifier.ts";
import { deliverBackgroundResult, relayChildToolApproval } from "../../src/host/agent-registry/subagent.ts";
import type { RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import type { PendingDelivery, SessionStore } from "../../src/store/session-store.ts";

type TaskNotification = Extract<EngineEvent, { type: "task_notification" }>;

const TIMEOUT_TEXT = (childId: string, tool: string) =>
    `Subagent ${childId} could not run ${tool}: nobody answered the approval within 60 seconds. It is continuing without it.`;

function fixture(relayTimeoutMs: number, remote = false) {
    const parentEvents = new EngineEventBus();
    const childEvents = new EngineEventBus();
    const parentChannel = createInProcessChannel();
    const childChannel = createInProcessChannel();
    const parentRouter = new InboundCommandRouter(parentChannel.engine, parentEvents);
    const childRouter = new InboundCommandRouter(childChannel.engine, childEvents);
    const updates = new AsyncQueue<EngineEvent | { type: "turn_finished"; outcome: "aborted" }>();
    const parentUpdates = new AsyncQueue<EngineEvent>();
    const notifications: TaskNotification[] = [];
    let childRequestId: string | undefined;
    childEvents.subscribe((event) => {
        if (event.type === "ui_request") childRequestId = event.requestId;
        updates.push(event);
    });
    parentEvents.subscribe((event) => {
        parentUpdates.push(event);
        if (event.type === "task_notification") notifications.push(event);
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
    const childEntry = {
        agent: { id: "child", hasPendingTurn: () => false },
        store: { header: { cwd: "/work" }, activeHeadId: () => null, selectedAgent: () => ({ name: "explorer" }) },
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
        inbound: parentRouter,
    } as unknown as RegisteredAgentEntry;
    const registry = {
        agents: new Map([["parent", parentEntry], ["child", childEntry]]),
        suppressedCompletionDeliveries: new WeakSet([childEntry]),
        closingCompletionRecipients: new WeakSet(),
        spawnNotices: new Map(),
        options: {},
        ...(remote ? {
            subagentSessions: {
                childApproval: async (
                    _parentId: string,
                    update: Parameters<typeof relayChildToolApproval>[2],
                    childId: string,
                    task: string,
                    signal?: AbortSignal,
                ) => relayChildToolApproval(registry, parentEntry, update, childId, task, signal, relayTimeoutMs),
                notifyParent: async (_parentId: string, delivery: PendingDelivery) => {
                    await recordDeliveryAndNotify(parentStore, parentEvents, delivery);
                    parentEntry.agent.triggerDeliveryTurn();
                    return true;
                },
            },
        } : {}),
        relayChildToolApproval: (
            entry: RegisteredAgentEntry,
            update: Parameters<typeof relayChildToolApproval>[2],
            id: string,
            task: string,
            signal: AbortSignal,
            _timeoutMs?: number,
        ) => relayChildToolApproval(registry, entry, update, id, task, signal, relayTimeoutMs),
    } as unknown as AgentRegistry;
    const sent: unknown[] = [];
    const attachment = {
        receive: () => updates.receive(),
        send: (command: unknown) => {
            sent.push(command);
            childChannel.client.send(command as never);
        },
        detach: () => {},
    } as unknown as AgentAttachment;
    const monitor = deliverBackgroundResult(registry, { id: "parent", store: parentStore }, childEntry, attachment, 1);
    const request = (childTimeoutMs: number, signal?: AbortSignal) =>
        childRouter.requestToolApproval(
            { id: "call", name: "bash", input: { command: "printf crow" } },
            "approval",
            { timeoutMs: childTimeoutMs, ...(signal === undefined ? {} : { signal }) },
        );
    return {
        childEvents, parentEvents, parentRouter, childRouter, updates, parentUpdates,
        notifications, deliveries, parentStore, childEntry, parentEntry, monitor, request, sent,
        get wakeCount() { return wakeCount; },
        get childRequestId() { return childRequestId; },
    };
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
        await Bun.sleep(5);
    }
}

async function finish(f: ReturnType<typeof fixture>): Promise<void> {
    f.updates.push({ type: "turn_finished", outcome: "aborted" });
    await f.monitor;
}

async function card(f: ReturnType<typeof fixture>): Promise<{ requestId: string }> {
    const update = await f.parentUpdates.receive(AbortSignal.timeout(5_000));
    if (update.type !== "ui_request") throw new Error(`Expected a parent approval card, got ${update.type}`);
    return { requestId: update.requestId };
}

async function relayFirst(remote: boolean): Promise<void> {
    const f = fixture(20, remote);
    try {
        const pending = f.request(5_000);
        await card(f);
        await waitFor(() => f.deliveries.size === 1, "the relay timeout notice");
        expect([...f.deliveries.values()]).toEqual([{
            id: `attention:approval-timeout:child:${f.childRequestId}`,
            sourceAgentId: "child",
            kind: "attention",
            content: TIMEOUT_TEXT("child", "bash"),
            agentName: "explorer",
        }]);
        expect(f.notifications).toHaveLength(1);
        expect(f.notifications[0]?.deliveryId).toBe(`attention:approval-timeout:child:${f.childRequestId}`);
        expect(f.wakeCount).toBe(1);
        expect((await pending).behavior).toBe("deny");
        await finish(f);
        expect(f.deliveries.size).toBe(1);
        expect(f.wakeCount).toBe(1);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
}

async function childFirst(remote: boolean): Promise<void> {
    const f = fixture(5_000, remote);
    try {
        const pending = f.request(20);
        await card(f);
        await waitFor(() => f.deliveries.size === 1, "the child timeout notice");
        expect([...f.deliveries.values()]).toEqual([{
            id: `attention:approval-timeout:child:${f.childRequestId}`,
            sourceAgentId: "child",
            kind: "attention",
            content: TIMEOUT_TEXT("child", "bash"),
            agentName: "explorer",
        }]);
        expect(f.notifications).toHaveLength(1);
        expect(f.wakeCount).toBe(1);
        const outcome = await pending;
        expect(outcome).toMatchObject({ behavior: "deny", cause: "timeout" });
        await finish(f);
        expect(f.deliveries.size).toBe(1);
        expect(f.wakeCount).toBe(1);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
}

test("@core the relay timer sends one timeout notice and wakes an in-process parent", async () => {
    await relayFirst(false);
});

test("@core the relay timer sends one timeout notice and wakes a parent in a worker", async () => {
    await relayFirst(true);
});

test("@core the child timer sends one timeout notice before the relay timer for an in-process parent", async () => {
    await childFirst(false);
});

test("@core the child timer sends one timeout notice before the relay timer for a parent in a worker", async () => {
    await childFirst(true);
});

test("@core allowing or denying an approval sends no timeout notice", async () => {
    for (const behavior of ["allow", "deny"] as const) {
        const f = fixture(20);
        try {
            const pending = f.request(5_000);
            const request = await card(f);
            const response = behavior === "allow" ? { behavior: "allow" as const } : { behavior: "deny" as const, reason: "no" };
            expect(f.parentRouter.settleToolApproval(request.requestId, response)).toBe(true);
            expect((await pending).behavior).toBe(behavior);
            await Bun.sleep(50);
            expect(f.deliveries.size).toBe(0);
            expect(f.wakeCount).toBe(0);
            await finish(f);
        } finally {
            await f.childRouter.stopReceivingCommands();
            await f.parentRouter.stopReceivingCommands();
        }
    }
});

test("@core cancelling an approval sends no timeout notice", async () => {
    const f = fixture(20);
    try {
        const abort = new AbortController();
        const pending = f.request(5_000, abort.signal);
        await card(f);
        abort.abort();
        expect(await pending).toMatchObject({ behavior: "deny", cause: "cancelled" });
        await Bun.sleep(50);
        expect(f.deliveries.size).toBe(0);
        expect(f.wakeCount).toBe(0);
        await finish(f);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
});

test("@core an immediately refused approval sends no timeout notice", async () => {
    const f = fixture(20);
    try {
        await f.parentRouter.stopReceivingCommands();
        const pending = f.request(5_000);
        expect((await pending).behavior).toBe("deny");
        await Bun.sleep(50);
        expect(f.deliveries.size).toBe(0);
        expect(f.wakeCount).toBe(0);
        await finish(f);
    } finally {
        await f.childRouter.stopReceivingCommands();
    }
});

test("@core an interrupted child sends no timeout notice", async () => {
    const f = fixture(20);
    try {
        void f.request(5_000);
        await card(f);
        f.updates.push({ type: "turn_finished", outcome: "aborted" });
        await f.monitor;
        await Bun.sleep(50);
        expect(f.deliveries.size).toBe(0);
        expect(f.wakeCount).toBe(0);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
});

test("@core a closed parent receives no timeout notice", async () => {
    const f = fixture(20);
    try {
        const pending = f.request(5_000);
        await card(f);
        (f.parentEntry.agent as { closed: boolean }).closed = true;
        expect((await pending).behavior).toBe("deny");
        await Bun.sleep(50);
        expect(f.deliveries.size).toBe(0);
        expect(f.wakeCount).toBe(0);
        await finish(f);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
});

test("@core a closing child sends no timeout notice", async () => {
    const f = fixture(20);
    try {
        void f.request(5_000);
        await card(f);
        f.updates.fail(new Error("child closed"));
        await f.monitor;
        await Bun.sleep(50);
        expect(f.deliveries.size).toBe(0);
        expect(f.wakeCount).toBe(0);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
});
