import { expect, test } from "bun:test";

import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { parseClientCommand } from "../../src/engine/protocol.ts";

function setup() {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const observed: EngineEvent[] = [];
    events.subscribe((event) => observed.push(event));
    return { channel, observed, router: new InboundCommandRouter(channel.engine, events) };
}

function notices(events: EngineEvent[]) {
    return events.filter((event) => event.type === "notice" || event.type === "abort_requested");
}

test("@core conditional release with no held prompt does not interrupt or notify", async () => {
    const { channel, observed, router } = setup();
    const starting = router.startTurn();
    channel.client.send({ type: "prompt", content: "active" });
    const active = await starting;
    channel.client.send({ type: "release_queued_prompts", mode: "all", ifHeld: true });
    await Bun.sleep(0);
    expect(active.signal.aborted).toBe(false);
    expect(notices(observed)).toEqual([]);
    router.finishTurn();
    await router.stopReceivingCommands();
});

test("conditional release leaves a running turn alone and releases one held prompt", async () => {
    const { channel, observed, router } = setup();
    const starting = router.startTurn();
    channel.client.send({ type: "prompt", content: "active" });
    const active = await starting;
    channel.client.send({ type: "prompt", content: "one" });
    channel.client.send({ type: "prompt", content: "two" });
    channel.client.send({ type: "release_queued_prompts", mode: "one", ifHeld: true });
    await Bun.sleep(0);
    expect(active.signal.aborted).toBe(false);
    expect(notices(observed)).toEqual([]);
    router.finishTurn();
    const one = await router.startTurn();
    expect(one.prompt.content).toBe("one");
    expect(one.additionalPrompts).toBeUndefined();
    router.finishTurn();
    const two = await router.startTurn();
    expect(two.prompt.content).toBe("two");
    router.finishTurn();
    await router.stopReceivingCommands();
});

test("@core conditional release resumes held prompts in FIFO order after an aborted turn", async () => {
    const { channel, observed, router } = setup();
    const starting = router.startTurn();
    channel.client.send({ type: "prompt", content: "active" });
    const active = await starting;
    channel.client.send({ type: "prompt", content: "one" });
    channel.client.send({ type: "prompt", content: "two" });
    channel.client.send({ type: "abort" });
    await Bun.sleep(0);
    expect(active.signal.aborted).toBe(true);
    const before = notices(observed).length;
    channel.client.send({ type: "release_queued_prompts", mode: "all", ifHeld: true });
    channel.client.send({ type: "prompt", content: "follow-up" });
    await Bun.sleep(0);
    expect(notices(observed)).toHaveLength(before);
    router.finishTurn();
    const resumed = await router.startTurn();
    expect(resumed.prompt.content).toBe("one");
    expect(resumed.additionalPrompts?.map((prompt) => prompt.content)).toEqual(["two"]);
    expect(resumed.signal.aborted).toBe(false);
    router.finishTurn();
    const followUp = await router.startTurn();
    expect(followUp.prompt.content).toBe("follow-up");
    router.finishTurn();
    await router.stopReceivingCommands();
});

test("@core conditional release does not replace an ongoing release or abort its turn", async () => {
    const { channel, observed, router } = setup();
    const starting = router.startTurn();
    channel.client.send({ type: "prompt", content: "active" });
    const active = await starting;
    channel.client.send({ type: "prompt", content: "one" });
    channel.client.send({ type: "prompt", content: "two" });
    channel.client.send({ type: "release_queued_prompts", mode: "one" });
    await Bun.sleep(0);
    expect(active.signal.aborted).toBe(true);
    router.finishTurn();
    const one = await router.startTurn();
    const before = notices(observed).length;
    channel.client.send({ type: "release_queued_prompts", mode: "all", ifHeld: true });
    await Bun.sleep(0);
    expect(one.signal.aborted).toBe(false);
    expect(notices(observed)).toHaveLength(before);
    router.finishTurn();
    const two = await router.startTurn();
    expect(two.prompt.content).toBe("two");
    router.finishTurn();
    await router.stopReceivingCommands();
});

test("conditional release preserves protocol options and rejects invalid values", () => {
    for (const ifHeld of [true, false]) {
        expect(parseClientCommand({ type: "release_queued_prompts", mode: "all", ifHeld }))
            .toEqual({ type: "release_queued_prompts", mode: "all", ifHeld });
    }
    expect(parseClientCommand({ type: "release_queued_prompts", mode: "one" }))
        .toEqual({ type: "release_queued_prompts", mode: "one" });
    expect(parseClientCommand({ type: "release_queued_prompts", mode: "one", ifHeld: "true" }))
        .toBeUndefined();
});

test("default release still emits an empty notice and steers an active turn", async () => {
    const { channel, observed, router } = setup();
    const starting = router.startTurn();
    channel.client.send({ type: "prompt", content: "active" });
    const active = await starting;
    channel.client.send({ type: "release_queued_prompts", mode: "all" });
    await Bun.sleep(0);
    expect(notices(observed)).toContainEqual({ type: "notice", key: "queue_release_empty", count: 1 });
    channel.client.send({ type: "prompt", content: "held" });
    channel.client.send({ type: "release_queued_prompts", mode: "all", ifHeld: false });
    await Bun.sleep(0);
    expect(active.signal.aborted).toBe(true);
    router.finishTurn();
    const next = await router.startTurn();
    expect(next.prompt.content).toBe("held");
    router.finishTurn();
    await router.stopReceivingCommands();
});
