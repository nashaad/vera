import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { ToolHooks } from "../../src/engine/hooks.ts";
import { TurnMessageInterruptedError } from "../../src/engine/turn-message-slot.ts";
import { readSessionSeed } from "../../src/host/agent-registry/helpers.ts";
import { createWorkerBoundaryServer } from "../../src/host/worker/boundary-server.ts";
import { createJsonPipe } from "../../src/host/worker/pipe.ts";
import { createRemoteHostBoundary } from "../../src/host/worker/remote-boundary.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const toolCall = { id: "call", name: "fixture", input: {} };
const preTool = { type: "pre_tool_use", toolCall, workspace: "/fixture" } as const;
const postTool = {
    type: "post_tool_use", toolCall, workspace: "/fixture", durationMs: 1,
    result: { toolCallId: "call", toolName: "fixture", content: [{ type: "text", text: "original" }], isError: false },
} as const;
const preTurn = {
    type: "pre_turn", workspace: "/fixture", prompt: "work", model: "test", tools: [],
    arrivedDuringTurn: false, spawned: false,
} as const;
const ending = {
    type: "turn_ending", workspace: "/fixture", prompt: "work", reply: "reply", spawned: false, continuations: 0,
} as const;

async function setup(hooks: ToolHooks) {
    const directory = mkdtempSync(join(tmpdir(), "vera-worker-hook-"));
    const store = await SessionStore.create(join(directory, "session.jsonl"), { sessionId: "worker-hooks", cwd: directory });
    const toHost = new PassThrough();
    const toWorker = new PassThrough();
    const requests: Array<{ id?: number; body?: { method?: string; options?: Record<string, unknown> } }> = [];
    const responses: Array<{ id?: number; ok?: unknown; error?: string }> = [];
    let beforeHookDispatch: (() => void) | undefined;
    toHost.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString().trim().split("\n")) {
            if (!line) continue;
            const frame = JSON.parse(line) as { id?: number; body?: { method?: string; options?: Record<string, unknown> } };
            requests.push(frame);
            if (frame.body?.method?.startsWith("hook.") && beforeHookDispatch !== undefined) {
                const call = beforeHookDispatch;
                beforeHookDispatch = undefined;
                call();
            }
        }
    });
    toWorker.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString().trim().split("\n")) if (line) responses.push(JSON.parse(line));
    });
    const hostPipe = createJsonPipe({ input: toHost, output: toWorker }, {
        onRequest: (body) => server.handleRequest(body),
        onNotification: (body) => server.handleNotification(body),
    });
    const server = createWorkerBoundaryServer({ pipe: hostPipe, store, services: { hooks } });
    const workerPipe = createJsonPipe({ input: toWorker, output: toHost }, {
        onNotification: (body) => remote.acceptNotification(body),
    });
    const remote = createRemoteHostBoundary({
        pipe: workerPipe,
        session: await readSessionSeed(store.path),
        offers: { approvalModeRead: false, modelSettings: false, selectedAgent: false },
        capabilities: {
            updateApprovalMode: false, reviewToolCall: false, applyHostToolEffect: false,
            requestMissingSubagentConfiguration: false, applyCommittedToolEffect: false,
            loadContextualContributions: false, checkSkillFile: false, hooks: true,
            reviewLog: false, hasPendingDeliveryTurn: false, selectAgent: false, listSkills: false, invokeSkill: false,
        },
        state: { policy: {} },
        onReplicaDiverged: () => {},
    });
    const workerHooks = remote.boundary.owned.hooks;
    if (workerHooks === undefined) throw new Error("Missing worker hooks");
    return {
        workerHooks, workerPipe, requests, responses,
        beforeNextHookDispatch(call: () => void) { beforeHookDispatch = call; },
        close() {
            workerPipe.close();
            hostPipe.close();
            toHost.destroy();
            toWorker.destroy();
            rmSync(directory, { recursive: true, force: true });
        },
    };
}

function invoke(hooks: ToolHooks, stage: "pre-tool" | "post-tool" | "pre-turn" | "ending", signal: AbortSignal) {
    const options = { timeoutMs: 1_000, signal };
    switch (stage) {
        case "pre-tool": return hooks.runPreToolUse(preTool, options);
        case "post-tool": return hooks.runPostToolUse(postTool, options);
        case "pre-turn": return hooks.runPreTurn(preTurn, options);
        case "ending": return hooks.runTurnEnding(ending, options);
    }
}

