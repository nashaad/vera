import { expect, test } from "bun:test";
import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";

type Closed = Extract<EngineEvent, { type: "ui_request_closed" }>;

function setup() {
    const events = new EngineEventBus();
    const channel = createInProcessChannel();
    const router = new InboundCommandRouter(channel.engine, events);
    const closed: Closed[] = [];
    const requests: Array<Extract<EngineEvent, { type: "ui_request" }>> = [];
    events.subscribe((event) => {
        if (event.type === "ui_request_closed") closed.push(event);
        if (event.type === "ui_request") requests.push(event);
    });
    return { router, closed, requests };
}

const tool = { id: "call", name: "bash", input: { command: "printf crow" } };

test("@core a timed out approval carries the timeout cause", async () => {
    const { router, closed } = setup();
    const result = await router.requestToolApproval(tool, "approval", { timeoutMs: 10 });
    expect(result).toMatchObject({ behavior: "deny", cause: "timeout" });
    expect(closed).toHaveLength(1);
    expect(closed[0]?.cause).toBe("timeout");
});

test("@core an aborted approval carries the cancelled cause", async () => {
    const { router, closed } = setup();
    const abort = new AbortController();
    const pending = router.requestToolApproval(tool, "approval", { timeoutMs: 5_000, signal: abort.signal });
    abort.abort();
    expect(await pending).toMatchObject({ behavior: "deny", cause: "cancelled" });
    expect(closed[0]?.cause).toBe("cancelled");
});

test("@core a person's allow or deny carries no cause", async () => {
    for (const behavior of ["allow", "deny"] as const) {
        const { router, closed, requests } = setup();
        const pending = router.requestToolApproval(tool, "approval", { timeoutMs: 5_000 });
        expect(requests).toHaveLength(1);
        const requestId = requests[0]!.requestId;
        const response = behavior === "allow" ? { behavior: "allow" as const } : { behavior: "deny" as const, reason: "no" };
        expect(router.settleToolApproval(requestId, response)).toBe(true);
        expect((await pending).behavior).toBe(behavior);
        expect(closed).toHaveLength(1);
        expect(closed[0]?.cause).toBeUndefined();
    }
});

test("@core an approval with no client is refused at once with the no_client cause", async () => {
    const { router, closed, requests } = setup();
    await router.stopReceivingCommands();
    const result = await router.requestToolApproval(tool, "approval", { timeoutMs: 5_000 });
    expect(result).toEqual({
        behavior: "deny",
        reason: "No client is available to approve this tool.",
        cause: "no_client",
    });
    expect(requests).toHaveLength(0);
    expect(closed).toHaveLength(0);
});
