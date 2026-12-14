import { expect, test } from "bun:test";
import { AsyncQueue } from "../../src/engine/async-queue.ts";
import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { childApproval } from "../../src/host/agent-registry/subagent-endpoint.ts";
import { deliverBackgroundResult, relayChildToolApproval } from "../../src/host/agent-registry/subagent.ts";
import type { RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";
import { recordDeliveryAndNotify } from "../../src/host/delivery-notifier.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import type { PendingDelivery, SessionStore } from "../../src/store/session-store.ts";

const RELAY_TIMEOUT_MS = 500;
const CLOSE_WAIT_MS = 250;

type MonitorUpdate = EngineEvent | { type: "turn_finished"; outcome: "aborted" };

function deliveryStore(deliveries: Map<string, PendingDelivery>) {
    return {
        recordDelivery: async (delivery: PendingDelivery) => {
            if (deliveries.has(delivery.id)) return false;
            deliveries.set(delivery.id, delivery);
            return true;
        },
    } as unknown as SessionStore;
}

function childEntry(unattended = false): RegisteredAgentEntry {
    return {
        agent: { id: "child", hasPendingTurn: () => false },
        store: {
            header: unattended ? { cwd: "/work", unattended: {} } : { cwd: "/work" },
            activeHeadId: () => null,
            selectedAgent: () => undefined,
        },
        parentId: "parent",
        kind: "background",
        pendingAsyncTurns: 1,
        pendingCompletionDeliveries: 0,
        completionSequence: 1,
    } as unknown as RegisteredAgentEntry;
}

function attachment(updates: AsyncQueue<MonitorUpdate>, channel: ReturnType<typeof createInProcessChannel>): AgentAttachment {
    return {
        receive: () => updates.receive(),
        send: (command: unknown) => channel.client.send(command as never),
        detach: () => {},
    } as unknown as AgentAttachment;
}

async function settleChild(
    f: { childRouter: InboundCommandRouter; childRequestId: string | undefined; pending: Promise<{ behavior: string }> },
    behavior: "allow" | "deny",
): Promise<void> {
    const requestId = f.childRequestId;
    if (requestId === undefined) throw new Error("The child approval request was not sent");
    expect(f.childRouter.settleToolApproval(requestId, behavior === "allow"
        ? { behavior: "allow" }
        : { behavior: "deny", reason: "not now" })).toBe(true);
    expect((await f.pending).behavior).toBe(behavior);
}

async function parentCardClose<T>(queue: AsyncQueue<T>): Promise<T> {
    try {
        return await queue.receive(AbortSignal.timeout(CLOSE_WAIT_MS));
    } catch {
        throw new Error("The parent's approval card did not close after the child answered");
    }
}

async function noTimeoutNotice(deliveries: Map<string, PendingDelivery>, answeredAt: number): Promise<void> {
    const remaining = RELAY_TIMEOUT_MS + 100 - (Date.now() - answeredAt);
    if (remaining > 0) await Bun.sleep(remaining);
    expect([...deliveries.keys()].filter((id) => id.startsWith("attention:approval-timeout:"))).toEqual([]);
}

function sameRegistry(unattended = false) {
    const parentEvents = new EngineEventBus();
    const childEvents = new EngineEventBus();
    const parentChannel = createInProcessChannel();
    const childChannel = createInProcessChannel();
    const parentRouter = new InboundCommandRouter(parentChannel.engine, parentEvents);
    const childRouter = new InboundCommandRouter(childChannel.engine, childEvents);
    const updates = new AsyncQueue<MonitorUpdate>();
    const parentUpdates = new AsyncQueue<EngineEvent>();
    const deliveries = new Map<string, PendingDelivery>();
    let childRequestId: string | undefined;
    let wakeCount = 0;
    childEvents.subscribe((event) => {
        if (event.type === "ui_request") childRequestId = event.requestId;
        updates.push(event);
    });
    parentEvents.subscribe((event) => parentUpdates.push(event));
    const parentStore = deliveryStore(deliveries);
    const child = childEntry(unattended);
    child.inbound = childRouter;
    const parent = {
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
        agents: new Map([["parent", parent], ["child", child]]),
        suppressedCompletionDeliveries: new WeakSet([child]),
        closingCompletionRecipients: new WeakSet(),
        spawnNotices: new Map(),
        options: {},
        relayChildToolApproval: (
            entry: RegisteredAgentEntry,
            update: Parameters<typeof relayChildToolApproval>[2],
            id: string,
            task: string,
            signal: AbortSignal,
            _timeoutMs?: number,
        ) => relayChildToolApproval(registry, entry, update, id, task, signal, RELAY_TIMEOUT_MS),
    } as unknown as AgentRegistry;
    const monitor = deliverBackgroundResult(registry, { id: "parent", store: parentStore }, child, attachment(updates, childChannel), 1);
    const pending = childRouter.requestToolApproval(
        { id: "call", name: "bash", input: { command: "printf crow" } },
        "approval",
        { timeoutMs: 5_000 },
    );
    return {
        parentRouter, childRouter, parentUpdates, updates, deliveries, monitor, pending,
        get childRequestId() { return childRequestId; },
        get wakeCount() { return wakeCount; },
    };
}

function separateRegistry(unattended = false) {
    const parentEvents = new EngineEventBus();
    const childEvents = new EngineEventBus();
    const childChannel = createInProcessChannel();
    const childRouter = new InboundCommandRouter(childChannel.engine, childEvents);
    const updates = new AsyncQueue<MonitorUpdate>();
    const deliveries = new Map<string, PendingDelivery>();
    const cards = new AsyncQueue<string>();
    const closes = new AsyncQueue<string>();
    let childRequestId: string | undefined;
    let wakeCount = 0;
    let cardCount = 0;
    childEvents.subscribe((event) => {
        if (event.type === "ui_request") childRequestId = event.requestId;
        updates.push(event);
    });
    const parentStore = deliveryStore(deliveries);
    const parentInbound = {
        requestToolApproval: (
            _tool: unknown,
            _reason: unknown,
            options: { readonly signal?: AbortSignal; readonly onRequestId?: (id: string) => void },
        ) => new Promise((resolve) => {
            const requestId = `parent-card-${++cardCount}`;
            options.onRequestId?.(requestId);
            cards.push(requestId);
            let settled = false;
            const finish = (result: { behavior: "deny"; cause: "timeout" | "cancelled" }): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                closes.push(requestId);
                resolve(result);
            };
            const timer = setTimeout(() => finish({ behavior: "deny", cause: "timeout" }), RELAY_TIMEOUT_MS);
            options.signal?.addEventListener("abort", () => finish({ behavior: "deny", cause: "cancelled" }), { once: true });
        }),
        settleToolApproval: () => false,
    } as unknown as InboundCommandRouter;
    const child = childEntry(unattended);
    const parent = {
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
        agents: new Map([["parent", parent]]),
        suppressedCompletionDeliveries: new WeakSet([child]),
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
                wakeCount += 1;
                return true;
            },
            parentClosing: async () => false,
        },
    } as unknown as AgentRegistry;
    const monitor = deliverBackgroundResult(parentRegistry, { id: "parent", store: parentStore }, child, attachment(updates, childChannel), 1);
    const pending = childRouter.requestToolApproval(
        { id: "call", name: "bash", input: { command: "printf crow" } },
        "approval",
        { timeoutMs: 5_000 },
    );
    return {
        childRouter, cards, closes, updates, deliveries, monitor, pending,
        get childRequestId() { return childRequestId; },
        get wakeCount() { return wakeCount; },
    };
}

