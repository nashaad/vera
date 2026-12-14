import { expect, test } from "bun:test";
import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
}

test("@core an approval settles once and reports a withdrawn request", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const seen: EngineEvent[] = [];
    events.subscribe((event) => seen.push(event));
    const router = new InboundCommandRouter(channel.engine, events);
    let id = "";
    const result = router.requestToolApproval(
        { id: "call", name: "bash", input: { command: "pwd" } },
        "approval",
        { timeoutMs: 5_000, onRequestId: (value) => { id = value; } },
    );
    expect(id).not.toBe("");
    let reentrant: boolean | undefined;
    events.subscribe((event) => {
        if (event.type === "ui_response") reentrant = router.settleToolApproval(id, { behavior: "allow" });
    });
    expect(router.settleToolApproval(id, { behavior: "deny", reason: "not now", notes: "not now" })).toBe(true);
    expect(reentrant).toBe(false);
    expect(await result).toEqual({ behavior: "deny", reason: "not now", notes: "not now" });
    expect(router.settleToolApproval(id, { behavior: "allow" })).toBe(false);
    expect(seen.map((event) => event.type)).toEqual(["ui_request", "ui_response", "ui_request_closed"]);
    await router.stopReceivingCommands();
});

test("@core a client response settles before a later programmatic response", async () => {
    const channel = createInProcessChannel();
    const router = new InboundCommandRouter(channel.engine, new EngineEventBus());
    let id = "";
    const result = router.requestToolApproval(
        { id: "call", name: "bash", input: {} },
        "approval",
        { timeoutMs: 5_000, onRequestId: (value) => { id = value; } },
    );
    channel.client.send({ type: "ui_response", requestId: id, response: { type: "tool_approval", decision: "deny" } });
    expect((await result).behavior).toBe("deny");
    expect(router.settleToolApproval(id, { behavior: "allow" })).toBe(false);
    await router.stopReceivingCommands();
});

test("@core a standing grant write prevents programmatic settlement", async () => {
    for (const decision of ["allow_similar", "allow_always"] as const) {
        const channel = createInProcessChannel();
        const gate = deferred();
        const started = deferred();
        const write = async () => { started.resolve(); await gate.promise; return undefined; };
        const router = new InboundCommandRouter(channel.engine, new EngineEventBus(), {
            addPermissionGrants: write, addPermissionPreference: write,
        });
        let id = "";
        const result = router.requestToolApproval({ id: "call", name: "bash", input: {} }, "approval", {
            timeoutMs: 5_000, onRequestId: (value) => { id = value; },
            permissionGrants: [{ kind: "action", when: { operation: "git.push" }, scope: "session", lifetime: "session" }],
        });
        channel.client.send({ type: "ui_response", requestId: id, response: { type: "tool_approval", decision } });
        await started.promise;
        expect(router.settleToolApproval(id, { behavior: "deny", reason: "other" })).toBe(false);
        gate.resolve();
        expect((await result).behavior).toBe("allow");
        await router.stopReceivingCommands();
    }
});

test("@core an aborted approval cannot be settled later", async () => {
    const channel = createInProcessChannel();
    const router = new InboundCommandRouter(channel.engine, new EngineEventBus());
    const controller = new AbortController();
    let id = "";
    const result = router.requestToolApproval(
        { id: "call", name: "bash", input: {} },
        "approval",
        { timeoutMs: 5_000, signal: controller.signal, onRequestId: (value) => { id = value; } },
    );
    controller.abort();
    expect((await result).behavior).toBe("deny");
    expect(router.settleToolApproval(id, { behavior: "allow" })).toBe(false);
    await router.stopReceivingCommands();
});
