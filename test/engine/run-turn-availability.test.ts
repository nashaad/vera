import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { EngineEventBus } from "../../src/engine/events.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";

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

test("@core a tool removed by availability is refused before the handler runs", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-unavailable-tool-"));
    try {
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        events.subscribe(createProtocolEncoder(channel.engine));
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [],
            store: new InMemorySessionStore(),
            toolRuntime: new ToolRuntime(workspace),
            inbound: new InboundCommandRouter(channel.engine, events),
            events,
            hooks: new ToolHooks(),
            approvalMode: "full_access",
            unavailableTools: new Set(["write"]),
        };
        const faux = new FauxAdapter([
            toolResponse("hidden-write", "write", {
                path: "should-not-exist.txt",
                content: "no",
            }),
            assistantText("done"),
        ]);

        channel.client.send({ type: "prompt", content: "write the file" });
        const turn = runTurn(faux, "test", state);
        while ((await channel.client.receive()).type !== "turn_finished") {
            // Drain the visible lifecycle through completion.
        }
        await turn;

        expect(existsSync(join(workspace, "should-not-exist.txt"))).toBe(false);
        const results = state.messages.filter((message) => message.role === "tool_result");
        expect(results).toHaveLength(1);
        const result = results[0];
        if (result?.role !== "tool_result") {
            throw new Error("Expected a tool result");
        }
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain(
            "not available in this session",
        );
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});
