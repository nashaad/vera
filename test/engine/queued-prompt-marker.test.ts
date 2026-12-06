import { expect, test } from "bun:test";

import { EngineEventBus, type EngineEvent } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";

test("@core a queued forwarded-only prompt drops its marker before the queue state", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const observed: EngineEvent[] = [];
    events.subscribe((event) => observed.push(event));
    const appended: {
        readonly content: string;
        readonly forwarded?: { readonly content: string; readonly from: string };
        readonly sourceAgentId?: string;
    }[] = [];
    const router = new InboundCommandRouter(channel.engine, events, {
        appendQueuedPrompt: async (_id, prompt) => {
            appended.push(prompt);
        },
    });

    const active = router.startTurn();
    channel.client.send({ type: "prompt", content: "active" });
    await active;
    channel.client.send({
        type: "prompt",
        content: "",
        forwarded: { content: "the person's words", from: "source-a" },
        sourceAgentId: "agent-1",
    });
    await Bun.sleep(0);

    expect(appended).toMatchObject([{
        content: "",
        forwarded: { content: "the person's words", from: "source-a" },
    }]);
    expect(appended[0]).not.toHaveProperty("sourceAgentId");
    const queued = observed.flatMap((event) =>
        event.type === "prompt_queue_changed" ? [event.queue.prompts] : []
    ).at(-1);
    expect(queued).toEqual([{
        content: "",
        forwarded: { content: "the person's words", from: "source-a" },
        state: "held",
    }]);

    channel.client.send({ type: "withdraw_queued_prompt", requestId: "r1" });
    await Bun.sleep(0);
    expect(observed.filter((event) => event.type === "prompt_withdrawn")).toEqual([{
        type: "prompt_withdrawn",
        requestId: "r1",
        content: "",
        forwarded: { content: "the person's words", from: "source-a" },
    }]);
});
