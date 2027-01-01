import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createJsonlEventLogger, EngineEventBus, modelRequestSnapshotPath, type ModelRequestEvent } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const source = { provider: "faux", api: "scripted", model: "test" };

function assistant(text: string): AssistantMessage {
    return { role: "assistant", content: [{ type: "text", text }], source, usage: emptyUsage(), stopReason: "stop" };
}

function call(id: string): AssistantMessage {
    return {
        role: "assistant", content: [{ type: "tool_call", id, name: "read", input: { path: "chart.txt" } }],
        source, usage: emptyUsage(), stopReason: "tool_use",
    };
}

function freeze(value: unknown, seen = new Set<object>()): void {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    for (const child of Object.values(value)) freeze(child, seen);
    Object.freeze(value);
}

function allFrozen(value: unknown, seen = new Set<object>()): boolean {
    if (value === null || typeof value !== "object" || seen.has(value)) return true;
    seen.add(value);
    return Object.isFrozen(value) && Object.values(value).every((child) => allFrozen(child, seen));
}

test("model request snapshots retain ownership through aging and in-turn compaction", async () => {
    const directory = mkdtempSync(join(process.cwd(), ".snapshot-ownership-"));
    const logPath = join(directory, "events.jsonl");
    const logger = createJsonlEventLogger({ path: logPath, sessionId: "ownership", level: "info", now: () => new Date("2026-01-01T00:00:00.000Z") });
    const events = new EngineEventBus();
    const requests: ModelRequestEvent[] = [];
    const order: string[] = [];
    const freezeErrors: unknown[] = [];
    events.subscribe((event) => {
        if (event.type === "model_request") {
            requests.push(event);
            order.push("request");
            try {
                freeze(event.messages);
                freeze(event.tools);
            } catch (error) {
                freezeErrors.push(error);
            }
        } else if (event.type === "turn_finished") {
            order.push("finished");
        }
    });
    events.subscribe(logger);
    const channel = createInProcessChannel();
    const runtime = new ToolRuntime(directory);
    try {
        writeFileSync(join(directory, "chart.txt"), "buried chest\n");
        const spill = join(directory, "spill.txt");
        const output = "buried chest\n".repeat(300);
        writeFileSync(spill, output);
        const store = await SessionStore.create(join(directory, "session.jsonl"), { sessionId: "ownership", cwd: directory });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "find the chest" }] });
        await store.appendMessage(call("old"));
        await store.appendMessage({ role: "tool_result", toolCallId: "old", toolName: "read", content: [{ type: "text", text: output }], isError: false, toolResultSource: { originalBytes: Buffer.byteLength(output), spillPath: spill } });
        const boundary = await store.appendMessage(assistant("found the chest"));
        let compacted = 0;
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [...store.messages()], store, toolRuntime: runtime,
            inbound: new InboundCommandRouter(channel.engine, events), events, hooks: new ToolHooks(), approvalMode: "auto",
            modelContext: () => store.modelContext({ capacity: 1, ageAfterTurns: 1 }),
            compact: async (_signal, pending = []) => {
                if (pending.length > 0 || compacted > 0) return;
                const stamps = [...store.activeMessageStamps().values()];
                const boundaryIndex = stamps.findIndex((stamp) => stamp.id === boundary.id);
                const firstRetained = stamps[boundaryIndex + 1];
                if (boundaryIndex < 0 || firstRetained === undefined) throw new Error("Missing compaction boundary");
                order.push("compact");
                await store.appendCompaction({ boundaryMessageId: boundary.id, firstRetainedMessageId: firstRetained.id, projection: [assistant("summary of the chest")], measured: { inputTokens: 20, estimated: true } });
                compacted += 1;
            },
        };
        channel.client.send({ type: "prompt", content: "read the chart twice" });
        const result = await runTurn(new FauxAdapter([call("live-1"), call("live-2"), assistant("done")]), "test", state);
        expect(result.stopReason).toBe("stop");
        expect(freezeErrors).toEqual([]);
        expect(requests).toHaveLength(3);
        expect(requests.every((event) => allFrozen(event.messages) && allFrozen(event.tools))).toBe(true);
        expect(JSON.stringify(requests[0]?.messages)).toContain("Digest of older read");
        expect(compacted).toBe(1);
        expect(store.latestCompaction()?.projection).toEqual([assistant("summary of the chest")]);
        expect(JSON.stringify(requests[1]?.messages)).toContain("summary of the chest");
        expect(requests[1]?.messages).toContainEqual(expect.objectContaining({ role: "tool_result", toolCallId: "live-1", isError: false }));
        expect(requests[2]?.messages).toContainEqual(expect.objectContaining({ role: "tool_result", toolCallId: "live-2", isError: false }));
        expect(order).toEqual(["request", "compact", "request", "request", "finished"]);
        const saved = JSON.parse(readFileSync(modelRequestSnapshotPath(logPath), "utf8"));
        expect(saved).toEqual({ timestamp: "2026-01-01T00:00:00.000Z", sessionId: "ownership", ...requests.at(-1) });
        logger.flush();
        const logged = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
        expect(logged.filter((event) => event.type === "model_request" || event.type === "turn_finished").map((event) => event.type))
            .toEqual(["model_request", "model_request", "model_request", "turn_finished"]);
    } finally {
        logger.close();
        await runtime.close();
        rmSync(directory, { recursive: true, force: true });
    }
});