async function finishMonitor(f: { updates: AsyncQueue<MonitorUpdate>; monitor: Promise<void> }): Promise<void> {
    f.updates.push({ type: "turn_finished", outcome: "aborted" });
    await f.monitor;
}

test("@core a person allowing in a background child withdraws the parent card in the same registry", async () => {
    const f = sameRegistry();
    try {
        const card = await f.parentUpdates.receive(AbortSignal.timeout(5_000));
        if (card.type !== "ui_request") throw new Error(`Expected the parent card, got ${card.type}`);
        await settleChild(f, "allow");
        const answeredAt = Date.now();
        const closed = await parentCardClose(f.parentUpdates);
        expect(closed).toMatchObject({ type: "ui_request_closed", requestId: card.requestId });
        await noTimeoutNotice(f.deliveries, answeredAt);
        expect(f.wakeCount).toBe(0);
        await finishMonitor(f);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
});

test("@core a person denying in a background child withdraws the parent card in the same registry", async () => {
    const f = sameRegistry();
    try {
        const card = await f.parentUpdates.receive(AbortSignal.timeout(5_000));
        if (card.type !== "ui_request") throw new Error(`Expected the parent card, got ${card.type}`);
        await settleChild(f, "deny");
        const answeredAt = Date.now();
        const closed = await parentCardClose(f.parentUpdates);
        expect(closed).toMatchObject({ type: "ui_request_closed", requestId: card.requestId });
        await noTimeoutNotice(f.deliveries, answeredAt);
        expect(f.wakeCount).toBe(0);
        await finishMonitor(f);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
});

test("@core a person allowing in a background child withdraws the parent card in another registry", async () => {
    const f = separateRegistry();
    try {
        const cardId = await f.cards.receive(AbortSignal.timeout(5_000));
        await settleChild(f, "allow");
        const answeredAt = Date.now();
        expect(await parentCardClose(f.closes)).toBe(cardId);
        await noTimeoutNotice(f.deliveries, answeredAt);
        expect(f.wakeCount).toBe(0);
        await finishMonitor(f);
    } finally {
        await f.childRouter.stopReceivingCommands();
    }
});

test("@core a person denying in a background child withdraws the parent card in another registry", async () => {
    const f = separateRegistry();
    try {
        const cardId = await f.cards.receive(AbortSignal.timeout(5_000));
        await settleChild(f, "deny");
        const answeredAt = Date.now();
        expect(await parentCardClose(f.closes)).toBe(cardId);
        await noTimeoutNotice(f.deliveries, answeredAt);
        expect(f.wakeCount).toBe(0);
        await finishMonitor(f);
    } finally {
        await f.childRouter.stopReceivingCommands();
    }
});

test("@core an unattended child's relay timeout sends no notice after the host's answer in the same registry", async () => {
    const f = sameRegistry(true);
    try {
        const card = await f.parentUpdates.receive(AbortSignal.timeout(5_000));
        if (card.type !== "ui_request") throw new Error(`Expected the parent card, got ${card.type}`);
        await settleChild(f, "deny");
        const answeredAt = Date.now();
        await noTimeoutNotice(f.deliveries, answeredAt);
        const closed = await parentCardClose(f.parentUpdates);
        expect(closed).toMatchObject({ type: "ui_request_closed", requestId: card.requestId });
        expect(f.wakeCount).toBe(0);
        await finishMonitor(f);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
});

test("@core an unattended child's relay timeout sends no notice after the host's answer in another registry", async () => {
    const f = separateRegistry(true);
    try {
        const cardId = await f.cards.receive(AbortSignal.timeout(5_000));
        await settleChild(f, "deny");
        const answeredAt = Date.now();
        await noTimeoutNotice(f.deliveries, answeredAt);
        expect(await parentCardClose(f.closes)).toBe(cardId);
        expect(f.wakeCount).toBe(0);
        await finishMonitor(f);
    } finally {
        await f.childRouter.stopReceivingCommands();
    }
});
