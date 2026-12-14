import { expect, test } from "bun:test";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";
import { deliverBackgroundResult } from "../../src/host/agent-registry/subagent.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";

test("@core a failed completion delivery still releases the next completion", async () => {
    const childEntry = {
        agent: { id: "child", hasPendingTurn: () => false },
        store: undefined,
        completionDeliveryTail: undefined,
        followupAfterInterrupt: false,
        interruptPending: false,
        interrupted: false,
        resumeAsyncQueueOnMessage: false,
        pendingAsyncTurns: 1,
        pendingCompletionDeliveries: 0,
        completionSequence: 1,
    } as unknown as RegisteredAgentEntry;
    const attachment = {
        receive: async () => ({ type: "turn_finished" }),
        send: () => {},
        detach: () => {
            throw new Error("detach failed");
        },
    } as unknown as AgentAttachment;
    const registry = {
        agents: new Map([["child", childEntry]]),
        suppressedCompletionDeliveries: new WeakSet(),
        closingCompletionRecipients: new WeakSet(),
        options: {},
    } as unknown as AgentRegistry;
    const delivery = deliverBackgroundResult(
        registry,
        { id: "parent" },
        childEntry,
        attachment,
        1,
    );
    const tail = childEntry.completionDeliveryTail!;
    await expect(delivery).rejects.toThrow("detach failed");
    const released = await Promise.race([
        tail.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    expect(released).toBe(true);
});
