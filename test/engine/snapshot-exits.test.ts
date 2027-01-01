import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { join } from "node:path";

import { createJsonlEventLogger, EngineEventBus, modelRequestSnapshotPath } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter } from "../../src/model/types.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";

const source = { provider: "faux", api: "scripted", model: "test" };
const reply: AssistantMessage = {
    role: "assistant", content: [{ type: "text", text: "ahoy" }],
    source, usage: emptyUsage(), stopReason: "stop",
};
const readCall: AssistantMessage = {
    role: "assistant",
    content: [{ type: "tool_call", id: "read-1", name: "read", input: { path: "chart.txt" } }],
    source, usage: emptyUsage(), stopReason: "tool_use",
};

async function fixture(run: (f: {
    state: RunTurnState;
    channel: ReturnType<typeof createInProcessChannel>;
    events: EngineEventBus;
    hooks: ToolHooks;
    snapshot: string;
    writes: () => number;
}) => Promise<void>, enforceWindow?: RunTurnState["enforceWindow"]): Promise<void> {
    const directory = mkdtempSync(join(process.cwd(), ".snapshot-exits-"));
    const snapshot = modelRequestSnapshotPath(join(directory, "events.jsonl"));
    const renames = spyOn(fs, "renameSync");
    const writes = (): number => renames.mock.calls.filter(([, to]) => to === snapshot).length;
    const logger = createJsonlEventLogger({ path: join(directory, "events.jsonl"), sessionId: "snapshot-exits", level: "info" });
    const events = new EngineEventBus();
    events.subscribe(logger);
    const channel = createInProcessChannel();
    const hooks = new ToolHooks();
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [], store: new InMemorySessionStore(), toolRuntime: new ToolRuntime(directory),
        inbound: new InboundCommandRouter(channel.engine, events), events, hooks,
        approvalMode: "auto", enforceWindow,
    };
    writeFileSync(join(directory, "chart.txt"), "treasure\n");
    try {
        await run({ state, channel, events, hooks, snapshot, writes });
    } finally {
        logger.close();
        renames.mockRestore();
        await state.toolRuntime.close();
        rmSync(directory, { recursive: true, force: true });
    }
}

function prompt(channel: ReturnType<typeof createInProcessChannel>): void {
    channel.client.send({ type: "prompt", content: "read the chart" });
}

function checkSnapshot(path: string): void {
    const saved = JSON.parse(readFileSync(path, "utf8"));
    expect(saved.type).toBe("model_request");
    expect(saved.model).toBe("test");
}

test("snapshot abort after request", async () => {
    await fixture(async ({ state, channel, events, snapshot, writes }) => {
        const faux = new FauxAdapter([reply], { delayMs: 20 });
        const adapter: ModelAdapter = { stream(request) {
            expect(events.currentModelRequest()).toBeDefined();
            expect(existsSync(snapshot)).toBe(false);
            channel.client.send({ type: "abort" });
            return faux.stream(request);
        } };
        prompt(channel);
        expect((await runTurn(adapter, "test", state)).stopReason).toBe("aborted");
        checkSnapshot(snapshot);
        expect(writes()).toBe(1);
        expect(events.currentModelRequest()).toBeUndefined();
    });
});

test("snapshot provider error after request", async () => {
    await fixture(async ({ state, channel, events, snapshot, writes }) => {
        const faux = new FauxAdapter([]);
        const adapter: ModelAdapter = { stream(request) {
            expect(events.currentModelRequest()).toBeDefined();
            expect(existsSync(snapshot)).toBe(false);
            return faux.stream(request);
        } };
        prompt(channel);
        expect((await runTurn(adapter, "test", state)).stopReason).toBe("error");
        checkSnapshot(snapshot);
        expect(writes()).toBe(1);
        expect(events.currentModelRequest()).toBeUndefined();
    });
});

test("snapshot hook blocked without request", async () => {
    await fixture(async ({ state, channel, events, hooks, snapshot, writes }) => {
        hooks.registerPreTurn(() => ({ power: "block", reason: "no sailing" }));
        prompt(channel);
        expect((await runTurn(new FauxAdapter([]), "test", state)).stopReason).toBe("error");
        expect(existsSync(snapshot)).toBe(false);
        expect(writes()).toBe(0);
        expect(events.currentModelRequest()).toBeUndefined();
    });
});

test("snapshot hook blocked after previous turn", async () => {
    await fixture(async ({ state, channel, events, hooks, snapshot, writes }) => {
        prompt(channel);
        expect((await runTurn(new FauxAdapter([reply]), "test", state)).stopReason).toBe("stop");
        checkSnapshot(snapshot);
        const inode = statSync(snapshot).ino;
        hooks.registerPreTurn(() => ({ power: "block", reason: "no sailing" }));
        prompt(channel);
        expect((await runTurn(new FauxAdapter([]), "test", state)).stopReason).toBe("error");
        expect(statSync(snapshot).ino).toBe(inode);
        expect(writes()).toBe(1);
        expect(events.currentModelRequest()).toBeUndefined();
    });
});

test("snapshot hook blocked after a request in the same turn", async () => {
    await fixture(async ({ state, channel, events, hooks, snapshot, writes }) => {
        hooks.registerPreTurn((payload) => payload.prompt === "scuttle"
            ? { power: "block", reason: "no scuttling" }
            : { power: "observe" });
        hooks.registerPreToolUse(() => ({ power: "block", reason: "not needed" }));
        const faux = new FauxAdapter([readCall]);
        const adapter: ModelAdapter = { stream(request) {
            expect(existsSync(snapshot)).toBe(false);
            channel.client.send({ type: "prompt", content: "scuttle" });
            return faux.stream(request);
        } };
        prompt(channel);
        const result = await runTurn(adapter, "test", state);
        expect(result.stopReason).toBe("error");
        expect(result.errorMessage).toContain("no scuttling");
        checkSnapshot(snapshot);
        expect(writes()).toBe(1);
        expect(events.currentModelRequest()).toBeUndefined();
    });
});

for (const outcome of ["failed", "cancelled"] as const) {
    for (const priorRequest of [false, true]) {
        test(`snapshot window ${outcome} ${priorRequest ? "after request" : "without request"}`, async () => {
            let checks = 0;
            await fixture(async ({ state, channel, events, snapshot, writes }) => {
                const faux = new FauxAdapter([readCall]);
                const adapter: ModelAdapter = { stream(request) {
                    expect(events.currentModelRequest()).toBeDefined();
                    expect(existsSync(snapshot)).toBe(false);
                    return faux.stream(request);
                } };
                prompt(channel);
                const result = await runTurn(adapter, "test", state);
                expect(result.stopReason).toBe(outcome === "failed" ? "error" : "aborted");
                expect(checks).toBe(priorRequest ? 2 : 1);
                if (priorRequest) checkSnapshot(snapshot);
                else expect(existsSync(snapshot)).toBe(false);
                expect(writes()).toBe(priorRequest ? 1 : 0);
                expect(events.currentModelRequest()).toBeUndefined();
            }, async () => {
                checks += 1;
                if (priorRequest && checks === 1) return undefined;
                return outcome === "failed"
                    ? { outcome: "failed", message: "chart too large" }
                    : { outcome: "cancelled" };
            });
        });
    }
}
