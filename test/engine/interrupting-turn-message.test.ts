import { expect, test } from "bun:test";

import { EngineEventBus } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import {
    hasInterruptingTurnMessage,
    offerInterruptingTurnMessage,
    offerTurnMessage,
    setTurnMessageAnchorRecorder,
    takeInterruptingTurnMessage,
    takeTurnMessage,
    turnStepSignal,
    TurnMessageInterruptedError,
} from "../../src/engine/turn-message-slot.ts";

async function activeRouter() {
    const channel = createInProcessChannel();
    const router = new InboundCommandRouter(channel.engine, new EngineEventBus());
    setTurnMessageAnchorRecorder(router, async () => {});
    const pending = router.startTurn();
    channel.client.send({ type: "prompt", content: "work" });
    const turn = await pending;
    return { channel, router, turn };
}

test("@core an interrupting message ends the step and permits one separate continuation", async () => {
    const { router, turn } = await activeRouter();
    const step = turnStepSignal(router);
    const ordinary = { text: "ordinary", transcript: "ordinary note" };
    const interruption = { text: "finish", transcript: "work stopped" };
    expect(offerTurnMessage(router, ordinary)).toBe(true);
    expect(offerInterruptingTurnMessage(router, interruption, Date.now() + 5_000)).toBe(true);
    expect(step.aborted).toBe(true);
    expect(step.reason).toBeInstanceOf(TurnMessageInterruptedError);
    expect(turn.signal.aborted).toBe(false);
    expect(takeTurnMessage(router)).toBeUndefined();
    expect(hasInterruptingTurnMessage(router)).toBe(true);
    const offered = takeInterruptingTurnMessage(router);
    expect(offered?.message).toEqual(interruption);
    expect(offered?.signal.aborted).toBe(false);
    expect(takeInterruptingTurnMessage(router)).toBeUndefined();
    expect(offerInterruptingTurnMessage(router, interruption, Date.now() + 5_000)).toBe(false);
    expect(offerTurnMessage(router, ordinary)).toBe(false);
    router.finishTurn("aborted");
    expect(offerInterruptingTurnMessage(router, interruption, Date.now() + 5_000)).toBe(false);
});

test("@core an interrupting continuation has an absolute deadline", async () => {
    const { router } = await activeRouter();
    expect(offerInterruptingTurnMessage(router, { text: "close", transcript: "stopped" }, Date.now() - 1)).toBe(true);
    const offered = takeInterruptingTurnMessage(router);
    expect(offered?.signal.aborted).toBe(true);
    expect(offered?.signal.reason.message).toBe("Closing deadline expired");
    router.finishTurn("aborted");
});

test("@core the continuation deadline cancels an active continuation", async () => {
    const { router } = await activeRouter();
    expect(offerInterruptingTurnMessage(router, { text: "close", transcript: "stopped" }, Date.now() + 25)).toBe(true);
    const offered = takeInterruptingTurnMessage(router);
    if (offered === undefined) throw new Error("Expected an interrupting message");
    await new Promise<void>((resolve) => {
        if (offered.signal.aborted) resolve();
        else offered.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    expect(offered.signal.reason.message).toBe("Closing deadline expired");
    router.finishTurn("aborted");
});

test("@core a hard abort cancels an interrupting continuation", async () => {
    const { channel, router, turn } = await activeRouter();
    expect(offerInterruptingTurnMessage(router, { text: "close", transcript: "stopped" }, Date.now() + 5_000)).toBe(true);
    const offered = takeInterruptingTurnMessage(router);
    const aborted = new Promise<void>((resolve) => turn.signal.addEventListener("abort", () => resolve(), { once: true }));
    channel.client.send({ type: "abort" });
    await aborted;
    expect(offered?.signal.aborted).toBe(true);
    router.finishTurn("aborted");
});

test("@core interruption without a durable recorder stops work without a closing reply", async () => {
    const channel = createInProcessChannel();
    const router = new InboundCommandRouter(channel.engine, new EngineEventBus());
    const waiting = router.startTurn();
    channel.client.send({ type: "prompt", content: "work" });
    const turn = await waiting;
    expect(offerInterruptingTurnMessage(router, { text: "close", transcript: "stopped" }, Date.now() + 5_000)).toBe(true);
    expect(turnStepSignal(router).aborted).toBe(true);
    expect(turnStepSignal(router).reason).toBeInstanceOf(TurnMessageInterruptedError);
    expect(turn.signal.aborted).toBe(false);
    expect(hasInterruptingTurnMessage(router)).toBe(true);
    expect(takeInterruptingTurnMessage(router)).toBeUndefined();
    expect(hasInterruptingTurnMessage(router)).toBe(false);
    router.finishTurn("aborted");
});
