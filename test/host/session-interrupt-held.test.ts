import { expect, test } from "bun:test";

import { EngineEventBus } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { setTurnMessageAnchorRecorder, turnStepSignal } from "../../src/engine/turn-message-slot.ts";
import { sessionEndpoint } from "../../src/host/session-host/endpoint.ts";
import type { SessionHost } from "../../src/host/session-host/types.ts";

test("@core a held resident accepts interruption but refuses an ordinary wrap-up", async () => {
    const channel = createInProcessChannel();
    const router = new InboundCommandRouter(channel.engine, new EngineEventBus());
    setTurnMessageAnchorRecorder(router, async () => {});
    const waiting = router.startTurn();
    channel.client.send({ type: "prompt", content: "work" });
    await waiting;
    const host = {
        registry: { agents: new Map([["held", { inbound: router, blockHeld: () => true }]]) },
    } as unknown as SessionHost;
    const endpoint = sessionEndpoint(host);
    expect(await endpoint.offerWrapUp("held", "Close", "Interrupted")).toBe(false);
    expect(await endpoint.interruptWrapUp("held", "Close", "Interrupted", Date.now() + 100)).toBe(true);
    expect(turnStepSignal(router).aborted).toBe(true);
    router.finishTurn("aborted");
});
