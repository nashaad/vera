import { expect, test } from "bun:test";

import { EngineEventBus } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter, type InboundTurn } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { createProtocolEncoder, parseClientCommand, projectTranscript, type AgentUpdateSender } from "../../src/engine/protocol.ts";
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

test("@core a thread brief marks the committed message and the client updates, and stays out of requests", async () => {
    const { channel, state, requests, adapter } = setup();
    channel.client.send({
        type: "prompt",
        content: "Do the work.\nProject description: /home/crow/description.md",
        sourceAgentId: "coordinator-1",
        brief: { descriptionPath: "/home/crow/description.md" },
    });
    const updates = await runOneTurn(channel, state, adapter);

    expect(state.messages.filter((message) => message.role === "user")).toEqual([{
        role: "user",
        content: [{ type: "text", text: "Do the work.\nProject description: /home/crow/description.md" }],
        sourceAgentId: "coordinator-1",
        brief: { descriptionPath: "/home/crow/description.md" },
    }]);
    const sent = requests[0]?.messages.filter((message) => message.role === "user") ?? [];
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("brief");
    expect(sent[0]).not.toHaveProperty("sourceAgentId");
    expect(sent[0]).toMatchObject({
        content: [{ type: "text", text: "Do the work.\nProject description: /home/crow/description.md" }],
    });
    expect(updates.filter((update) => update.type === "user_prompt")).toMatchObject([
        { type: "user_prompt", brief: { descriptionPath: "/home/crow/description.md" } },
    ]);
    expect(projectTranscript(state.messages)[0]).toEqual({
        kind: "user",
        text: "Do the work.\nProject description: /home/crow/description.md",
        brief: { descriptionPath: "/home/crow/description.md" },
    });
});

test("@core a prompt without a brief projects without one", async () => {
    const { channel, state, adapter } = setup();
    channel.client.send({ type: "prompt", content: "Check the sails.", sourceAgentId: "coordinator-1" });
    const updates = await runOneTurn(channel, state, adapter);

    expect(updates.find((update) => update.type === "user_prompt")).not.toHaveProperty("brief");
    expect(projectTranscript(state.messages)[0]).toEqual({ kind: "user", text: "Check the sails." });
});

test("@core a client command cannot set a brief", () => {
    expect(parseClientCommand({
        type: "prompt",
        content: "Hello",
        brief: { descriptionPath: "/etc/passwd" },
    })).toEqual({ type: "prompt", content: "Hello" });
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
        turnRole: "lead",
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
