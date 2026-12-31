import { expect, test } from "bun:test";

import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { EngineEventBus } from "../../src/engine/events.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";

test("unknown arguments on an effect tool are noted on the resolved result", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        enabledToolEffects: ["agent_roster"],
        applyToolEffect: async () => ({
            kind: "output",
            output: JSON.stringify({ participants: [] }),
            isError: false,
        }),
    };

    channel.client.send({ type: "prompt", content: "list peers" });
    const turn = runTurn(new FauxAdapter([
        toolResponse("call-roster", "agent_roster", { details: true, extra: 1 }),
        assistantText("done"),
    ]), "test", state);
    while (true) {
        const update = await channel.client.receive();
        if (update.type === "turn_finished") break;
    }
    await turn;

    const result = state.messages.find((message) => message.role === "tool_result");
    expect(result?.content).toEqual([{
        type: "text",
        text: '{"participants":[]}\nIgnored unknown argument: extra. '
            + "agent_roster accepts: details",
    }]);
});

function toolResponse(
    id: string,
    name: string,
    input: Readonly<Record<string, unknown>>,
): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "tool_call", id, name, input }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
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
