import { expect, test } from "bun:test";
import { AsyncQueue } from "../../src/engine/async-queue.ts";
import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { localAnswerSubagentApproval } from "../../src/host/agent-registry/answer-subagent-approval.ts";
import { deliverBackgroundResult, relayChildToolApproval } from "../../src/host/agent-registry/subagent.ts";
import type { RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import type { SessionStore } from "../../src/store/session-store.ts";

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
}

async function fixture(reviewDenied = false) {
    const parentEvents = new EngineEventBus();
    const childEvents = new EngineEventBus();
    const parentChannel = createInProcessChannel();
    const childChannel = createInProcessChannel();
    const parentUpdates = new AsyncQueue<EngineEvent>();
    const childUpdates = new AsyncQueue<EngineEvent | { type: "turn_finished"; outcome: "aborted" }>();
    const childSeen: EngineEvent[] = [];
    const sent: unknown[] = [];
    const started = deferred();
    const release = deferred();
    let writes = 0;
    parentEvents.subscribe((event) => parentUpdates.push(event));
    childEvents.subscribe((event) => { childSeen.push(event); childUpdates.push(event); });
    const parent = new InboundCommandRouter(parentChannel.engine, parentEvents);
    const child = new InboundCommandRouter(childChannel.engine, childEvents, {
        addPermissionGrants: async () => { writes++; started.resolve(); await release.promise; },
    });
    const store = { header: { cwd: "/work" }, activeHeadId: () => null, selectedAgent: () => undefined, recordDelivery: async () => true } as unknown as SessionStore;
    const parentEntry = { agent: { id: "parent", closed: false, failed: false, triggerDeliveryTurn: () => {} }, inbound: parent, allowChildApprovals: true } as unknown as RegisteredAgentEntry;
    const childEntry = { agent: { id: "child", closed: false, failed: false, hasPendingTurn: () => false }, inbound: child, kind: "background", parentId: "parent", store, pendingAsyncTurns: 1, pendingCompletionDeliveries: 0, completionSequence: 1 } as unknown as RegisteredAgentEntry;
    const reg = {
        agents: new Map([["parent", parentEntry], ["child", childEntry]]),
        suppressedCompletionDeliveries: new WeakSet(), closingCompletionRecipients: new WeakSet(), spawnNotices: new Map(), options: {},
        relayChildToolApproval: (entry: RegisteredAgentEntry, update: Parameters<typeof relayChildToolApproval>[2], id: string, task: string, signal: AbortSignal) => relayChildToolApproval(reg, entry, update, id, task, signal),
    } as unknown as AgentRegistry;
    const attachment = {
        receive: () => childUpdates.receive(),
        send: (command: unknown) => { sent.push(command); childChannel.client.send(command as never); },
        detach: () => {},
    } as unknown as AgentAttachment;
    const monitor = deliverBackgroundResult(reg, { id: "parent", store }, childEntry, attachment, 1);
    let id = "";
    const result = child.requestToolApproval({ id: "call", name: "bash", input: { command: "pwd" } }, "approval", {
        timeoutMs: 5_000, onRequestId: (value) => { id = value; },
        permissionGrants: [{ kind: "action", when: { operation: "git.push" }, scope: "session", lifetime: "session" }],
        ...(reviewDenied ? { allowNotes: false as const, review: { decision: "deny" as const, reason: "review rejected", riskLevel: "high" as const } } : {}),
    });
    const card = await parentUpdates.receive(AbortSignal.timeout(5_000));
    if (card.type !== "ui_request" || card.request.type !== "tool_approval") throw new Error("Expected approval card");
    const answer = (decision: "allow_once" | "deny", reason?: string) => localAnswerSubagentApproval(reg, "parent", { type: "answer_subagent_approval", subagentId: "child", requestId: id, decision, ...(reason === undefined ? {} : { reason }) });
    const close = async () => {
        release.resolve();
        childUpdates.push({ type: "turn_finished", outcome: "aborted" });
        await monitor;
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ type: "ui_response", requestId: id, response: { type: "tool_approval" } });
        expect(childSeen.filter((event) => event.type === "ui_response")).toHaveLength(1);
        expect(childSeen.filter((event) => event.type === "ui_request_closed")).toHaveLength(1);
        await parent.stopReceivingCommands();
        await child.stopReceivingCommands();
    };
    return { parent, child, parentChannel, childChannel, card, approvalRequest: card.request, id, result, answer, close, sent, childSeen, started, release, writes: () => writes };
}

function status(output: { output: string }) { return JSON.parse(output.output).status; }

test("person answers the relay first and the parent cannot settle again", async () => {
    const f = await fixture();
    try {
        f.parentChannel.client.send({ type: "ui_response", requestId: f.card.requestId, response: { type: "tool_approval", decision: "deny", notes: "leave it" } });
        expect((await f.result).behavior).toBe("deny");
        expect(status(await f.answer("allow_once"))).toBe("not_found");
        expect(f.writes()).toBe(0);
        expect(f.sent).toHaveLength(1);
        expect(f.childSeen.filter((event) => event.type === "ui_response")).toHaveLength(1);
    } finally { await f.close(); }
});

test("parent denial wins and the child acknowledges only one settlement", async () => {
    const f = await fixture();
    try {
        expect(status(await f.answer("deny", "leave the map"))).toBe("answered");
        expect(await f.result).toEqual({ behavior: "deny", reason: "leave the map", parentApprovalAnswer: { sessionId: "parent", requestId: f.id, decision: "deny" } });
        f.parentChannel.client.send({ type: "ui_response", requestId: f.card.requestId, response: { type: "tool_approval", decision: "allow_once" } });
        expect(status(await f.answer("allow_once"))).toBe("not_found");
        expect(f.writes()).toBe(0);
        expect(f.childSeen.filter((event) => event.type === "ui_response")).toHaveLength(1);
    } finally { await f.close(); }
});

test("a person's standing grant write prevents a competing parent answer", async () => {
    const f = await fixture();
    try {
        f.childChannel.client.send({ type: "ui_response", requestId: f.id, response: { type: "tool_approval", decision: "allow_similar" } });
        await f.started.promise;
        expect(status(await f.answer("deny", "too late"))).toBe("not_found");
        expect(f.writes()).toBe(1);
        f.release.resolve();
        expect(await f.result).toEqual({ behavior: "allow" });
        expect(f.childSeen.filter((event) => event.type === "ui_response")).toHaveLength(1);
    } finally { await f.close(); }
});

test("review denial forbids parent allow and leaves the human dialog open", async () => {
    const f = await fixture(true);
    try {
        expect(status(await f.answer("allow_once"))).toBe("forbidden");
        expect(f.parent.ownsUiRequest(f.card.requestId)).toBe(true);
        expect(f.child.ownsUiRequest(f.id)).toBe(true);
        expect(f.approvalRequest.review).toMatchObject({ decision: "deny", reason: "review rejected" });
        expect(status(await f.answer("deny", "no passage"))).toBe("answered");
        expect(await f.result).toEqual({ behavior: "deny", reason: "no passage", parentApprovalAnswer: { sessionId: "parent", requestId: f.id, decision: "deny" } });
        expect(f.writes()).toBe(0);
    } finally { await f.close(); }
});
