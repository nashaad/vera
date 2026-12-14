import { expect, test } from "bun:test";
import { EngineEventBus } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { HostRouter, type SessionEndpoint } from "../../src/host/pool/router.ts";
import { serveSessionEndpoint } from "../../src/host/pool/remote-endpoint.ts";
import { serveRoutedMethod } from "../../src/host/pool/remote-routing.ts";
import { sessionEndpoint } from "../../src/host/session-host/endpoint.ts";
import type { SessionHost } from "../../src/host/session-host/types.ts";
import type { ChildToolApprovalSettlement } from "../../src/host/agent-registry/subagent-services.ts";

function approval() {
    const channel = createInProcessChannel();
    const inbound = new InboundCommandRouter(channel.engine, new EngineEventBus());
    let requestId = "";
    const result = inbound.requestToolApproval({ id: "call", name: "bash", input: {} }, "approval", {
        timeoutMs: 5_000, onRequestId: (id) => { requestId = id; },
    });
    return { inbound, result, requestId };
}

function local(inbound: InboundCommandRouter, worker?: { settleToolApproval: (input: ChildToolApprovalSettlement) => Promise<boolean> }): SessionEndpoint {
    const entry = { agent: { closed: false, failed: false }, kind: "background", parentId: "parent", inbound, worker };
    const host = { registry: { agents: new Map([["child", entry]]) } } as unknown as SessionHost;
    return sessionEndpoint(host);
}

function shell(endpoint: SessionEndpoint, resident: boolean): SessionEndpoint {
    return {
        residents: async () => resident ? [{ id: "child", workspace: "/", sessionPath: "/child" }] : [],
        settleChildToolApproval: endpoint.settleChildToolApproval,
    } as unknown as SessionEndpoint;
}

test("child approval settlement routes to the live router and preserves denial metadata", async () => {
    const child = approval();
    const endpoint = local(child.inbound);
    const host = shell(endpoint, true);
    const worker = shell(endpoint, false);
    const router = new HostRouter({ host, worker, hostSocket: "host", workerSocket: "worker", buildId: "test" });
    const result = { behavior: "deny" as const, reason: "not now", notes: "later", parentApprovalAnswer: {
        sessionId: "parent", requestId: child.requestId, decision: "deny" as const,
    } };
    const input = { requestId: child.requestId, result };
    expect(await router.settleChildToolApproval("parent", "other", input)).toBe(false);
    expect(await router.settleChildToolApproval("wrong-parent", "child", input)).toBe(false);
    expect(await router.settleChildToolApproval("parent", "child", input)).toBe(true);
    expect(await child.result).toEqual(result);
    expect(await router.settleChildToolApproval("parent", "child", input)).toBe(false);
    await child.inbound.stopReceivingCommands();
});

test("parent approval answers route to the parent owner", async () => {
    const child = approval();
    const endpoint = local(child.inbound);
    const host = shell(endpoint, false);
    const worker = shell(endpoint, false);
    host.residents = async () => [{ id: "parent", workspace: "/", sessionPath: "/parent" }];
    worker.residents = async () => [{ id: "child", workspace: "/", sessionPath: "/child", parentId: "parent" }];
    const answer = { type: "answer_subagent_approval" as const, subagentId: "child", requestId: child.requestId, decision: "deny" as const };
    host.answerSubagentApproval = async (parentId, effect) => {
        expect(parentId).toBe("parent");
        expect(effect).toEqual(answer);
        return { kind: "output", output: "answered", isError: false };
    };
    worker.answerSubagentApproval = async () => { throw new Error("wrong owner"); };
    const router = new HostRouter({ host, worker, hostSocket: "host", workerSocket: "worker", buildId: "test" });
    expect(await serveRoutedMethod(router, "router", "answerSubagentApproval", ["parent", answer], new AbortController().signal))
        .toEqual({ kind: "output", output: "answered", isError: false });
    child.inbound.settleToolApproval(child.requestId, { behavior: "deny", reason: "done" });
    await child.result;
    await child.inbound.stopReceivingCommands();
});

test("child approval settlement crosses both internal control decoders", async () => {
    const child = approval();
    const endpoint = local(child.inbound, {
        settleToolApproval: async (input) => child.inbound.settleToolApproval(input.requestId, input.result),
    });
    const remote = shell({
        settleChildToolApproval: (parentId, id, input) => serveSessionEndpoint(endpoint, "settleChildToolApproval", [parentId, id, input], new AbortController().signal) as Promise<boolean>,
    } as SessionEndpoint, true);
    const host = shell(endpoint, false);
    const router = new HostRouter({ host, worker: remote, hostSocket: "host", workerSocket: "worker", buildId: "test" });
    const input = { requestId: child.requestId, result: { behavior: "allow" as const, parentApprovalAnswer: {
        sessionId: "parent", requestId: child.requestId, decision: "allow_once" as const,
    } } };
    expect(await serveRoutedMethod(router, "router", "settleChildToolApproval", ["parent", "child", input], new AbortController().signal)).toBe(true);
    expect(await child.result).toEqual(input.result);
    expect(await serveRoutedMethod(router, "router", "settleChildToolApproval", ["parent", "child", input], new AbortController().signal)).toBe(false);
    await expect(serveRoutedMethod(router, "router", "settleChildToolApproval", ["parent", "child", { requestId: "x", result: { behavior: "deny" } }], new AbortController().signal)).rejects.toThrow();
    await child.inbound.stopReceivingCommands();
});
