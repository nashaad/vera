import { expect, test } from "bun:test";

import { EngineEventBus } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { createProtocolEncoder, type AgentUpdateSender } from "../../src/engine/protocol.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelRequest,
} from "../../src/model/types.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";

test("@core forwarded words commit as a marked user message before the prompt", async () => {
    const { channel, state, requests, adapter } = setup();
    channel.client.send({
        type: "prompt",
        content: "Carry on with the thread.",
        forwarded: { content: "The person's exact words.", from: "project_chat" },
    });
    const updates = await runOneTurn(channel, state, adapter);

    expect(state.messages.filter((message) => message.role === "user")).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "The person's exact words." }],
            forwardedFrom: "project_chat",
        },
        {
            role: "user",
            content: [{ type: "text", text: "Carry on with the thread." }],
        },
    ]);
    expect(requests[0]?.messages.filter((message) => message.role === "user")).toMatchObject([
        { content: [{ type: "text", text: "The person's exact words." }] },
        { content: [{ type: "text", text: "Carry on with the thread." }] },
    ]);
    expect(requests[0]?.messages[0]).not.toHaveProperty("forwardedFrom");
    expect(updates.filter((update) => update.type === "user_prompt")).toMatchObject([
        { type: "user_prompt", content: "The person's exact words.", forwarded_from: "project_chat" },
        { type: "user_prompt", content: "Carry on with the thread." },
    ]);
});

test("@core an empty prompt sends only the forwarded words, marked", async () => {
    const { channel, state, requests, adapter } = setup();
    channel.client.send({
        type: "prompt",
        content: "",
        forwarded: { content: "Only these words.", from: "project_chat" },
    });
    const updates = await runOneTurn(channel, state, adapter);

    expect(state.messages.filter((message) => message.role === "user")).toEqual([{
        role: "user",
        content: [{ type: "text", text: "Only these words." }],
        forwardedFrom: "project_chat",
    }]);
    expect(requests[0]?.messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(updates.filter((update) => update.type === "user_prompt")).toMatchObject([
        { type: "user_prompt", content: "Only these words.", forwarded_from: "project_chat" },
    ]);
});

function setup(): {
    readonly channel: ReturnType<typeof createInProcessChannel>;
    readonly state: RunTurnState;
    readonly requests: ModelRequest[];
    readonly adapter: ModelAdapter;
} {
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([assistantText("done")]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine as AgentUpdateSender));
    const state: RunTurnState = {
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime("/work/vera"),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };
    return { channel, state, requests, adapter };
}

async function runOneTurn(
    channel: ReturnType<typeof createInProcessChannel>,
    state: RunTurnState,
    adapter: ModelAdapter,
): Promise<readonly { readonly type: string }[]> {
    const turn = runTurn(adapter, "test", state);
    const updates: { readonly type: string }[] = [];
    while (true) {
        const update = await channel.client.receive();
        updates.push(update);
        if (update.type === "turn_finished") break;
    }
    await turn;
    return updates;
}

function assistantText(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}
