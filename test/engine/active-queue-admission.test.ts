import { expect, test } from "bun:test";
import { EngineEventBus } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";

test("@core active queue admission joins the active turn", async () => {
    const channel = createInProcessChannel();
    const router = new InboundCommandRouter(channel.engine, new EngineEventBus(), {
        appendQueuedPrompt: async () => {},
        removeQueuedPrompt: async () => {},
    });
    const start = router.startTurn();
    channel.client.send({ type: "prompt", content: "active" });
    await start;
    expect(await router.queueWhileActive({ type: "prompt", content: "later" }, 10)).toBe("queued");
    expect(router.takeHeldPrompts(() => true).map((prompt) => prompt.content)).toEqual(["later"]);
    router.finishTurn();
    await router.stopReceivingCommands();
});

test("@core active queue admission does not wake a completed turn", async () => {
    const channel = createInProcessChannel();
    let resume: (() => void) | undefined;
    const saved = new Map<string, string>();
    const router = new InboundCommandRouter(channel.engine, new EngineEventBus(), {
        appendQueuedPrompt: async (id, prompt) => {
            saved.set(id, prompt.content);
            await new Promise<void>((resolve) => { resume = resolve; });
        },
        removeQueuedPrompt: async (id) => { saved.delete(id); },
    });
    expect(await router.queueWhileActive({ type: "prompt", content: "idle" }, 10)).toBe("idle");
    const start = router.startTurn();
    channel.client.send({ type: "prompt", content: "active" });
    await start;
    const admission = router.queueWhileActive({ type: "prompt", content: "later" }, 10);
    expect(await router.queueWhileActive({ type: "prompt", content: "full" }, 1)).toBe("queue_full");
    router.finishTurn();
    resume!();
    expect(await admission).toBe("idle");
    expect(saved.size).toBe(0);
    await router.stopReceivingCommands();
});