test("@core worker hooks survive JSON and old frames without options", async () => {
    const hooks = new ToolHooks();
    const called: string[] = [];
    hooks.registerPreToolUse(() => { called.push("pre-tool"); return { power: "mutate", input: { changed: true } }; });
    hooks.registerPostToolUse(() => { called.push("post-tool"); return { power: "mutate", patch: { isError: true } }; });
    hooks.registerPreTurn(() => { called.push("pre-turn"); return { power: "mutate", context: "extra" }; });
    hooks.registerTurnEnding(() => { called.push("ending"); return { power: "continue", context: "continue" }; });
    const harness = await setup(hooks);
    try {
        const signal = new AbortController().signal;
        const before = await invoke(harness.workerHooks, "pre-tool", signal);
        const after = await invoke(harness.workerHooks, "post-tool", signal);
        const turn = await invoke(harness.workerHooks, "pre-turn", signal);
        const end = await invoke(harness.workerHooks, "ending", signal);
        expect(before).toMatchObject({ toolCall: { input: { changed: true } } });
        expect(after).toMatchObject({ isError: true });
        expect(turn).toMatchObject({ contexts: [{ context: "extra" }] });
        expect(end).toMatchObject({ continuation: { context: "continue" } });
        expect(called).toEqual(["pre-tool", "post-tool", "pre-turn", "ending"]);
        const frames = harness.requests.filter((frame) => frame.body?.method?.startsWith("hook."));
        expect(frames).toHaveLength(4);
        expect(frames.every((frame) => JSON.stringify(frame.body?.options) === '{"timeoutMs":1000}')).toBe(true);
        for (const [method, payload] of [
            ["hook.preToolUse", preTool], ["hook.postToolUse", postTool],
            ["hook.preTurn", preTurn], ["hook.turnEnding", ending],
        ] as const) {
            const reply = await harness.workerPipe.request({ method, payload });
            expect(reply).toBeDefined();
        }
        expect(called).toEqual(["pre-tool", "post-tool", "pre-turn", "ending", "pre-tool", "post-tool", "pre-turn", "ending"]);
        const legacyOptions = { timeoutMs: 1_000, signal: {} };
        await harness.workerPipe.request({ method: "hook.postToolUse", payload: postTool, options: legacyOptions, callId: "reused" });
        await harness.workerPipe.request({ method: "hook.postToolUse", payload: postTool, options: legacyOptions, callId: "reused" });
        expect(called.slice(-2)).toEqual(["post-tool", "post-tool"]);
    } finally {
        harness.close();
    }
});

test("@core worker hook cancellation detaches held hooks and suppresses later hooks", async () => {
    for (const stage of ["pre-tool", "post-tool", "pre-turn", "ending"] as const) {
        const hooks = new ToolHooks();
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        let later = 0;
        const held = async () => { entered.resolve(); await release.promise; return { power: "observe" as const }; };
        const next = () => { later += 1; return { power: "observe" as const }; };
        switch (stage) {
            case "pre-tool": hooks.registerPreToolUse(held); hooks.registerPreToolUse(next); break;
            case "post-tool": hooks.registerPostToolUse(held); hooks.registerPostToolUse(next); break;
            case "pre-turn": hooks.registerPreTurn(held); hooks.registerPreTurn(next); break;
            case "ending": hooks.registerTurnEnding(held); hooks.registerTurnEnding(next); break;
        }
        const harness = await setup(hooks);
        try {
            const controller = new AbortController();
            const interrupted = new TurnMessageInterruptedError();
            const pending = invoke(harness.workerHooks, stage, controller.signal).then(() => undefined, (error: unknown) => error);
            await entered.promise;
            const request = harness.requests.find((frame) => frame.body?.method?.startsWith("hook."));
            controller.abort(interrupted);
            const error = await Promise.race([pending, Bun.sleep(150).then(() => undefined)]);
            expect(error).toBe(interrupted);
            await Bun.sleep(5);
            release.resolve();
            await Bun.sleep(5);
            expect(later).toBe(0);
            const replies = harness.responses.filter((frame) => frame.id === request?.id);
            expect(replies).toHaveLength(1);
            expect(replies[0]?.error).toBeDefined();
            expect(replies[0]?.ok).toBeUndefined();
            expect(harness.requests.some((frame) => frame.body?.method === "call.cancel")).toBe(true);
        } finally {
            release.resolve();
            harness.close();
        }
    }
});

test("@core closing the worker pipe cancels its in-flight hook", async () => {
    const hooks = new ToolHooks();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let later = 0;
    hooks.registerPreTurn(async () => { entered.resolve(); await release.promise; return { power: "observe" }; });
    hooks.registerPreTurn(() => { later += 1; return { power: "observe" }; });
    const harness = await setup(hooks);
    try {
        const pending = invoke(harness.workerHooks, "pre-turn", new AbortController().signal).then(() => undefined, (error: unknown) => error);
        await entered.promise;
        harness.workerPipe.close();
        expect(await pending).toBeInstanceOf(Error);
        await Bun.sleep(10);
        release.resolve();
        await Bun.sleep(5);
        expect(later).toBe(0);
    } finally {
        release.resolve();
        harness.close();
    }
});

test("@core worker hook cancellation before and during dispatch starts no hook", async () => {
    const hooks = new ToolHooks();
    let calls = 0;
    hooks.registerPreTurn(() => { calls += 1; return { power: "observe" }; });
    const harness = await setup(hooks);
    try {
        const already = new AbortController();
        already.abort(new TurnMessageInterruptedError());
        await expect(invoke(harness.workerHooks, "pre-turn", already.signal)).rejects.toBeInstanceOf(TurnMessageInterruptedError);
        expect(harness.requests.some((frame) => frame.body?.method === "hook.preTurn")).toBe(false);
        const racing = new AbortController();
        harness.beforeNextHookDispatch(() => racing.abort(new TurnMessageInterruptedError()));
        const pending = invoke(harness.workerHooks, "pre-turn", racing.signal);
        await expect(pending).rejects.toBeInstanceOf(TurnMessageInterruptedError);
        await Bun.sleep(5);
        expect(calls).toBe(0);
    } finally {
        harness.close();
    }
});
