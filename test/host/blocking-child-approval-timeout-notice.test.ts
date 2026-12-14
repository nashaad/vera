import { expect, test } from "bun:test";
import { EngineEventBus } from "../../src/engine/events.ts";
import type { ToolApprovalUiRequestUpdate } from "../../src/engine/protocol.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { relayChildToolApproval } from "../../src/host/agent-registry/subagent.ts";
import type { RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";
import type { PendingDelivery, SessionStore } from "../../src/store/session-store.ts";

function fixture(relayTimeoutMs: number, childTimeoutMs: number) {
    const parentChannel = createInProcessChannel();
    const childChannel = createInProcessChannel();
    const parentEvents = new EngineEventBus();
    const childEvents = new EngineEventBus();
    const parentRouter = new InboundCommandRouter(parentChannel.engine, parentEvents);
    const childRouter = new InboundCommandRouter(childChannel.engine, childEvents);
    const deliveries = new Map<string, PendingDelivery>();
    let wakeCount = 0;
    const parentStore = {
        recordDelivery: async (delivery: PendingDelivery) => {
            if (deliveries.has(delivery.id)) return false;
            deliveries.set(delivery.id, delivery);
            return true;
        },
    } as unknown as SessionStore;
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
        agents: new Map([["parent", parentEntry]]),
        relayChildToolApproval: (
            entry: RegisteredAgentEntry,
            update: ToolApprovalUiRequestUpdate,
            id: string,
            task: string,
            signal: AbortSignal,
        ) => relayChildToolApproval(registry, entry, update, id, task, signal, relayTimeoutMs),
    } as unknown as AgentRegistry;
    let relay: Promise<unknown> | undefined;
    childEvents.subscribe((event) => {
        if (event.type !== "ui_request") return;
        relay = relayChildToolApproval(
            registry,
            parentEntry,
            event as ToolApprovalUiRequestUpdate,
            "blocking-child",
            "blocking task",
            new AbortController().signal,
            relayTimeoutMs,
        );
    });
    const pending = childRouter.requestToolApproval(
        { id: "call", name: "bash", input: { command: "printf crow" } },
        "approval",
        { timeoutMs: childTimeoutMs },
    );
    return {
        parentRouter,
        childRouter,
        deliveries,
        pending,
        get relay() { return relay; },
        get wakeCount() { return wakeCount; },
    };
}

async function runOrder(relayTimeoutMs: number, childTimeoutMs: number): Promise<void> {
    const f = fixture(relayTimeoutMs, childTimeoutMs);
    try {
        await f.pending;
        await f.relay;
        await Bun.sleep(relayTimeoutMs + 100);
        expect(f.deliveries.size).toBe(0);
        expect(f.wakeCount).toBe(0);
    } finally {
        await f.childRouter.stopReceivingCommands();
        await f.parentRouter.stopReceivingCommands();
    }
}

test("@core a blocking child gets no timeout notice when the relay timer fires first", async () => {
    await runOrder(20, 200);
});

test("@core a blocking child gets no timeout notice when its own timer fires first", async () => {
    await runOrder(200, 20);
});
