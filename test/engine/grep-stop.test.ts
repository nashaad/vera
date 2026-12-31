import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";

import { EngineEventBus } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { runRipgrep } from "../../src/tools/grep.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { searchProcessFixture, shellQuote, waitForPid } from "../support/search-process.ts";

function searchCall(id: string, name = "grep"): AssistantMessage {
    return {
        role: "assistant",
        content: [{
            type: "tool_call",
            id,
            name,
            input: { pattern: "crow", path: ".", output_mode: "content" },
        }],
        source: { provider: "faux", api: "scripted", model: "crow" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

test.skipIf(process.platform === "win32")("@core a stopped grep turn finishes and the next search works", async () => {
    const fixture = await searchProcessFixture((pidFile) =>
        `trap '' TERM\nprintf 'captain-crow:1:treasure\\n'\necho $$ > ${shellQuote(pidFile)}\nexec /bin/sleep 20`);
    const path = join(fixture.root, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "crow-search", cwd: fixture.workspace });
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    const inbound = new InboundCommandRouter(channel.engine, events);
    const runtime = new ToolRuntime(fixture.workspace);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [], store, toolRuntime: runtime, inbound, events,
        hooks: new ToolHooks(), approvalMode: "auto", loadOptionalContext: false,
    };
    const adapter = new FauxAdapter([
        searchCall("crow-first"),
        searchCall("crow-next"),
        {
            role: "assistant",
            content: [{ type: "text", text: "The crow found treasure." }],
            source: { provider: "faux", api: "scripted", model: "crow" },
            usage: emptyUsage(),
            stopReason: "stop",
        },
    ]);
    try {
        await writeFile(join(fixture.workspace, "captain.txt"), "crow treasure\n");
        channel.client.send({ type: "prompt", content: "Find the crow" });
        const turn = runTurn(adapter, "crow", state);
        await waitForPid(fixture.pidFile);
        await Bun.sleep(30);
        const started = performance.now();
        channel.client.send({ type: "abort" });
        const aborted = await withDeadline(turn, 2_000);
        expect(performance.now() - started).toBeLessThan(2_000);
        expect(aborted.stopReason).toBe("aborted");

        const firstUpdates = [];
        while (true) {
            const update = await channel.client.receive();
            firstUpdates.push(update);
            if (update.type === "turn_finished") break;
        }
        expect(firstUpdates.some((update) =>
            update.type === "tool_finished" && update.isError === true
            && update.output?.includes("Search stopped")
        )).toBe(true);
        expect(firstUpdates.some((update) =>
            update.type === "turn_finished" && update.outcome === "aborted"
        )).toBe(true);

        if (fixture.originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = fixture.originalPath;
        channel.client.send({ type: "prompt", content: "Search again" });
        const next = await withDeadline(runTurn(adapter, "crow", state), 5_000);
        expect(next.stopReason).toBe("stop");
        const secondUpdates = [];
        while (true) {
            const update = await channel.client.receive();
            secondUpdates.push(update);
            if (update.type === "turn_finished") break;
        }
        expect(secondUpdates.some((update) =>
            update.type === "tool_finished" && update.isError === false
            && update.output?.includes("captain.txt")
        )).toBe(true);
        const reopened = await SessionStore.open(path);
        const results = reopened.messages().filter((message) => message.role === "tool_result");
        expect(results.some((result) => result.isError && result.content[0]?.text.includes("Search stopped"))).toBe(true);
        expect(results.some((result) => !result.isError && result.content[0]?.text.includes("captain.txt"))).toBe(true);
    } finally {
        await fixture.close();
        await inbound.stopReceivingCommands();
        await runtime.close();
    }
});

test.skipIf(process.platform === "win32")("@core a timed out search is visible and the next turn works", async () => {
    const fixture = await searchProcessFixture((pidFile) =>
        `trap '' TERM\nprintf 'captain-crow:1:treasure\\n'\necho $$ > ${shellQuote(pidFile)}\nexec /bin/sleep 20`);
    const path = join(fixture.root, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "crow-timeout", cwd: fixture.workspace });
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    const inbound = new InboundCommandRouter(channel.engine, events);
    const runtime = new ToolRuntime(fixture.workspace);
    const shortSearch: RegisteredTool = {
        permissionInputs: [{ field: "path", kind: "path", verb: "read" }],
        definition: {
            name: "crow_search",
            description: "Search for the crow.",
            inputSchema: {
                type: "object",
                properties: { path: { type: "string" } },
                additionalProperties: true,
            },
        },
        execute(_input, context, signal) {
            return runRipgrep(["rg", "crow", context.workspace], 10, 0, signal, 800);
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [], store, toolRuntime: runtime, inbound, events,
        hooks: new ToolHooks(), approvalMode: "auto", loadOptionalContext: false,
        extensionTools: [shortSearch],
    };
    const answer: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "The crow found treasure." }],
        source: { provider: "faux", api: "scripted", model: "crow" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const adapter = new FauxAdapter([
        searchCall("crow-timed", "crow_search"), answer,
        searchCall("crow-next"), answer,
    ]);
    try {
        await writeFile(join(fixture.workspace, "captain.txt"), "crow treasure\n");
        channel.client.send({ type: "prompt", content: "Find the crow" });
        const first = await withDeadline(runTurn(adapter, "crow", state), 4_000);
        expect(first.stopReason).toBe("stop");
        const updates = [];
        while (true) {
            const update = await channel.client.receive();
            updates.push(update);
            if (update.type === "turn_finished") break;
        }
        expect(updates.some((update) =>
            update.type === "tool_finished" && update.isError === false
            && update.output?.includes("60 second limit")
            && update.output.includes("results are partial")
            && update.output.includes("captain-crow:1:treasure")
        )).toBe(true);

        if (fixture.originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = fixture.originalPath;
        channel.client.send({ type: "prompt", content: "Search again" });
        const next = await withDeadline(runTurn(adapter, "crow", state), 4_000);
        expect(next.stopReason).toBe("stop");
        const nextUpdates = [];
        while (true) {
            const update = await channel.client.receive();
            nextUpdates.push(update);
            if (update.type === "turn_finished") break;
        }
        expect(nextUpdates.some((update) =>
            update.type === "tool_finished" && update.isError === false
            && update.output?.includes("captain.txt")
        )).toBe(true);
        const reopened = await SessionStore.open(path);
        const results = reopened.messages().filter((message) => message.role === "tool_result");
        expect(results.some((result) => result.content[0]?.text.includes("60 second limit"))).toBe(true);
        expect(results.some((result) => result.content[0]?.text.includes("captain.txt"))).toBe(true);
    } finally {
        await fixture.close();
        await inbound.stopReceivingCommands();
        await runtime.close();
    }
});

async function withDeadline<T>(pending: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            pending,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error("Turn did not finish in time")), ms);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}
