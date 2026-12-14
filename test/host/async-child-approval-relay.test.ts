import { expect, test } from "bun:test";
import { AsyncQueue } from "../../src/engine/async-queue.ts";
import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { deliverBackgroundResult, relayChildToolApproval } from "../../src/host/agent-registry/subagent.ts";
import type { RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import type { SessionStore } from "../../src/store/session-store.ts";

test("@core child abort denies its approval and withdraws the relayed card", async () => {
    const parentEvents = new EngineEventBus();
    const childEvents = new EngineEventBus();
    const parentChannel = createInProcessChannel();
    const childChannel = createInProcessChannel();
    const parent = new InboundCommandRouter(parentChannel.engine, parentEvents);
    const childRouter = new InboundCommandRouter(childChannel.engine, childEvents);
    const updates = new AsyncQueue<EngineEvent | { type: "turn_finished"; outcome: "aborted" }>();
    const parentUpdates = new AsyncQueue<EngineEvent>();
    childEvents.subscribe((event) => updates.push(event));
    parentEvents.subscribe((event) => parentUpdates.push(event));
    const child = {
        agent: { id: "child", hasPendingTurn: () => false },
        store: { header: { cwd: "/work" }, activeHeadId: () => null, selectedAgent: () => undefined },
        pendingAsyncTurns: 1, pendingCompletionDeliveries: 0, completionSequence: 1,
    } as unknown as RegisteredAgentEntry;
    const parentEntry = { agent: { id: "parent", closed: false, failed: false, triggerDeliveryTurn: () => {} }, inbound: parent } as unknown as RegisteredAgentEntry;
    const store = { recordDelivery: async () => true } as unknown as SessionStore;
    const registry = {
        agents: new Map([["parent", parentEntry], ["child", child]]),
        suppressedCompletionDeliveries: new WeakSet(), closingCompletionRecipients: new WeakSet(),
        spawnNotices: new Map(), options: {},
        relayChildToolApproval: (entry: RegisteredAgentEntry, update: Parameters<typeof relayChildToolApproval>[2], id: string, task: string, signal: AbortSignal) =>
            relayChildToolApproval(registry, entry, update, id, task, signal),
    } as unknown as AgentRegistry;
    const sent: unknown[] = [];
    const attachment = {
        receive: () => updates.receive(),
        send: (command: unknown) => { sent.push(command); childChannel.client.send(command as never); },
        detach: () => {},
    } as unknown as AgentAttachment;
    const monitor = deliverBackgroundResult(registry, { id: "parent", store }, child, attachment, 1);
    const abort = new AbortController();
    try {
        const decision = childRouter.requestToolApproval(
            { id: "write", name: "bash", input: { command: "printf crow" } }, "approval",
            { timeoutMs: 5_000, signal: abort.signal },
        );
        const card = await parentUpdates.receive(AbortSignal.timeout(5_000));
        expect(card.type).toBe("ui_request");
        if (card.type !== "ui_request") throw new Error("Expected approval request");
        abort.abort();
        expect((await decision).behavior).toBe("deny");
        const closed = await parentUpdates.receive(AbortSignal.timeout(5_000));
        expect(closed).toEqual({ type: "ui_request_closed", requestId: card.requestId, cause: "cancelled" });
        updates.push({ type: "turn_finished", outcome: "aborted" });
        await monitor;
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ type: "ui_response", response: { type: "tool_approval", decision: "deny" } });
        expect(parent.settleToolApproval(card.requestId, { behavior: "allow" })).toBe(false);
    } finally {
        await parent.stopReceivingCommands();
        await childRouter.stopReceivingCommands();
    }
});
