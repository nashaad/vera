import { expect, test } from "bun:test";

import { EngineEventBus } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";

test("@core a stop ends a turn that is still resolving its skill", async () => {
    const channel = createInProcessChannel();
    let allow!: () => void;
    const allowed = new Promise<void>((resolve) => { allow = resolve; });
    const router = new InboundCommandRouter(channel.engine, new EngineEventBus(), {
        invokeSkill: async () => {
            await allowed;
            return { allowed: true };
        },
    });
    const starting = router.startTurn();
    channel.client.send({ type: "invoke_skill", requestId: "one", name: "chart", argumentsText: "" });
    await Bun.sleep(0);

    expect(router.abortRunningTurn()).toBe(true);
    expect(router.abortRunningTurn()).toBe(false);
    allow();
    const turn = await starting;

    expect(turn.signal.aborted).toBe(true);
    router.finishTurn("aborted");
    expect(router.abortRunningTurn()).toBe(false);
    await router.stopReceivingCommands();
});

test("@core a stop finds no turn while an agent switch is being applied", async () => {
    const channel = createInProcessChannel();
    let apply!: () => void;
    const applied = new Promise<void>((resolve) => { apply = resolve; });
    const router = new InboundCommandRouter(channel.engine, new EngineEventBus(), {
        selectAgent: async () => {
            await applied;
            return undefined;
        },
    });
    const starting = router.startTurn();
    channel.client.send({ type: "select_agent", requestId: "sel", name: "other" });
    await Bun.sleep(0);

    expect(router.abortRunningTurn()).toBe(false);
    apply();
    channel.client.send({ type: "prompt", content: "next" });
    const turn = await starting;

    expect(turn.signal.aborted).toBe(false);
    router.finishTurn();
    await router.stopReceivingCommands();
});
