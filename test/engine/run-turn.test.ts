import { afterAll, expect, spyOn, test } from "bun:test";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import {
    withoutCallDuration,
    withoutSessionUsage,
} from "../support/wire-usage.ts";
import { projectTranscript } from "../../src/engine/protocol.ts";
import type { EffortPool } from "../../src/model/effort-pool.ts";
import {
    EngineEventBus,
    createJsonlEventLogger,
    type EngineEvent,
} from "../../src/engine/events.ts";
import {
    createProtocolEncoder,
    type AgentUpdate,
    type AgentUpdateSender,
} from "../../src/engine/protocol.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelMessage,
    type ModelRequest,
    type ModelReasoningEffort,
} from "../../src/model/types.ts";
import {
    createInProcessChannel,
    type InProcessChannel,
} from "../../src/engine/message-channel.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import {
    offerTurnMessage,
    setTurnMessageAnchorRecorder,
} from "../../src/engine/turn-message-slot.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import {
    ProviderFailureError,
    type ProviderFailure,
} from "../../src/model/provider-failure.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import {
    DEFAULT_MODEL_MAX_TOKENS,
    ESCALATED_MODEL_MAX_TOKENS,
    LENGTH_CONTINUATION_PROMPT,
} from "../../src/engine/recovery.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { createOpenAICodexAdapter } from "../../src/providers/openai-codex.ts";
import { createCustomOpenAIAdapter } from "../../src/providers/custom-openai.ts";
import { createModelFailureRecorder } from "../../src/engine/model-failure-recorder.ts";
import { ModelFailureLedger, readModelFailures } from "../../src/store/model-failures.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { historyPageFromStore } from "../../src/host/history-page.ts";
import type {
    SessionMessageStore,
    StoredMessage,
} from "../../src/store/session-store.ts";
import type { ApprovalMode } from "../../src/engine/permissions.ts";
import { disabledContributionsForProfile } from "../../src/startup-profile.ts";
import type { TurnEndingHookPayload } from "../../src/sdk/hooks.ts";

const temporaryWorkspaces: string[] = [];

afterAll(() => {
    for (const workspace of temporaryWorkspaces) {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("one prompt streams assistant text and finishes the turn", async () => {
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "hello" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const faux = new FauxAdapter([response], { chunkSize: 2 });
    let capturedRequest: ModelRequest | undefined;
    const adapter: ModelAdapter = {
        stream(request) {
            capturedRequest = request;
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "say hi" });
    const turn = runTurn(adapter, "test", state, "high");
    await expectUserPrompt(channel, "say hi", 1);
    await expectContextMeasured(channel, 2);

    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "he",
        seq: 3,
    });
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "ll",
        seq: 4,
    });
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "o",
        seq: 5,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 6,
    });
    const completed = await turn;
    expect(completed.turnTiming?.durationMs).toBeGreaterThanOrEqual(0);
    expect(completed.turnTiming?.finishedAt).toBeLessThanOrEqual(Date.now());
    expect(withoutCallDuration(completed)).toEqual(response);
    expect(capturedRequest?.reasoningEffort).toBe("high");
    expect(capturedRequest?.systemPrompt).toContain("## Identity\n");
    expect(capturedRequest?.systemPrompt).toContain("## Tools\n");
    expect(capturedRequest?.systemPrompt).toContain("- bash: ");
    expect(capturedRequest?.systemPrompt).toContain("- process: ");
    expect(capturedRequest?.systemPrompt).toContain("- read: ");
    expect(capturedRequest?.systemPrompt).toContain("- write: ");
    expect(capturedRequest?.systemPrompt).toContain("- edit: ");
    expect(capturedRequest?.systemPrompt).toContain(
        `## Workspace\nWorking directory: ${process.cwd()}`,
    );
    expect(capturedRequest?.systemPrompt).toMatch(
        /## Date\nCurrent date: \d{4}-\d{2}-\d{2}/,
    );
    expect(state.messages.map(withoutCallDuration)).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "say hi" }],
        },
        response,
    ]);
});

test("send all supplies distinct user messages to one model turn", async () => {
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const inbound = new InboundCommandRouter(channel.engine, events);
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([response]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const hooks = new ToolHooks();
    const observedPrompts: string[] = [];
    hooks.registerPreTurn((payload) => {
        observedPrompts.push(payload.prompt);
        return {
            power: "mutate",
            model: `model-${payload.prompt}`,
            reasoningEffort: payload.prompt === "alpha" ? "low" : "high",
        };
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound,
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "direct" });
    channel.client.send({ type: "prompt", content: "alpha" });
    channel.client.send({ type: "prompt", content: "beta" });
    channel.client.send({ type: "abort" });
    await Bun.sleep(0);
    const direct = await inbound.startTurn();
    expect(direct.signal.aborted).toBe(true);
    inbound.finishTurn();

    channel.client.send({ type: "release_queued_prompts", mode: "all" });
    expect(await runTurn(adapter, "test", state)).toMatchObject({
        content: [{ type: "text", text: "done" }],
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.model).toBe("model-alpha");
    expect(requests[0]?.reasoningEffort).toBe("low");
    expect(requests[0]?.messages).toEqual([
        { role: "user", content: [{ type: "text", text: "alpha" }] },
        { role: "user", content: [{ type: "text", text: "beta" }] },
    ]);
    expect(state.messages).toEqual([
        { role: "user", content: [{ type: "text", text: "alpha" }] },
        { role: "user", content: [{ type: "text", text: "beta" }] },
        expect.objectContaining({
            role: "assistant",
            content: [{ type: "text", text: "done" }],
        }),
    ]);
    expect(observedPrompts).toEqual(["alpha", "beta"]);
});

test("successful replies automatically run FIFO follow-ups and persist separate turns", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-auto-follow-ups-"));
    temporaryWorkspaces.push(workspace);
    const sessionPath = join(workspace, "session.jsonl");
    const store = await SessionStore.create(sessionPath, {
        sessionId: "follow-ups",
        cwd: workspace,
    });
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const updates: AgentUpdate[] = [];
    events.subscribe(createProtocolEncoder({ send: (update) => updates.push(update) }));
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter(["first reply", "second reply", "third reply"].map((text) => ({
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    })));
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push({ ...request, messages: structuredClone(request.messages) });
            if (requests.length === 1) {
                channel.client.send({ type: "prompt", content: "second" });
                channel.client.send({ type: "prompt", content: "third" });
            }
            return faux.stream(request);
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };
    channel.client.send({ type: "prompt", content: "first" });
    for (let index = 0; index < 3; index += 1) {
        await runTurn(adapter, "test", state);
    }
    expect(requests.map((request) => request.messages.at(-1))).toEqual(
        ["first", "second", "third"].map((text) => ({
            role: "user",
            content: [{ type: "text", text }],
        })),
    );
    expect(updates.filter((update) => update.type === "turn_finished")).toHaveLength(3);
    expect(updates.filter((update) => update.type === "prompt_queue").at(-1)).toMatchObject({
        queue: { prompts: [], draining: false },
    });
    const reopened = await SessionStore.open(sessionPath);
    expect(reopened.messages().map((message) => message.role)).toEqual([
        "user", "assistant", "user", "assistant", "user", "assistant",
    ]);
    expect(reopened.messages()).toEqual(state.messages);
    expect(readFileSync(sessionPath, "utf8").split("\n").filter((line) => line.includes('"type":"turn_start"'))).toHaveLength(3);
});

test("@core wrap-up reaches the next model request after a running tool batch", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "wrapup-tool-"));
    temporaryWorkspaces.push(workspace);
    const sessionPath = join(workspace, "session.jsonl");
    const store = await SessionStore.create(sessionPath, {
        sessionId: "wrap-up-tool",
        cwd: workspace,
    });
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const updates: AgentUpdate[] = [];
    const protocol = createProtocolEncoder(
        { send: (update) => updates.push(update) },
        undefined,
        () => store.projectedHarnessMessages(),
    );
    events.subscribe(protocol);
    const requests: ModelRequest[] = [];
    const offered = { text: "exact next-step message", transcript: "Asked to wrap up.\nNote from the user: leave a short handoff" };
    const toolStartedPath = join(workspace, "tool-started");
    const faux = new FauxAdapter([
        toolResponse("call_wrap", "bash", {
            command: `printf started > '${toolStartedPath}'; sleep 0.1; printf tool-finished`,
        }),
        assistantText("the remaining work is documented"),
    ]);
    let didOffer = false;
    let transcriptAppendedAfterTool = false;
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push({ ...request, messages: structuredClone(request.messages) });
            return faux.stream(request);
        },
    };
    const router = new InboundCommandRouter(channel.engine, events, {
        appendHarnessMessage: async () => {},

    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: router,
        events,
        hooks: new ToolHooks(),
        approvalMode: "full_access",
    };
    setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
        expect(store.messages().some((message) => message.role === "tool_result")).toBe(true);
        transcriptAppendedAfterTool = true;
        await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
        protocol.checkpoint(state.messages, store.activeMessageStamps());
    });

    channel.client.send({ type: "prompt", content: "inspect the workspace" });
    const turn = runTurn(adapter, "test", state);
    const toolStartDeadline = Date.now() + 2_000;
    while (!existsSync(toolStartedPath) && Date.now() < toolStartDeadline) {
        await Bun.sleep(1);
    }
    expect(existsSync(toolStartedPath)).toBe(true);
    didOffer = offerTurnMessage(router, offered);
    await turn;

    expect(didOffer).toBe(true);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages.slice(0, requests[0]?.messages.length)).toEqual([
        ...(requests[0]?.messages ?? []),
    ]);
    expect(requests[1]?.messages.slice(-2)).toEqual([
        {
            role: "tool_result",
            toolCallId: "call_wrap",
            toolName: "bash",
            isError: false,
            content: [{ type: "text", text: "tool-finished" }],
        },
        { role: "user", content: [{ type: "text", text: offered.text }], internal: true },
    ]);
    expect(transcriptAppendedAfterTool).toBe(true);
    expect(requests[0]?.signal?.aborted).toBe(false);
    expect(requests[1]?.signal?.aborted).toBe(false);
    expect(updates.filter((update) => update.type === "turn_finished")).toHaveLength(1);
    expect(readFileSync(sessionPath, "utf8").split("\n").some((line) => {
        const record = JSON.parse(line) as { type?: string; text?: string };
        return record.type === "harness_message" && record.text === offered.transcript;
    })).toBe(true);
    expect(store.projectedHarnessMessages().map((message) => message.text)).toEqual([offered.transcript]);
    expect(projectTranscript(store.messages(), undefined, store.activeMessageStamps(), store.projectedHarnessMessages())
        .map((entry) => entry.kind)).toContain("harness");
    const historyPage = await historyPageFromStore(store);
    expect(historyPage.kind).toBe("page");
    if (historyPage.kind !== "page") throw new Error("Expected a history page");
    expect(historyPage.entries).toContainEqual(expect.objectContaining({
        kind: "harness",
        text: offered.transcript,
    }));
    const liveHistory = updates.filter((update) => update.type === "history").at(-1);
    expect(liveHistory?.type).toBe("history");
    if (liveHistory?.type !== "history") throw new Error("Expected a live history checkpoint");
    expect(liveHistory.entries).toContainEqual(expect.objectContaining({
        kind: "harness",
        text: offered.transcript,
    }));
    expect(projectTranscript(store.messages()).map((entry) => entry.kind)).toContain("tool_result");
    const reopened = await SessionStore.open(sessionPath);
    expect(reopened.projectedHarnessMessages().map((message) => message.text)).toEqual([offered.transcript]);
    expect(reopened.messages()).toEqual(state.messages);
});

test("@core wrap-up offered before a final answer is dropped without starting another turn", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "wrapup-final-"));
    temporaryWorkspaces.push(workspace);
    const sessionPath = join(workspace, "session.jsonl");
    const store = await SessionStore.create(sessionPath, {
        sessionId: "wrap-up-final",
        cwd: workspace,
    });
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const updates: AgentUpdate[] = [];
    events.subscribe(createProtocolEncoder({ send: (update) => updates.push(update) }));
    const router = new InboundCommandRouter(channel.engine, events, {
        appendHarnessMessage: (text, tone) => store.appendHarnessMessage(text, tone).then(() => undefined),
    });
    setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
        await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
    });
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            expect(offerTurnMessage(router, { text: "finish current step", transcript: "Asked to wrap up" })).toBe(true);
            return new FauxAdapter([assistantText("done")]).stream(request);
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: router,
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "finish the task" });
    await runTurn(adapter, "test", state);

    expect(requests).toHaveLength(1);
    expect(state.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(store.projectedHarnessMessages()).toEqual([]);
    expect(updates.filter((update) => update.type === "history")
        .flatMap((update) => update.type === "history" ? update.entries : [])
        .some((entry) => entry.kind === "harness")).toBe(false);
    expect(updates.filter((update) => update.type === "turn_finished")).toHaveLength(1);
    const idle = router.startTurn();
    expect(await Promise.race([idle.then(() => "started"), Bun.sleep(10).then(() => "idle")])).toBe("idle");
    channel.client.send({ type: "prompt", content: "next task" });
    expect((await idle).prompt.content).toBe("next task");
    router.finishTurn();
});

test("a prompt queued during a tool batch joins the turn before the next request", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-steer-"));
    temporaryWorkspaces.push(workspace);
    const sessionPath = join(workspace, "session.jsonl");
    const store = await SessionStore.create(sessionPath, {
        sessionId: "steer",
        cwd: workspace,
    });
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const updates: AgentUpdate[] = [];
    events.subscribe(createProtocolEncoder({ send: (update) => updates.push(update) }));
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([
        toolResponse("call_1", "bash", { command: "printf hoist" }),
        assistantText("sails up, rigging checked"),
    ]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push({ ...request, messages: structuredClone(request.messages) });
            if (requests.length === 1) {
                channel.client.send({ type: "prompt", content: "check the rigging too" });
            }
            return faux.stream(request);
        },
    };
    const preTurnPrompts: string[] = [];
    const hooks = new ToolHooks();
    hooks.registerPreTurn((payload) => {
        preTurnPrompts.push(payload.prompt);
        return { power: "observe" };
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "hoist the sails" });
    await runTurn(adapter, "test", state);

    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages.map((message) => message.role)).toEqual([
        "user", "assistant", "tool_result", "user",
    ]);
    expect(requests[1]?.messages.at(-1)).toEqual({
        role: "user",
        content: [{
            type: "text",
            text: "<system-reminder>\n"
                + "The user sent a new message while you were working:\n"
                + "check the rigging too\n\n"
                + "IMPORTANT: After completing your current task, you MUST"
                + " address the user's message above. Do not ignore it.\n"
                + "</system-reminder>",
        }],
    });
    expect(preTurnPrompts).toEqual(["hoist the sails", "check the rigging too"]);
    expect(updates.filter((update) => update.type === "user_prompt").map((update) =>
        update.type === "user_prompt" ? update.content : ""
    )).toEqual(["hoist the sails", "check the rigging too"]);
    expect(updates.filter((update) => update.type === "turn_finished")).toHaveLength(1);
    expect(updates.filter((update) => update.type === "prompt_queue").at(-1)).toMatchObject({
        queue: { prompts: [], draining: false },
    });

    const reopened = await SessionStore.open(sessionPath);
    expect(reopened.messages()).toEqual(state.messages);
    expect(readFileSync(sessionPath, "utf8").split("\n").filter((line) => line.includes('"type":"turn_start"'))).toHaveLength(1);
    expect(reopened.messages()[3]).toEqual({
        role: "user",
        content: [{ type: "text", text: "check the rigging too" }],
        arrivedDuringTurn: true,
    });

    const idle = state.inbound.startTurn();
    expect(await Promise.race([
        idle.then(() => "started"),
        Bun.sleep(10).then(() => "idle"),
    ])).toBe("idle");
    channel.client.send({ type: "prompt", content: "drop anchor" });
    await idle;
    state.inbound.finishTurn();
});

for (const stop of ["release", "abort"] as const) {
    test(`a turn stopped by ${stop} records ${stop === "release" ? "a steer" : "no steer"} through a reopen`, async () => {
        const workspace = mkdtempSync(join(tmpdir(), "vera-steered-"));
        temporaryWorkspaces.push(workspace);
        const sessionPath = join(workspace, "session.jsonl");
        const store = await SessionStore.create(sessionPath, {
            sessionId: "steered",
            cwd: workspace,
        });
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        const updates: AgentUpdate[] = [];
        const logged: EngineEvent[] = [];
        events.subscribe(createProtocolEncoder({ send: (update) => updates.push(update) }));
        events.subscribe((event) => logged.push(event));
        const adapter: ModelAdapter = {
            stream(request) {
                const stopped = new Promise<AssistantMessage>((resolve) => {
                    request.signal?.addEventListener("abort", () => resolve({
                        ...assistantText(""),
                        content: [],
                        stopReason: "aborted",
                        errorMessage: String(request.signal?.reason),
                    }), { once: true });
                });
                return {
                    async *[Symbol.asyncIterator]() {
                        channel.client.send({ type: "prompt", content: "what are you doing now" });
                        channel.client.send(stop === "release"
                            ? { type: "release_queued_prompts", mode: "all" }
                            : { type: "abort" });
                        const message = await stopped;
                        yield { type: "error", error: new Error(message.errorMessage), message };
                    },
                    result: () => stopped,
                };
            },
        };
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [],
            store,
            toolRuntime: new ToolRuntime(workspace),
            inbound: new InboundCommandRouter(channel.engine, events),
            events,
            hooks: new ToolHooks(),
            approvalMode: "auto",
        };

        channel.client.send({ type: "prompt", content: "chart a course for the crow's nest" });
        const finished = await runTurn(adapter, "test", state);

        expect(finished.stopReason).toBe("aborted");
        const turnFinished = updates.find((update) => update.type === "turn_finished");
        expect(turnFinished).toMatchObject({ type: "turn_finished", outcome: "aborted" });
        const reopened = await SessionStore.open(sessionPath);
        const stored = reopened.messages().at(-1);
        const entry = projectTranscript(reopened.messages())
            .find((candidate) => candidate.kind === "error");
        const streamErrors = logged.filter((event) => event.type === "model_stream_error");
        if (stop === "release") {
            expect(streamErrors).toEqual([]);
            expect(logged.find((event) => event.type === "turn_finished"))
                .toMatchObject({ message: { steered: true } });
            expect(finished.steered).toBe(true);
            expect(turnFinished).toMatchObject({ steered: true });
            expect(stored).toMatchObject({ role: "assistant", steered: true });
            expect(entry).toMatchObject({ kind: "error", outcome: "aborted", steered: true });
            const batch = await state.inbound.startTurn();
            expect(batch.prompt.content).toBe("what are you doing now");
            state.inbound.finishTurn();
        } else {
            expect(streamErrors).toHaveLength(1);
            expect(finished.steered).toBeUndefined();
            expect(turnFinished).not.toHaveProperty("steered");
            expect(stored).not.toHaveProperty("steered");
            expect(entry).toMatchObject({ kind: "error", outcome: "aborted" });
            expect(entry).not.toHaveProperty("steered");
        }
    });
}

test("a steered turn writes no error-level line to the session event log", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-steer-log-"));
    temporaryWorkspaces.push(workspace);
    const logPath = join(workspace, "events.jsonl");
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const logger = createJsonlEventLogger({
        path: logPath,
        sessionId: "steer-log",
        level: "info",
    });
    events.subscribe(logger);
    const adapter: ModelAdapter = {
        stream(request) {
            const stopped = new Promise<AssistantMessage>((resolve) => {
                request.signal?.addEventListener("abort", () => resolve({
                    ...assistantText(""),
                    content: [],
                    stopReason: "aborted",
                    errorMessage: String(request.signal?.reason),
                }), { once: true });
            });
            return {
                async *[Symbol.asyncIterator]() {
                    channel.client.send({ type: "prompt", content: "hold that thought" });
                    channel.client.send({ type: "release_queued_prompts", mode: "all" });
                    const message = await stopped;
                    yield { type: "error", error: new Error(message.errorMessage), message };
                },
                result: () => stopped,
            };
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "chart a course" });
    const finished = await runTurn(adapter, "test", state);
    logger.flush();

    expect(finished.steered).toBe(true);
    const records = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string; level: string });
    expect(records.filter((record) => record.type === "model_stream_error")).toEqual([]);
    expect(records.filter((record) => record.level === "error")).toEqual([]);
    expect(records.some((record) => record.type === "turn_finished")).toBe(true);
});

test("pre-turn context lands after each prompt and survives a reopen", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-hook-context-"));
    temporaryWorkspaces.push(workspace);
    const sessionPath = join(workspace, "session.jsonl");
    const store = await SessionStore.create(sessionPath, {
        sessionId: "lookout",
        cwd: workspace,
    });
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const updates: AgentUpdate[] = [];
    events.subscribe(createProtocolEncoder({ send: (update) => updates.push(update) }));
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([
        toolResponse("call_1", "bash", { command: "printf dig" }),
        assistantText("chest found"),
    ]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push({ ...request, messages: structuredClone(request.messages) });
            if (requests.length === 1) {
                channel.client.send({ type: "prompt", content: "and the rum?" });
            }
            return faux.stream(request);
        },
    };
    const joined: boolean[] = [];
    const hooks = new ToolHooks();
    hooks.registerPreTurn((payload) => {
        joined.push(payload.arrivedDuringTurn);
        return payload.prompt.includes("treasure")
            ? { power: "mutate", context: "the crow buried it under the third palm" }
            : { power: "mutate", context: "the rum is gone", display: "Rum check: gone" };
    }, "lookout");
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "find the treasure" });
    await runTurn(adapter, "test", state);

    expect(joined).toEqual([false, true]);
    const palm = {
        role: "user",
        internal: true,
        contextSource: "pre_turn",
        hookSource: "lookout",
        content: [{ type: "text", text: "the crow buried it under the third palm" }],
    };
    expect(requests[0]?.messages).toEqual([
        { role: "user", content: [{ type: "text", text: "find the treasure" }] },
        palm,
    ] as ModelMessage[]);
    expect(requests[1]?.messages.at(-1)).toEqual({
        role: "user",
        internal: true,
        contextSource: "pre_turn",
        hookSource: "lookout",
        hookDisplay: "Rum check: gone",
        content: [{ type: "text", text: "the rum is gone" }],
    } as ModelMessage);
    expect(state.messages[1]).toEqual(palm as ModelMessage);
    const contextUpdates = updates.filter((update) => update.type === "hook_context");
    expect(contextUpdates).toEqual([
        expect.objectContaining({ type: "hook_context", phase: "pre_turn", source: "lookout" }),
        expect.objectContaining({
            type: "hook_context",
            phase: "pre_turn",
            source: "lookout",
            display: "Rum check: gone",
        }),
    ]);
    expect(contextUpdates[0]).not.toHaveProperty("display");

    const reopened = await SessionStore.open(sessionPath);
    expect(reopened.messages()).toEqual(state.messages);
    expect(projectTranscript(reopened.messages()).filter((entry) => entry.kind === "hook_context")).toEqual([
        expect.objectContaining({ kind: "hook_context", phase: "pre_turn", source: "lookout" }),
        expect.objectContaining({
            kind: "hook_context",
            phase: "pre_turn",
            source: "lookout",
            display: "Rum check: gone",
        }),
    ]);
});

test("turn_ending continues a turn once, keeps the first reply, and survives a reopen", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-turn-ending-"));
    temporaryWorkspaces.push(workspace);
    const sessionPath = join(workspace, "session.jsonl");
    const store = await SessionStore.create(sessionPath, {
        sessionId: "lookout",
        cwd: workspace,
    });
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const updates: AgentUpdate[] = [];
    events.subscribe(createProtocolEncoder({ send: (update) => updates.push(update) }));
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([
        toolResponse("call_1", "bash", { command: "printf dig" }),
        assistantText("done"),
        assistantText("done, map attached"),
    ]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push({ ...request, messages: structuredClone(request.messages) });
            return faux.stream(request);
        },
    };
    const payloads: TurnEndingHookPayload[] = [];
    const hooks = new ToolHooks();
    hooks.registerTurnEnding((payload) => {
        payloads.push(payload);
        return { power: "continue", context: "no map, no treasure", display: "Back to digging: no map drawn" };
    }, "lookout");
    const state: RunTurnState = {
        turnRole: "lead",
        sessionId: "lookout",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "find the treasure" });
    const final = await runTurn(adapter, "test", state);

    expect(payloads).toEqual([
        {
            type: "turn_ending",
            sessionId: "lookout",
            workspace,
            prompt: "find the treasure",
            reply: "done",
            spawned: false,
            continuations: 0,
        },
        {
            type: "turn_ending",
            sessionId: "lookout",
            workspace,
            prompt: "find the treasure",
            reply: "done, map attached",
            spawned: false,
            continuations: 1,
        },
    ]);
    expect(requests).toHaveLength(3);
    const nudge = {
        role: "user",
        internal: true,
        contextSource: "turn_ending",
        hookSource: "lookout",
        hookDisplay: "Back to digging: no map drawn",
        content: [{ type: "text", text: "no map, no treasure" }],
    };
    expect(requests[2]?.messages.slice(-2)).toEqual([
        expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "done" }] }),
        nudge,
    ] as ModelMessage[]);
    expect(final.content).toEqual([{ type: "text", text: "done, map attached" }]);
    expect(final.turnTiming).toBeDefined();
    expect(state.messages.map((message) => message.role)).toEqual([
        "user", "assistant", "tool_result", "assistant", "user", "assistant",
    ]);
    expect((state.messages[3] as AssistantMessage).turnTiming).toBeUndefined();
    expect(updates.filter((update) => update.type === "hook_context")).toEqual([
        expect.objectContaining({
            phase: "turn_ending",
            source: "lookout",
            display: "Back to digging: no map drawn",
        }),
    ]);
    expect(updates.filter((update) => update.type === "turn_finished")).toHaveLength(1);

    const reopened = await SessionStore.open(sessionPath);
    expect(reopened.messages()).toEqual(state.messages);
    expect(projectTranscript(reopened.messages()).map((entry) => entry.kind)).toEqual([
        "user", "tool", "tool_result", "assistant", "hook_context", "assistant",
    ]);
    expect(projectTranscript(reopened.messages())).toContainEqual(
        expect.objectContaining({
            kind: "hook_context",
            phase: "turn_ending",
            source: "lookout",
            display: "Back to digging: no map drawn",
        }),
    );
});

test("a failing turn_ending hook ends the turn as if none were registered", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const engineEvents: EngineEvent[] = [];
    events.subscribe((event) => engineEvents.push(event));
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([assistantText("done"), assistantText("never sent")]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const hooks = new ToolHooks();
    hooks.registerTurnEnding(() => {
        throw new Error("the crow dropped the map");
    });
    hooks.registerTurnEnding(() => ({ power: "continue", context: "unreached" }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "find the treasure" });
    const final = await runTurn(adapter, "test", state);

    expect(requests).toHaveLength(1);
    expect(final.content).toEqual([{ type: "text", text: "done" }]);
    expect(final.turnTiming).toBeDefined();
    expect(engineEvents).toContainEqual(expect.objectContaining({
        type: "turn_hook_failed",
        phase: "turn_ending",
        error: expect.stringContaining("the crow dropped the map"),
    }));
    expect(engineEvents.filter((event) => event.type === "turn_finished")).toHaveLength(1);
});

test("turn_ending does not fire once the turn is aborted", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const hooks = new ToolHooks();
    let fired = 0;
    hooks.registerTurnEnding(() => {
        fired += 1;
        return { power: "observe" };
    });
    const faux = new FauxAdapter([assistantText("done")]);
    const adapter: ModelAdapter = {
        stream(request) {
            const inner = faux.stream(request);
            return {
                async *[Symbol.asyncIterator]() {
                    const streamed = [];
                    for await (const event of inner) streamed.push(event);
                    yield* streamed.slice(0, -1);
                    channel.client.send({ type: "abort" });
                    await Bun.sleep(10);
                    yield* streamed.slice(-1);
                },
                result: () => inner.result(),
            };
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "find the treasure" });
    await runTurn(adapter, "test", state);

    expect(fired).toBe(0);
});

test("Esc stops waiting on a slow turn_ending hook and keeps the reply", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const engineEvents: EngineEvent[] = [];
    events.subscribe((event) => engineEvents.push(event));
    const hooks = new ToolHooks();
    hooks.registerTurnEnding(async () => {
        channel.client.send({ type: "abort" });
        await Bun.sleep(3_000);
        return { power: "continue", context: "too late" };
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "find the treasure" });
    const started = performance.now();
    const final = await runTurn(new FauxAdapter([assistantText("done"), assistantText("never sent")]), "test", state);

    expect(performance.now() - started).toBeLessThan(1_000);
    expect(final.content).toEqual([{ type: "text", text: "done" }]);
    expect(state.messages.some((message) => message.role === "user" && message.contextSource !== undefined)).toBe(false);
    expect(engineEvents.filter((event) => event.type === "turn_finished")).toHaveLength(1);
});

test("Esc stops waiting on a slow pre_turn hook and adds no context", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([assistantText("never sent")]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const hooks = new ToolHooks();
    hooks.registerPreTurn(async () => {
        channel.client.send({ type: "abort" });
        await Bun.sleep(3_000);
        return { power: "mutate", context: "too late" };
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "find the treasure" });
    const started = performance.now();
    const final = await runTurn(adapter, "test", state);

    expect(performance.now() - started).toBeLessThan(1_000);
    expect(final.stopReason).toBe("aborted");
    expect(state.messages.some((message) => message.role === "user" && message.contextSource !== undefined)).toBe(false);
});

test("turn_ending does not fire on an error reply", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const hooks = new ToolHooks();
    let fired = 0;
    hooks.registerTurnEnding(() => {
        fired += 1;
        return { power: "continue", context: "try again" };
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };
    const thinkingOnly: AssistantMessage = {
        ...assistantText(""),
        content: [{ type: "thinking", text: "hmm" }],
    };

    channel.client.send({ type: "prompt", content: "find the treasure" });
    const final = await runTurn(new FauxAdapter([thinkingOnly]), "test", state);

    expect(final.stopReason).toBe("error");
    expect(fired).toBe(0);
});

test("a pre_turn block on a joining prompt ends the running turn", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const updates: AgentUpdate[] = [];
    events.subscribe(createProtocolEncoder({ send: (update) => updates.push(update) }));
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([
        toolResponse("call_1", "bash", { command: "printf hoist" }),
        assistantText("never sent"),
    ]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            channel.client.send({ type: "prompt", content: "scuttle the ship" });
            return faux.stream(request);
        },
    };
    const hooks = new ToolHooks();
    hooks.registerPreTurn((payload) =>
        payload.prompt === "scuttle the ship"
            ? { power: "block", reason: "no scuttling" }
            : { power: "observe" }
    );
    const store = new InMemorySessionStore();
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "hoist the sails" });
    const finished = await runTurn(adapter, "test", state);

    expect(requests).toHaveLength(1);
    expect(finished).toMatchObject({
        stopReason: "error",
        errorMessage: "pre_turn hook blocked this turn: no scuttling",
    });
    expect(store.messages.map((message) => message.role)).toEqual([
        "user", "assistant", "tool_result", "user", "assistant",
    ]);
    expect(updates.filter((update) => update.type === "turn_finished")).toHaveLength(1);
});

test("a failed send-all turn consumes its batch and holds later prompts", async () => {
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const inbound = new InboundCommandRouter(channel.engine, events);
    const appended: ModelMessage[] = [];
    const store: SessionMessageStore = {
        async appendMessage(message): Promise<StoredMessage> {
            appended.push(structuredClone(message));
            if (message.role === "assistant") {
                throw new Error("assistant append failed");
            }
            return {
                id: `stored-${appended.length}`,
                message: structuredClone(message),
            };
        },
    };
    const faux = new FauxAdapter([response]);
    let requestCount = 0;
    const adapter: ModelAdapter = {
        stream(request) {
            requestCount += 1;
            channel.client.send({ type: "prompt", content: "later" });
            return faux.stream(request);
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound,
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "direct" });
    channel.client.send({ type: "prompt", content: "one" });
    channel.client.send({ type: "prompt", content: "two" });
    channel.client.send({ type: "abort" });
    await Bun.sleep(0);
    const direct = await inbound.startTurn();
    expect(direct.signal.aborted).toBe(true);
    inbound.finishTurn();

    channel.client.send({ type: "release_queued_prompts", mode: "all" });
    await expect(runTurn(adapter, "test", state))
        .rejects.toThrow("assistant append failed");
    await Bun.sleep(0);

    expect(requestCount).toBe(1);
    expect(appended.filter((message) => message.role === "user")).toEqual([
        { role: "user", content: [{ type: "text", text: "one" }] },
        { role: "user", content: [{ type: "text", text: "two" }] },
    ]);
    const held = inbound.startTurn();
    expect(await Promise.race([
        held.then(() => "started" as const),
        Bun.sleep(10).then(() => "held" as const),
    ])).toBe("held");
    channel.client.send({ type: "release_queued_prompts", mode: "one" });
    expect((await held).prompt.content).toBe("later");
    inbound.finishTurn();
});

test("a second-user persistence failure consumes the claimed batch once", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const inbound = new InboundCommandRouter(channel.engine, events);
    const appended: ModelMessage[] = [];
    let userAppends = 0;
    const store: SessionMessageStore = {
        async appendMessage(message): Promise<StoredMessage> {
            if (message.role === "user" && ++userAppends === 2) {
                throw new Error("second user append failed");
            }
            appended.push(structuredClone(message));
            return {
                id: `stored-${appended.length}`,
                message: structuredClone(message),
            };
        },
    };
    let requestCount = 0;
    const adapter: ModelAdapter = {
        stream() {
            requestCount += 1;
            throw new Error("provider must not run");
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound,
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "direct" });
    channel.client.send({ type: "prompt", content: "one" });
    channel.client.send({ type: "prompt", content: "two" });
    channel.client.send({ type: "abort" });
    await Bun.sleep(0);
    const direct = await inbound.startTurn();
    expect(direct.signal.aborted).toBe(true);
    inbound.finishTurn();

    channel.client.send({ type: "release_queued_prompts", mode: "all" });
    channel.client.send({ type: "prompt", content: "later" });
    await expect(runTurn(adapter, "test", state)).rejects.toThrow(
        "second user append failed",
    );

    expect(requestCount).toBe(0);
    expect(appended).toEqual([
        { role: "user", content: [{ type: "text", text: "one" }] },
    ]);
    const held = inbound.startTurn();
    expect(await Promise.race([
        held.then(() => "started" as const),
        Bun.sleep(10).then(() => "held" as const),
    ])).toBe("held");
    channel.client.send({ type: "release_queued_prompts", mode: "one" });
    expect((await held).prompt.content).toBe("later");
    inbound.finishTurn();
});

test("bare and prompt-only startup profiles remove optional context", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-startup-profile-"));
    temporaryWorkspaces.push(workspace);
    writeFileSync(join(workspace, "AGENTS.local.md"), "PRIVATE_SENTINEL\n");

    for (const profile of ["bare", "prompt_only"] as const) {
        const response: AssistantMessage = {
            role: "assistant",
            content: [{ type: "text", text: "done" }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "stop",
        };
        let request: ModelRequest | undefined;
        const adapter: ModelAdapter = {
            stream(next) {
                request = next;
                return new FauxAdapter([response]).stream(next);
            },
        };
        const channel = createInProcessChannel();
        const events = createTestEvents(channel.engine);
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [],
            store: new InMemorySessionStore(),
            toolRuntime: new ToolRuntime(workspace),
            inbound: new InboundCommandRouter(channel.engine, events),
            events,
            hooks: new ToolHooks(),
            approvalMode: "auto",
            offerTools: profile !== "prompt_only",
            loadOptionalContext: false,
            disabledPromptContributions:
                disabledContributionsForProfile(profile),
        };
        channel.client.send({ type: "prompt", content: "measure" });
        const turn = runTurn(adapter, "test", state);
        while ((await channel.client.receive()).type !== "turn_finished") {
            // Drain the visible lifecycle through completion.
        }
        await turn;

        expect(request?.systemPrompt).not.toContain("PRIVATE_SENTINEL");
        expect(request?.systemPrompt).not.toContain("Repo instructions");
        expect(request?.systemPrompt).not.toContain("Scratch directory");
        if (profile === "bare") {
            expect(request?.tools?.length ?? 0).toBeGreaterThan(0);
            expect(request?.systemPrompt).toContain("## Identity");
            expect(request?.systemPrompt).toContain("## Tools");
        } else {
            expect(request?.tools).toEqual([]);
            expect(request?.systemPrompt).toBe(
                "## Identity\nYou are Vera, an agent that helps the user with their work. Follow the user's instructions and use the available tools when they help.\n\n",
            );
        }
    }
});

test("a turn with no offered tools rejects a model tool call", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-no-tools-"));
    temporaryWorkspaces.push(workspace);
    const response: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "hidden-write",
            name: "write",
            input: { path: "should-not-exist.txt", content: "no" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "full",
        offerTools: false,
    };

    channel.client.send({ type: "prompt", content: "do not use tools" });
    const turn = runTurn(new FauxAdapter([response]), "test", state);
    while ((await channel.client.receive()).type !== "turn_finished") {
        // Drain the visible lifecycle through completion.
    }
    const result = await turn;

    expect(result?.stopReason).toBe("error");
    expect(result?.errorMessage).toBe(
        "Model returned a tool call when no tools were offered.",
    );
    expect(existsSync(join(workspace, "should-not-exist.txt"))).toBe(false);
});

test("compaction preflight includes the pending user prompt", async () => {
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const store = new InMemorySessionStore();
    let pendingMessages: readonly ModelMessage[] | undefined;
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        modelContext: () => store.messages,
        compact: async (_signal, pending) => {
            pendingMessages = pending;
        },
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "large incoming prompt" });
    await runTurn(new FauxAdapter([response]), "test", state);

    expect(pendingMessages).toEqual([{
        role: "user",
        content: [{ type: "text", text: "large incoming prompt" }],
    }]);
});

test("a tool round can compact before its next model request", async () => {
    const toolCall = toolResponse(
        "call_1",
        "bash",
        { command: "printf compact-me" },
    );
    const answer = assistantText("done");
    const faux = new FauxAdapter([toolCall, answer]);
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const store = new InMemorySessionStore();
    const compactedContext: ModelMessage[] = [{
        role: "user",
        content: [{ type: "text", text: "compacted history" }],
        internal: true,
    }];
    let compacted = false;
    const compactedAt: ModelMessage[][] = [];
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        modelContext: () => compacted ? compactedContext : store.messages,
        compact: async (_signal, pending = []) => {
            if (pending.length > 0) {
                return;
            }
            compactedAt.push([...store.messages]);
            compacted = true;
        },
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "use the tool" });
    const turn = runTurn(adapter, "test", state);
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(compactedAt).toHaveLength(1);
    expect(compactedAt[0]?.at(-1)).toMatchObject({
        role: "tool_result",
        toolCallId: "call_1",
        isError: false,
    });
    expect(requests[1]?.messages).toEqual(compactedContext);
});

test("a thinking-only stop becomes a visible durable model error", async () => {
    const response: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "thinking",
            text: "<tool_calls>not a structured call</tool_calls>",
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "read the note" });
    const result = runTurn(new FauxAdapter([response]), "test", state);
    await expectUserPrompt(channel, "read the note", 1);
    await expectContextMeasured(channel, 2);
    // The reasoning still streams; only the turn's outcome is an error.
    expect(await channel.client.receive()).toMatchObject({
        type: "assistant_thinking",
        text: "<tool_calls>not a structured call</tool_calls>",
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "turn_finished",
        outcome: "error",
        error: "Model returned no visible response or structured tool call.",
    });

    await expect(result).resolves.toMatchObject({
        stopReason: "error",
        errorMessage: "Model returned no visible response or structured tool call.",
    });
    expect(state.messages.at(-1)).toMatchObject({
        role: "assistant",
        stopReason: "error",
        errorMessage: "Model returned no visible response or structured tool call.",
    });
});

test("an empty provider failure stays visible but does not poison the next request", async () => {
    const recovered: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "recovered" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const requests: ModelRequest[] = [];
    let providerCalls = 0;
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            providerCalls += 1;
            if (providerCalls > 1) {
                return new FauxAdapter([recovered]).stream(request);
            }
            const stream = new ModelEventStream();
            stream.push({ type: "start" });
            const error = new Error(
                "Provider returned error; api_key=sk-example12345678",
            );
            stream.push({
                type: "error",
                error,
                message: {
                    role: "assistant",
                    content: [],
                    source: { provider: "faux", api: "scripted", model: "test" },
                    usage: emptyUsage(),
                    stopReason: "error",
                    errorMessage: error.message,
                },
            });
            return stream;
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "first" });
    const first = runTurn(adapter, "test", state);
    const firstUpdates = await receiveThroughTurnFinished(channel);
    await first;
    expect(firstUpdates.at(-1)).toMatchObject({
        type: "turn_finished",
        outcome: "error",
        error: "Provider returned error; api_key=[REDACTED]",
    });
    expect(state.messages.at(-1)).toMatchObject({
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "Provider returned error; api_key=[REDACTED]",
    });

    channel.client.send({ type: "prompt", content: "try again" });
    const second = runTurn(adapter, "test", state);
    const secondUpdates = await receiveThroughTurnFinished(channel);
    await second;
    expect(secondUpdates.at(-1)).toMatchObject({ type: "turn_finished" });
    expect(secondUpdates.at(-1)).not.toHaveProperty("error");
    expect(requests[1]?.messages.map(withoutCallDuration)).toEqual([
        { role: "user", content: [{ type: "text", text: "first" }] },
        { role: "user", content: [{ type: "text", text: "try again" }] },
    ]);
    expect(withoutCallDuration(state.messages.at(-1))).toEqual(recovered);
});

test("image references are durable while model requests receive verified bytes", async () => {
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "I see it" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    let capturedRequest: ModelRequest | undefined;
    const adapter: ModelAdapter = {
        stream(request) {
            capturedRequest = request;
            return new FauxAdapter([response]).stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        readImageContent: async (attachmentId) => {
            expect(attachmentId).toBe("image-1.png");
            return {
                type: "image",
                mediaType: "image/png",
                data: Uint8Array.from([1, 2, 3]),
            };
        },
        imageSource: (attachmentId) =>
            attachmentId === "image-1.png" ? "/Users/crow/Desktop/parrot.png" : undefined,
    };

    channel.client.send({
        type: "prompt",
        content: "inspect this",
        attachmentIds: ["image-1.png"],
    });
    await runTurn(adapter, "test", state);

    expect(state.messages[0]).toEqual({
        role: "user",
        content: [
            { type: "text", text: "inspect this" },
            { type: "image_attachment", attachmentId: "image-1.png" },
        ],
    });
    expect(capturedRequest?.messages[0]).toEqual({
        role: "user",
        content: [
            { type: "text", text: "inspect this" },
            { type: "text", text: "[Image source: /Users/crow/Desktop/parrot.png]" },
            {
                type: "image",
                mediaType: "image/png",
                data: Uint8Array.from([1, 2, 3]),
            },
        ],
    });
});

test("an unreadable image rejects the prompt before persistence or provider use", async () => {
    let providerCalls = 0;
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "recovered" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const adapter: ModelAdapter = {
        stream(request) {
            providerCalls += 1;
            return new FauxAdapter([response]).stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        readImageContent: async () => {
            throw new Error("stored bytes failed verification");
        },
    };

    channel.client.send({
        type: "prompt",
        content: "inspect this",
        attachmentIds: ["bad.png"],
    });
    const result = await runTurn(adapter, "test", state);

    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("stored bytes failed verification");
    expect(state.messages.map(withoutCallDuration)).toEqual([]);
    expect(providerCalls).toBe(0);
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        outcome: "error",
        error: "Image attachment unavailable: stored bytes failed verification",
        seq: 1,
    });

    channel.client.send({ type: "prompt", content: "continue without it" });
    await runTurn(adapter, "test", state);
    expect(providerCalls).toBe(1);
    expect(state.messages.map(withoutCallDuration)).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "continue without it" }],
        },
        response,
    ]);
});

test("an unsupported image prompt remains durable for a model switch", async () => {
    let providerCalls = 0;
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        readImageContent: async () => {
            throw new Error("image bytes should not be read during capability preflight");
        },
    };
    const adapter: ModelAdapter = {
        supportsImageInput: false,
        stream() {
            providerCalls += 1;
            throw new Error("provider must not be called");
        },
    };

    channel.client.send({
        type: "prompt",
        content: "inspect this image",
        attachmentIds: ["image-1.png"],
    });
    const result = await runTurn(adapter, "deepseek-v4-flash", state);

    expect(result).toMatchObject({
        stopReason: "error",
        errorMessage: "Image attachment unavailable: the selected model provider does not support image input",
    });
    expect(state.messages.map(withoutCallDuration)).toEqual([
        {
            role: "user",
            content: [
                { type: "text", text: "inspect this image" },
                { type: "image_attachment", attachmentId: "image-1.png" },
            ],
        },
        {
            role: "assistant",
            content: [],
            source: {
                provider: "vera",
                api: "attachment",
                model: "deepseek-v4-flash",
            },
            usage: emptyUsage(),
            stopReason: "error",
            errorMessage: "Image attachment unavailable: the selected model provider does not support image input",
        },
    ]);
    // What a resumed session projects: the refusal must still be visible.
    expect(projectTranscript(state.messages).map(
        ({ turnTiming: _timing, ...entry }) => entry,
    )).toContainEqual({
        kind: "error",
        outcome: "error",
        detail: "Image attachment unavailable: the selected model provider does not support image input",
    });
    expect(providerCalls).toBe(0);
    expect(await channel.client.receive()).toMatchObject({
        type: "user_prompt",
        content: "inspect this image",
        attachments: [{ id: "image-1.png" }],
        seq: 1,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "turn_finished",
        outcome: "error",
        error: "Image attachment unavailable: the selected model provider does not support image input",
        seq: 2,
    });
});

test("an unknown image capability still reaches the provider", async () => {
    let providerCalls = 0;
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const reply: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "I see it" }],
        source: { provider: "unsloth-local", api: "openai-chat-completions", model: "qwen" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        readImageContent: async () => ({
            type: "image",
            mediaType: "image/png",
            data: Uint8Array.from([137, 80, 78, 71]),
        }),
    };
    const adapter: ModelAdapter = {
        stream() {
            providerCalls += 1;
            return new FauxAdapter([reply]).stream({
                model: "qwen",
                messages: [],
            });
        },
    };

    channel.client.send({
        type: "prompt",
        content: "inspect this image",
        attachmentIds: ["image-1.png"],
    });
    const result = await runTurn(adapter, "qwen", state);

    expect(providerCalls).toBe(1);
    expect(result).toMatchObject({ stopReason: "stop" });
});

test("a model switch during a turn applies from the next request", async () => {
    const responses: AssistantMessage[] = [
        {
            role: "assistant",
            content: [{ type: "text", text: "continuing" }],
            source: { provider: "faux", api: "scripted", model: "first-model" },
            usage: emptyUsage(),
            stopReason: "length",
        },
        {
            role: "assistant",
            content: [{ type: "text", text: "first" }],
            source: { provider: "faux", api: "scripted", model: "first-model" },
            usage: emptyUsage(),
            stopReason: "stop",
        },
        {
            role: "assistant",
            content: [{ type: "text", text: "second" }],
            source: { provider: "faux", api: "scripted", model: "second-model" },
            usage: emptyUsage(),
            stopReason: "stop",
        },
    ];
    const faux = new FauxAdapter(responses, { chunkSize: 1, delayMs: 10 });
    const requests: ModelRequest[] = [];
    let signalRequestStarted: () => void = () => {};
    let requestStarted = new Promise<void>((resolve) => {
        signalRequestStarted = resolve;
    });
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            signalRequestStarted();
            return faux.stream(request);
        },
    };
    let settings: {
        readonly provider?: string;
        readonly model: string;
        readonly reasoningEffort?: ModelReasoningEffort;
    } = {
        provider: "faux",
        model: "first-model",
        reasoningEffort: "low",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState & {
        readonly readModelSettings: () => typeof settings;
    } = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        readModelSettings: () => settings,
    };

    channel.client.send({ type: "prompt", content: "first turn" });
    const firstTurn = runTurn(
        adapter,
        "startup-model",
        state,
        "off",
    );
    await expectUserPrompt(channel, "first turn", 1);
    await requestStarted;

    settings = {
        provider: "faux",
        model: "second-model",
        reasoningEffort: "high",
    };
    // The request already streaming keeps the model it started with.
    expect(requests[0]).toMatchObject({
        provider: "faux",
        model: "first-model",
        reasoningEffort: "low",
    });
    await receiveThroughTurnFinished(channel);
    await firstTurn;
    // The length continuation is the turn's next request.
    expect(requests[1]).toMatchObject({
        provider: "faux",
        model: "second-model",
        reasoningEffort: "high",
    });

    requestStarted = new Promise<void>((resolve) => {
        signalRequestStarted = resolve;
    });
    channel.client.send({ type: "prompt", content: "second turn" });
    const secondTurn = runTurn(
        adapter,
        "startup-model",
        state,
        "off",
    );
    expect(await channel.client.receive()).toMatchObject({
        type: "user_prompt",
        content: "second turn",
    });
    await requestStarted;

    expect(requests[2]).toMatchObject({
        provider: "faux",
        model: "second-model",
        reasoningEffort: "high",
    });
    await receiveThroughTurnFinished(channel);
    await secondTurn;
});

test("a switch between a tool step and the next request applies to it", async () => {
    const responses = [
        toolResponse("call-1", "bash", { command: "printf hi" }),
        assistantText("done"),
    ];
    const requests: ModelRequest[] = [];
    let switched = false;
    let settings: {
        readonly provider?: string;
        readonly model: string;
        readonly reasoningEffort?: ModelReasoningEffort;
    } = {
        provider: "alpha",
        model: "model-a",
        reasoningEffort: "low",
    };
    const faux = new FauxAdapter(responses);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            if (!switched) {
                switched = true;
                settings = {
                    provider: "beta",
                    model: "model-b",
                    reasoningEffort: "high",
                };
            }
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState & {
        readonly readModelSettings: () => typeof settings;
    } = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        readModelSettings: () => settings,
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(adapter, "startup-model", state);
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
        provider: "alpha",
        model: "model-a",
        reasoningEffort: "low",
    });
    expect(requests[1]).toMatchObject({
        provider: "beta",
        model: "model-b",
        reasoningEffort: "high",
    });
});

test("a model switch to a smaller window compacts before the next request", async () => {
    const responses = [
        toolResponse("call-1", "bash", { command: "printf hi" }),
        assistantText("done"),
    ];
    const order: string[] = [];
    let switched = false;
    let settings: {
        readonly provider?: string;
        readonly model: string;
        readonly contextWindow?: number;
    } = {
        provider: "alpha",
        model: "wide",
        contextWindow: 200_000,
    };
    const faux = new FauxAdapter(responses);
    const adapter: ModelAdapter = {
        stream(request) {
            order.push(`request:${request.model}`);
            if (!switched) {
                switched = true;
                settings = {
                    provider: "alpha",
                    model: "narrow",
                    contextWindow: 1_000,
                };
            }
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState & {
        readonly readModelSettings: () => typeof settings;
    } = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        readModelSettings: () => settings,
        compact: async (_signal, pending, context) => {
            if ((pending?.length ?? 0) > 0) {
                return;
            }
            order.push(`compact:${context?.model}`);
        },
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(adapter, "startup-model", state);
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(order.filter((entry) => entry === "compact:narrow")).toHaveLength(1);
    expect(order.slice(-2)).toEqual(["compact:narrow", "request:narrow"]);
});

test("permission changes apply before a tool executes in the active turn", async () => {
    const toolResponse = (id: string): AssistantMessage => ({
        role: "assistant",
        content: [{
            type: "tool_call",
            id,
            name: "bash",
            input: { command: "python3 --version" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });
    const finalResponse = (text: string): AssistantMessage => ({
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    });
    const responses = [toolResponse("first-bash"), finalResponse("done")];
    let signalRequestStarted: () => void = () => {};
    const requestStarted = new Promise<void>((resolve) => {
        signalRequestStarted = resolve;
    });
    const faux = new FauxAdapter(responses, { delayMs: 20 });
    const adapter: ModelAdapter = {
        stream(request) {
            signalRequestStarted();
            return faux.stream(request);
        },
    };
    let mode: ApprovalMode = "ask";
    const reviewed: string[] = [];
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "ask",
        readApprovalMode: () => mode,
        reviewToolCall: async (request) => {
            reviewed.push(String(request.toolCall.input.command));
            return {
                decision: "allow",
                reason: "The version check is read-only.",
                riskLevel: "low",
                userAuthorization: "unknown",
            };
        },
    };

    channel.client.send({ type: "prompt", content: "first turn" });
    const firstTurn = runTurn(adapter, "test", state);
    await expectUserPrompt(channel, "first turn", 1);
    await expectContextMeasured(channel, 2);
    await requestStarted;
    mode = "auto";

    const updates: AgentUpdate[] = [];
    while (updates.at(-1)?.type !== "tool_started") {
        updates.push(await channel.client.receive());
    }
    expect(updates.map((update) => update.type)).not.toContain("ui_request");
    expect(reviewed).toEqual(["python3 --version"]);
    await receiveThroughTurnFinished(channel);
    await firstTurn;
});

test("turn finished waits for the assistant message append", async () => {
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "saved" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const order: string[] = [];
    let signalAppendStarted: () => void = () => {};
    let releaseAppend: () => void = () => {};
    const appendStarted = new Promise<void>((resolve) => {
        signalAppendStarted = resolve;
    });
    const appendReleased = new Promise<void>((resolve) => {
        releaseAppend = resolve;
    });
    const store: SessionMessageStore = {
        async appendMessage(message): Promise<StoredMessage> {
            order.push(`append_started:${message.role}`);
            if (message.role === "assistant") {
                signalAppendStarted();
                await appendReleased;
            }
            order.push(`append_finished:${message.role}`);
                    return { id: "stored-message", message };
        },
    };
    events.subscribe((event) => {
        if (event.type === "turn_finished") {
            order.push("turn_finished");
        }
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "persist this" });
    const turn = runTurn(new FauxAdapter([response]), "test", state);
    await expectUserPrompt(channel, "persist this", 1);
    await expectContextMeasured(channel, 2);

    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "saved",
        seq: 3,
    });
    await appendStarted;
    expect(order).toEqual([
        "append_started:user",
        "append_finished:user",
        "append_started:assistant",
    ]);

    releaseAppend();
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 4,
    });
    expect(withoutCallDuration(await turn)).toEqual(response);
    expect(order).toEqual([
        "append_started:user",
        "append_finished:user",
        "append_started:assistant",
        "append_finished:assistant",
        "turn_finished",
    ]);
});

test("a tool call cut off by the output limit is retried whole", async () => {
    const partialResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "checking" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "length",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "finished" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            const stream = new ModelEventStream();
            stream.push({ type: "start" });
            stream.push({ type: "text_start", contentIndex: 0 });
            stream.push({
                type: "text_delta",
                contentIndex: 0,
                text: requests.length === 1 ? "checking" : "finished",
            });
            stream.push({ type: "text_end", contentIndex: 0 });
            if (requests.length === 1) {
                stream.push({ type: "tool_call_start", contentIndex: 1 });
                stream.push({
                    type: "tool_call_delta",
                    contentIndex: 1,
                    argumentsDelta: "{\"path\":\"note.txt\"",
                });
                stream.push({ type: "done", message: partialResponse });
            } else {
                stream.push({ type: "done", message: finalResponse });
            }
            return stream;
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observed: EngineEvent[] = [];
    events.subscribe((event) => observed.push(event));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "write the file" });
    const turn = runTurn(adapter, "test", state);
    await expectUserPrompt(channel, "write the file", 1);
    await expectContextMeasured(channel, 2);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "checking",
        seq: 3,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "model_activity",
        phase: "retrying",
        replacesPartialAttempt: true,
    });
    await expectContextMeasured(channel, 5);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "finished",
        seq: 6,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 7,
    });

    expect(withoutCallDuration(await turn)).toEqual(finalResponse);
    expect(requests.map((request) => request.maxTokens)).toEqual([
        DEFAULT_MODEL_MAX_TOKENS,
        ESCALATED_MODEL_MAX_TOKENS,
    ]);
    // A retry repeats the original request; no continuation prompt is added.
    expect(requests[1]?.messages.map(withoutCallDuration)).toEqual(
        requests[0]?.messages.map(withoutCallDuration),
    );
    expect(state.messages.map(withoutCallDuration)).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "write the file" }],
        },
        finalResponse,
    ]);
    expect(observed).toContainEqual({
        type: "model_length_continuation",
        model: "test",
        previousMaxTokens: DEFAULT_MODEL_MAX_TOKENS,
        nextMaxTokens: ESCALATED_MODEL_MAX_TOKENS,
        continuation: 1,
        maxContinuations: 3,
    });
    expect(observed).toContainEqual(expect.objectContaining({
        type: "model_retry_scheduled",
        nextAttempt: 2,
        maxAttempts: 4,
        replacesPartialAttempt: true,
    }));
});

test("a tool call cut off again at the escalated cap ends with an output limit error", async () => {
    const firstResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "checking" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "length",
    };
    const secondResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "still writing" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "length",
    };
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            const message = requests.length === 1 ? firstResponse : secondResponse;
            const stream = new ModelEventStream();
            stream.push({ type: "start" });
            stream.push({ type: "text_start", contentIndex: 0 });
            stream.push({
                type: "text_delta",
                contentIndex: 0,
                text: message.content[0]?.type === "text"
                    ? message.content[0].text
                    : "",
            });
            stream.push({ type: "text_end", contentIndex: 0 });
            stream.push({ type: "tool_call_start", contentIndex: 1 });
            stream.push({
                type: "tool_call_delta",
                contentIndex: 1,
                argumentsDelta: "{\"path\"",
            });
            stream.push({ type: "done", message });
            return stream;
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observed: EngineEvent[] = [];
    events.subscribe((event) => observed.push(event));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "write the file" });
    const turn = runTurn(adapter, "test", state);
    const updates = await receiveThroughTurnFinished(channel);

    const error = "The reply was longer than the model's output limit, so the tool call "
        + "was cut off and did not run. Ask for the work in smaller pieces, or "
        + "switch to a model that allows longer replies.";
    expect(updates).toContainEqual(expect.objectContaining({
        type: "turn_finished",
        outcome: "error",
        error,
    }));
    expect(withoutCallDuration(await turn)).toMatchObject({
        stopReason: "error",
        errorMessage: error,
    });
    expect(requests.map((request) => request.maxTokens)).toEqual([
        DEFAULT_MODEL_MAX_TOKENS,
        ESCALATED_MODEL_MAX_TOKENS,
    ]);
    expect(state.messages.map(withoutCallDuration)).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "write the file" }],
        },
        { ...secondResponse, stopReason: "error", errorMessage: error },
    ]);
    expect(observed.filter((event) => event.type === "model_retry_scheduled"))
        .toHaveLength(1);
    expect(observed).toContainEqual({
        type: "model_length_continuation",
        model: "test",
        previousMaxTokens: DEFAULT_MODEL_MAX_TOKENS,
        nextMaxTokens: ESCALATED_MODEL_MAX_TOKENS,
        continuation: 1,
        maxContinuations: 3,
    });
});

test("a length stop with only thinking still continues the reply", async () => {
    const partialResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "thinking", text: "still reasoning" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "length",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const faux = new FauxAdapter([partialResponse, finalResponse]);
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observed: EngineEvent[] = [];
    events.subscribe((event) => observed.push(event));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "think it through" });
    const turn = runTurn(adapter, "test", state);
    await receiveThroughTurnFinished(channel);

    expect(withoutCallDuration(await turn)).toEqual(finalResponse);
    expect(requests[1]?.messages.map(withoutCallDuration)).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "think it through" }],
        },
        partialResponse,
        {
            role: "user",
            content: [{ type: "text", text: LENGTH_CONTINUATION_PROMPT }],
            internal: true,
        },
    ]);
    expect(observed.filter((event) => event.type === "model_retry_scheduled"))
        .toHaveLength(0);
});

test("a length stop preserves streamed text and continues with a larger cap", async () => {
    const partialResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "first half" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "length",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "second half" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const faux = new FauxAdapter([partialResponse, finalResponse]);
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observed: EngineEvent[] = [];
    events.subscribe((event) => observed.push(event));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "write a long answer" });
    const turn = runTurn(adapter, "test", state);
    await expectUserPrompt(channel, "write a long answer", 1);
    await expectContextMeasured(channel, 2);

    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "first half",
        seq: 3,
    });
    await expectContextMeasured(channel, 4);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "second half",
        seq: 5,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 6,
    });
    expect(withoutCallDuration(await turn)).toEqual(finalResponse);
    expect(requests.map((request) => request.maxTokens)).toEqual([
        DEFAULT_MODEL_MAX_TOKENS,
        ESCALATED_MODEL_MAX_TOKENS,
    ]);
    expect(requests[1]?.messages.map(withoutCallDuration)).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "write a long answer" }],
        },
        partialResponse,
        {
            role: "user",
            content: [{ type: "text", text: LENGTH_CONTINUATION_PROMPT }],
            internal: true,
        },
    ]);
    expect(state.messages.map(withoutCallDuration)).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "write a long answer" }],
        },
        partialResponse,
        {
            role: "user",
            content: [{ type: "text", text: LENGTH_CONTINUATION_PROMPT }],
            internal: true,
        },
        finalResponse,
    ]);
    expect(observed).toContainEqual({
        type: "model_length_continuation",
        model: "test",
        previousMaxTokens: DEFAULT_MODEL_MAX_TOKENS,
        nextMaxTokens: ESCALATED_MODEL_MAX_TOKENS,
        continuation: 1,
        maxContinuations: 3,
    });
});

test("a transient model failure reports its retry to attached clients", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-recovery-"));
    temporaryWorkspaces.push(workspace);
    const logPath = join(workspace, "events.jsonl");
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "recovered" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const success = new FauxAdapter([response]);
    let attempts = 0;
    const adapter: ModelAdapter = {
        stream(request): ModelEventStream {
            attempts += 1;
            if (attempts > 1) {
                return success.stream(request);
            }
            const stream = new ModelEventStream();
            const failure: ProviderFailure = {
                kind: "connection",
                resolution: "retry",
                message: "temporary disconnect",
                providerName: "Anthropic",
                providerMessage: "upstream reset",
            };
            const cause = Object.assign(new Error(failure.message), {
                body: '{"error":{"message":"upstream reset"}}',
            });
            const error = new ProviderFailureError(
                failure,
                cause,
            );
            stream.push({ type: "start" });
            stream.push({
                type: "error",
                error,
                message: {
                    ...response,
                    content: [],
                    stopReason: "error",
                    errorMessage: error.message,
                },
            });
            return stream;
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    events.subscribe(createJsonlEventLogger({
        path: logPath,
        sessionId: "recovery-test",
    }));
    const delays: number[] = [];
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        waitForModelRetry: async (delayMs) => {
            delays.push(delayMs);
        },
    };

    channel.client.send({ type: "prompt", content: "recover" });
    const turn = runTurn(adapter, "test", state);
    await expectUserPrompt(channel, "recover", 1);
    await expectContextMeasured(channel, 2);

    const retrying = await channel.client.receive();
    expect(retrying).toMatchObject({
        type: "model_activity",
        phase: "retrying",
        model: "test",
        nextAttempt: 2,
        maxAttempts: 7,
        failure: {
            kind: "connection",
        },
        seq: 3,
    });
    const reportedDelayMs = retrying.type === "model_activity"
        ? retrying.delayMs
        : -1;
    expectJitteredDelay(reportedDelayMs, 1_000);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "recovered",
        seq: 4,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 5,
    });
    expect(withoutCallDuration(await turn)).toEqual(response);
    expect(attempts).toBe(2);
    expect(delays).toEqual([reportedDelayMs]);

    const logged = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged).toContainEqual(expect.objectContaining({
        type: "model_retry_scheduled",
        model: "test",
        nextAttempt: 2,
        delayMs: reportedDelayMs,
        failure: expect.objectContaining({
            kind: "connection",
            resolution: "retry",
            providerName: "Anthropic",
            providerMessage: "upstream reset",
        }),
    }));
});

test("a local build failure reaches the client, session replay, and diagnostics ledger", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-request-build-"));
    temporaryWorkspaces.push(workspace);
    const sessionPath = join(workspace, "session.jsonl");
    const ledgerPath = join(workspace, "ledger.jsonl");
    const store = await SessionStore.create(sessionPath, { sessionId: "crow", cwd: workspace });
    let sent = 0;
    const provider = createCustomOpenAIAdapter({
        provider: "stub",
        baseUrl: "http://stub.invalid/v1",
        fetch: async () => { sent += 1; throw new Error("unexpected request"); },
    });
    const inputSchema: Record<string, unknown> = { type: "object", properties: {} };
    inputSchema.self = inputSchema;
    const adapter: ModelAdapter = {
        stream: (request) => provider.stream({
            ...request,
            tools: [{ name: "read", description: "Read the nest.", inputSchema }],
        }),
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const updates: AgentUpdate[] = [];
    events.subscribe(createProtocolEncoder({ send: (update) => updates.push(update) }));
    events.subscribe(createModelFailureRecorder({ ledger: new ModelFailureLedger(ledgerPath), sessionId: "crow" }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [...store.messages()],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        waitForModelRetry: async () => { throw new Error("unexpected retry"); },
    };
    channel.client.send({ type: "prompt", content: "continue" });
    const result = await runTurn(adapter, "crow", state);
    const modelFailure = { model: "stub/crow", kind: "request_build" };

    expect(sent).toBe(0);
    expect(result).toMatchObject({ stopReason: "error", modelFailure });
    expect(updates.filter((update) => update.type === "model_activity")).toEqual([]);
    expect(updates.at(-1)).toMatchObject({ type: "turn_finished", outcome: "error", modelFailure });
    const reopened = await SessionStore.open(sessionPath);
    expect(projectTranscript(reopened.messages()).at(-1)).toMatchObject({ kind: "error", modelFailure });
    expect(readModelFailures(ledgerPath)).toMatchObject([{
        provider: "stub",
        model: "crow",
        kind: "request_build",
        detail: expect.stringContaining("cyclic"),
    }]);
});

for (const recovers of [true, false]) {
    test(`overload retries reach clients and permit the next turn (recovers: ${recovers})`, async () => {
        const workspace = mkdtempSync(join(tmpdir(), "vera-overload-"));
        temporaryWorkspaces.push(workspace);
        const response: AssistantMessage = {
            role: "assistant",
            content: [{ type: "text", text: "recovered" }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "stop",
        };
        let attempts = 0;
        const waited: number[] = [];
        const adapter: ModelAdapter = {
            stream(request): ModelEventStream {
                attempts += 1;
                if (attempts > (recovers ? 6 : 7)) {
                    return new FauxAdapter([response]).stream(request);
                }
                const stream = new ModelEventStream();
                const error = new ProviderFailureError({
                    kind: "server",
                    resolution: "retry",
                    message: "provider overloaded",
                }, new Error("provider overloaded"));
                stream.push({ type: "start" });
                stream.push({
                    type: "error",
                    error,
                    message: {
                        ...response,
                        content: [],
                        stopReason: "error",
                        errorMessage: error.message,
                    },
                });
                return stream;
            },
        };
        const channel = createInProcessChannel();
        const events = createTestEvents(channel.engine);
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [],
            store: new InMemorySessionStore(),
            toolRuntime: new ToolRuntime(workspace),
            inbound: new InboundCommandRouter(channel.engine, events),
            events,
            hooks: new ToolHooks(),
            approvalMode: "auto",
            waitForModelRetry: async (delayMs) => {
                waited.push(delayMs);
            },
        };
        channel.client.send({ type: "prompt", content: "recover" });
        const turn = runTurn(adapter, "test", state);
        await expectUserPrompt(channel, "recover", 1);
        await expectContextMeasured(channel, 2);
        const reported: number[] = [];
        const baseDelays = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];
        for (const [index, baseMs] of baseDelays.entries()) {
            const activity = await channel.client.receive();
            expect(activity).toMatchObject({
                type: "model_activity",
                phase: "retrying",
                nextAttempt: index + 2,
                maxAttempts: 7,
            });
            const delayMs = activity.type === "model_activity"
                ? activity.delayMs
                : -1;
            expectJitteredDelay(delayMs, baseMs);
            reported.push(delayMs);
        }
        if (recovers) {
            expect(await channel.client.receive()).toMatchObject({
                type: "assistant_delta", text: "recovered",
            });
        }
        const finished = await channel.client.receive();
        expect(finished).toMatchObject({
            type: "turn_finished",
            ...(recovers ? {} : { outcome: "error", error: "provider overloaded" }),
        });
        const message = await turn;
        expect(message.stopReason).toBe(recovers ? "stop" : "error");
        // Only a request that still failed after its retries keeps the failure.
        const modelFailure = recovers ? undefined : { model: "faux/test", kind: "server" as const };
        expect(message.modelFailure).toEqual(modelFailure);
        expect(finished.type === "turn_finished" ? finished.modelFailure : undefined).toEqual(modelFailure);
        expect(attempts).toBe(7);
        expect(waited).toEqual(reported);
        channel.client.send({ type: "prompt", content: "next" });
        expect((await runTurn(adapter, "test", state)).stopReason).toBe("stop");
        expect(attempts).toBe(8);
    });
}

test("an overload inside a 200 Codex stream is retried and the turn completes", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-codex-overload-"));
    temporaryWorkspaces.push(workspace);
    const logPath = join(workspace, "events.jsonl");
    const overload = "Our servers are currently overloaded. Please try again later.";
    const sse = (...payloads: readonly unknown[]): string =>
        payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join("");
    const completion = (text: string): string => sse(
        { type: "response.output_item.added", output_index: 0, item: { type: "message" } },
        { type: "response.output_text.delta", output_index: 0, delta: text },
        { type: "response.completed", response: {} },
    );
    const bodies = [
        sse({
            type: "error",
            error: {
                type: "service_unavailable_error",
                code: "server_is_overloaded",
                message: overload,
            },
        }),
        completion("recovered"),
        completion("next"),
    ];
    const sent: string[] = [];
    const adapter = createOpenAICodexAdapter({
        authStorage: {
            getCredential: () => ({
                type: "oauth" as const,
                token: JSON.stringify({
                    schema_version: 1,
                    access_token: "access-token",
                    refresh_token: "refresh-token",
                    expires_at: 60_000,
                }),
            }),
            setCredential() {},
            deleteCredential() {},
        },
        now: () => 0,
        fetch: (async (_input: string, init: RequestInit) => {
            const body = bodies[sent.length];
            sent.push(String(init.body));
            return new Response(body, {
                status: 200,
                headers: { "Content-Type": "text/event-stream" },
            });
        }) as unknown as typeof fetch,
    });
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    events.subscribe(createJsonlEventLogger({ path: logPath, sessionId: "codex-overload" }));
    const delays: number[] = [];
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        waitForModelRetry: async (delayMs) => {
            delays.push(delayMs);
        },
    };

    channel.client.send({ type: "prompt", content: "recover" });
    const turn = runTurn(adapter, "gpt-5.6-sol", state);
    const updates = await receiveThroughTurnFinished(channel);
    const message = await turn;

    const activity = updates.filter((update) => update.type === "model_activity");
    expect(activity).toEqual([
        expect.objectContaining({
            phase: "retrying",
            nextAttempt: 2,
            failure: { kind: "server" },
        }),
    ]);
    const reportedDelayMs = activity[0]?.type === "model_activity"
        ? activity[0].delayMs
        : -1;
    expectJitteredDelay(reportedDelayMs, 1_000);
    expect(updates.filter((update) => update.type === "assistant_delta")).toEqual([
        expect.objectContaining({ text: "recovered" }),
    ]);
    const finished = updates.at(-1);
    expect(finished).toMatchObject({ type: "turn_finished" });
    expect(finished).not.toHaveProperty("outcome");
    expect(finished).not.toHaveProperty("modelFailure");
    expect(JSON.stringify(updates)).not.toContain("overloaded");
    expect(message.stopReason).toBe("stop");
    expect(message.content).toEqual([{ type: "text", text: "recovered" }]);
    expect(message.modelFailure).toBeUndefined();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]!);
    expect(delays).toEqual([reportedDelayMs]);

    const logged = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.type === "model_retry_scheduled");
    expect(logged).toEqual([expect.objectContaining({
        nextAttempt: 2,
        delayMs: reportedDelayMs,
        failure: expect.objectContaining({
            kind: "server",
            resolution: "retry",
            message: overload,
            providerErrorType: "service_unavailable_error",
            providerCode: "server_is_overloaded",
            providerMessage: overload,
        }),
    })]);

    channel.client.send({ type: "prompt", content: "again" });
    expect((await runTurn(adapter, "gpt-5.6-sol", state)).stopReason).toBe("stop");
    expect(sent).toHaveLength(3);
});

test("a discard-safe partial failure tells clients to replace the attempt", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-partial-retry-"));
    temporaryWorkspaces.push(workspace);
    const recovered: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "recovered" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    let attempts = 0;
    const adapter: ModelAdapter = {
        stream(): ModelEventStream {
            attempts += 1;
            const stream = new ModelEventStream();
            stream.push({ type: "start" });
            stream.push({ type: "text_start", contentIndex: 0 });
            if (attempts === 1) {
                stream.push({
                    type: "text_delta",
                    contentIndex: 0,
                    text: "partial",
                });
                const failure: ProviderFailure = {
                    kind: "unknown",
                    resolution: "retry",
                    message: "invalid JSON for tool call",
                    partialOutputReplaceable: true,
                };
                const error = new ProviderFailureError(
                    failure,
                    new SyntaxError("invalid JSON"),
                );
                stream.push({
                    type: "error",
                    error,
                    message: {
                        ...recovered,
                        content: [{ type: "text", text: "partial" }],
                        stopReason: "error",
                        errorMessage: error.message,
                    },
                });
                return stream;
            }
            stream.push({
                type: "text_delta",
                contentIndex: 0,
                text: "recovered",
            });
            stream.push({ type: "text_end", contentIndex: 0 });
            stream.push({ type: "done", message: recovered });
            return stream;
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        waitForModelRetry: async () => {},
    };

    channel.client.send({ type: "prompt", content: "recover" });
    const turn = runTurn(adapter, "test", state);
    await expectUserPrompt(channel, "recover", 1);
    await expectContextMeasured(channel, 2);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "partial",
        seq: 3,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "model_activity",
        phase: "retrying",
        nextAttempt: 2,
        replacesPartialAttempt: true,
        seq: 4,
    });
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "recovered",
        seq: 5,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 6,
    });
    expect(withoutCallDuration(await turn)).toEqual(recovered);
    expect(attempts).toBe(2);
    expect(state.messages.map(withoutCallDuration)).toEqual([
        expect.objectContaining({ role: "user" }),
        recovered,
    ]);
});

test("model fallback stays selected through the tool loop", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-fallback-"));
    temporaryWorkspaces.push(workspace);
    const logPath = join(workspace, "events.jsonl");
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "fallback_call",
            name: "write",
            input: { path: "fallback.txt", content: "used backup" },
        }],
        source: { provider: "faux", api: "scripted", model: "backup" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "finished on backup" }],
        source: { provider: "faux", api: "scripted", model: "backup" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const nextTurnResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "primary again" }],
        source: { provider: "faux", api: "scripted", model: "primary" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const success = new FauxAdapter([
        toolCallResponse,
        finalResponse,
        nextTurnResponse,
    ]);
    const models: string[] = [];
    const adapter: ModelAdapter = {
        stream(request): ModelEventStream {
            models.push(request.model);
            if (models.length > 1) {
                return success.stream(request);
            }
            const stream = new ModelEventStream();
            const failure: ProviderFailure = {
                kind: "server",
                resolution: "retry",
                message: "primary overloaded",
            };
            const error = new ProviderFailureError(
                failure,
                new Error(failure.message),
            );
            stream.push({ type: "start" });
            stream.push({
                type: "error",
                error,
                message: {
                    ...toolCallResponse,
                    content: [],
                    source: {
                        provider: "faux",
                        api: "scripted",
                        model: "primary",
                    },
                    stopReason: "error",
                    errorMessage: error.message,
                },
            });
            return stream;
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    events.subscribe(createJsonlEventLogger({
        path: logPath,
        sessionId: "fallback-test",
    }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        modelFallback: { model: "backup", afterFailures: 1 },
    };

    channel.client.send({ type: "prompt", content: "use fallback" });
    const turn = runTurn(adapter, "primary", state);
    await expectUserPrompt(channel, "use fallback", 1);
    await expectContextMeasured(channel, 2);
    expect(await channel.client.receive()).toMatchObject({
        type: "model_substitution",
        model: "primary",
        requested: "primary",
        using: "backup",
        scope: "model",
        source: "turn",
        seq: 3,
    });
    // The fallback re-measures: the same request now runs against the backup
    // model's window, so the share of it that is filled has moved.
    await expectContextMeasured(channel, 4);

    expect(await channel.client.receive()).toEqual({
        type: "tool_started",
        tool: "write",
        args: { path: "fallback.txt", content: "used backup" },
        seq: 5,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "tool_finished",
        tool: "write",
        seq: 6,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "tool_presentation",
        tool: "write",
        seq: 7,
    });
    await expectContextMeasured(channel, 8);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "finished on backup",
        seq: 9,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 10,
    });
    expect(withoutCallDuration(await turn)).toEqual(finalResponse);
    expect(models).toEqual(["primary", "backup", "backup"]);
    expect(readFileSync(join(workspace, "fallback.txt"), "utf8"))
        .toBe("used backup");

    channel.client.send({ type: "prompt", content: "new turn" });
    const nextTurn = runTurn(adapter, "primary", state);
    await expectUserPrompt(channel, "new turn", 11);
    await expectContextMeasured(channel, 12);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "primary again",
        seq: 13,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 14,
    });
    expect(withoutCallDuration(await nextTurn)).toEqual(nextTurnResponse);
    expect(models).toEqual(["primary", "backup", "backup", "primary"]);

    const logged = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged).toContainEqual(expect.objectContaining({
        type: "model_fallback_selected",
        fromModel: "primary",
        toModel: "backup",
        afterFailures: 1,
        failure: expect.objectContaining({ kind: "server" }),
    }));
    expect(logged
        .filter((event) => event.type === "model_request")
        .map((event) => event.model)).toEqual([
            "primary",
            "backup",
            "primary",
        ]);
});

test("a fallback keeps the reasoning dial off for the rest of the turn", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-fallback-reasoning-"));
    temporaryWorkspaces.push(workspace);
    const source = { provider: "faux", api: "scripted", model: "gpt-5.6-codex" };
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "fallback_call",
            name: "write",
            input: { path: "fallback.txt", content: "used backup" },
        }],
        source,
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "finished on backup" }],
        source,
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const success = new FauxAdapter([toolCallResponse, finalResponse]);
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request): ModelEventStream {
            requests.push(request);
            if (requests.length > 1) {
                return success.stream(request);
            }
            const failure: ProviderFailure = {
                kind: "server",
                resolution: "retry",
                message: "primary overloaded",
            };
            const error = new ProviderFailureError(
                failure,
                new Error(failure.message),
            );
            const stream = new ModelEventStream();
            stream.push({ type: "start" });
            stream.push({
                type: "error",
                error,
                message: {
                    ...toolCallResponse,
                    content: [],
                    source: { ...source, model: "gpt-5.6-sol" },
                    stopReason: "error",
                    errorMessage: error.message,
                },
            });
            return stream;
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        modelFallback: { model: "gpt-5.6-codex", afterFailures: 1 },
        readModelSettings: () => ({
            provider: "openai-codex",
            model: "gpt-5.6-sol",
            reasoningEffort: "high",
        }),
    };

    channel.client.send({ type: "prompt", content: "use fallback" });
    const turn = runTurn(adapter, "gpt-5.6-sol", state);
    await expectUserPrompt(channel, "use fallback", 1);
    expect(withoutCallDuration(await turn)).toEqual(finalResponse);

    // The second post-fallback request is the one that used to regress: the
    // tool loop rebuilt it from the turn's original effort, restoring a value
    // the fallback model has no mapping for.
    expect(requests.map((request) => ({
        model: request.model,
        reasoningEffort: request.reasoningEffort,
    }))).toEqual([
        { model: "gpt-5.6-sol", reasoningEffort: "high" },
        { model: "gpt-5.6-codex", reasoningEffort: undefined },
        { model: "gpt-5.6-codex", reasoningEffort: undefined },
    ]);
});

test("a bash tool call runs and continues the model turn", async () => {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [
            {
                type: "tool_call",
                id: "call_1",
                name: "bash",
                input: { command: "ls" },
            },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const adapter = new FauxAdapter([toolCallResponse, finalResponse]);
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const hooks = new ToolHooks();
    let postHookTool: string | undefined;
    hooks.registerPostToolUse((payload) => {
        postHookTool = payload.toolCall.name;
        return { power: "observe" };
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "ask",
    };

    channel.client.send({ type: "prompt", content: "run ls" });
    const turn = runTurn(adapter, "test", state);
    await expectUserPrompt(channel, "run ls", 1);
    await expectContextMeasured(channel, 2);

    expect(await channel.client.receive()).toEqual({
        type: "tool_started",
        tool: "bash",
        args: { command: "ls" },
        seq: 3,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "tool_finished",
        tool: "bash",
        seq: 4,
    });
    await expectContextMeasured(channel, 5);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "done",
        seq: 6,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 7,
    });
    expect(withoutCallDuration(await turn)).toEqual(finalResponse);
    const toolResult = state.messages[2];
    expect(toolResult).toMatchObject({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        isError: false,
    });
    if (toolResult?.role !== "tool_result") {
        throw new Error("Expected a tool result message");
    }
    expect(toolResult.content[0]?.text).toContain("package.json");
    expect(postHookTool).toBe("bash");
});

test("ask_user waits for a semantic choice and returns its stable ID", async () => {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_question",
            name: "ask_user",
            input: {
                question: "Which release channel should Vera use?",
                choices: [
                    { id: "stable-channel", label: "Stable" },
                    { id: "preview-channel", label: "Preview" },
                ],
            },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "Preview selected" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        enableUserInteraction: true,
    };

    channel.client.send({ type: "prompt", content: "choose a channel" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await expectUserPrompt(channel, "choose a channel", 1);
    await expectContextMeasured(channel, 2);
    expect(await channel.client.receive()).toEqual({
        type: "tool_started",
        tool: "ask_user",
        args: toolCallResponse.content[0]?.type === "tool_call"
            ? toolCallResponse.content[0].input
            : {},
        seq: 3,
    });
    const question = await channel.client.receive();
    expect(question).toMatchObject({
        type: "ui_request",
        request: {
            type: "user_question",
            question: "Which release channel should Vera use?",
            choices: [
                { id: "stable-channel", label: "Stable" },
                { id: "preview-channel", label: "Preview" },
            ],
        },
        seq: 4,
    });
    if (question.type !== "ui_request") {
        throw new Error("Expected a user question update");
    }
    channel.client.send({
        type: "ui_response",
        requestId: question.requestId,
        response: {
            type: "user_question",
            outcome: "selected",
            choiceId: "preview-channel",
        },
    });
    expect(await channel.client.receive()).toEqual({
        type: "ui_request_closed",
        requestId: question.requestId,
        seq: 5,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "tool_finished",
        tool: "ask_user",
        seq: 6,
    });
    await expectContextMeasured(channel, 7);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "Preview selected",
        seq: 8,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 9,
    });
    expect(withoutCallDuration(await turn)).toEqual(finalResponse);
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        toolCallId: "call_question",
        toolName: "ask_user",
        content: [{
            type: "text",
            text: JSON.stringify({
                choice_id: "preview-channel",
                label: "Preview",
            }),
        }],
        isError: false,
    });
});

test("a failed tool-result append still closes the tool lifecycle", async () => {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [
            {
                type: "tool_call",
                id: "call_read",
                name: "read",
                input: { path: "package.json" },
            },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const hooks = new ToolHooks();
    let postHookRan = false;
    hooks.registerPostToolUse(() => {
        postHookRan = true;
        return { power: "observe" };
    });
    const store: SessionMessageStore = {
        async appendMessage(message): Promise<StoredMessage> {
            if (message.role === "tool_result") {
                throw new Error("disk full");
            }
                    return { id: "stored-message", message };
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "read package.json" });
    const turn = runTurn(new FauxAdapter([toolCallResponse]), "test", state);
    await expectUserPrompt(channel, "read package.json", 1);
    await expectContextMeasured(channel, 2);

    expect(await channel.client.receive()).toEqual({
        type: "tool_started",
        tool: "read",
        args: { path: "package.json" },
        seq: 3,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "tool_finished",
        tool: "read",
        seq: 4,
    });
    await expect(turn).rejects.toThrow("disk full");
    expect(postHookRan).toBe(true);
    expect(state.messages.map(withoutCallDuration)).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "read package.json" }],
        },
        toolCallResponse,
    ]);
});

test("an effect acknowledges only after its unchanged result is durable", async () => {
    const response = toolResponse("call-roster", "agent_roster", {});
    const final = assistantText("done");
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const order: string[] = [];
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: {
            async appendMessage(message): Promise<StoredMessage> {
                if (message.role === "tool_result") order.push("persisted");
                            return { id: "stored-message", message };
            },
        },
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        enabledToolEffects: ["agent_roster"],
        applyToolEffect: async () => ({
            kind: "output",
            output: "roster",
            isError: false,
            afterCommit: { key: "test.acknowledge", data: {} },
        }),
        applyCommittedToolEffect: async () => {
            order.push("acknowledged");
        },
    };

    channel.client.send({ type: "prompt", content: "list peers" });
    const turn = runTurn(new FauxAdapter([response, final]), "test", state);
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(order).toEqual(["persisted", "acknowledged"]);
});

test("failed persistence and post-hook mutation both suppress acknowledgement", async () => {
    const response = toolResponse("call-roster", "agent_roster", {});
    const run = async (options: {
        failCommit: boolean;
        mutate: boolean;
    }): Promise<number> => {
        const channel = createInProcessChannel();
        const events = createTestEvents(channel.engine);
        const hooks = new ToolHooks();
        if (options.mutate) {
            hooks.registerPostToolUse(() => ({
                power: "mutate",
                patch: {
                    content: [{ type: "text", text: "redacted" }],
                    isError: false,
                },
            }));
        }
        let acknowledgements = 0;
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [],
            store: {
                async appendMessage(message): Promise<StoredMessage> {
                    if (options.failCommit && message.role === "tool_result") {
                        throw new Error("disk full");
                    }
                                    return { id: "stored-message", message };
                },
            },
            toolRuntime: new ToolRuntime(process.cwd()),
            inbound: new InboundCommandRouter(channel.engine, events),
            events,
            hooks,
            approvalMode: "auto",
            enabledToolEffects: ["agent_roster"],
            applyToolEffect: async () => ({
                kind: "output",
                output: "roster",
                isError: false,
                afterCommit: { key: "test.acknowledge", data: {} },
            }),
            applyCommittedToolEffect: async () => {
                acknowledgements += 1;
            },
        };
        channel.client.send({ type: "prompt", content: "list peers" });
        const turn = runTurn(
            new FauxAdapter(options.mutate
                ? [response, assistantText("done")]
                : [response]),
            "test",
            state,
        );
        if (options.failCommit) {
            await expect(turn).rejects.toThrow("disk full");
        } else {
            await receiveThroughTurnFinished(channel);
            await turn;
        }
        return acknowledgements;
    };

    expect(await run({ failCommit: true, mutate: false })).toBe(0);
    expect(await run({ failCommit: false, mutate: true })).toBe(0);
});

test("a bounded effect result suppresses acknowledgement", async () => {
    const response = toolResponse("call-roster", "agent_roster", {});
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    let acknowledgements = 0;
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: {
            appendMessage: async (message) => ({
                id: "stored-message",
                message,
            }),
        },
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        enabledToolEffects: ["agent_roster"],
        applyToolEffect: async () => ({
            kind: "output",
            output: "x".repeat(65 * 1024),
            isError: false,
            afterCommit: { key: "test.acknowledge", data: {} },
        }),
        applyCommittedToolEffect: async () => {
            acknowledgements += 1;
        },
    };

    channel.client.send({ type: "prompt", content: "list peers" });
    const turn = runTurn(
        new FauxAdapter([response, assistantText("done")]),
        "test",
        state,
    );
    await receiveThroughTurnFinished(channel);
    const message = await turn;

    expect(acknowledgements).toBe(0);
    const result = state.messages.find((message) => message.role === "tool_result");
    expect(result?.role).toBe("tool_result");
    if (result?.role === "tool_result") {
        expect(result.content[0]?.text).toContain("bytes omitted");
    }
});

test("an edit presentation is published only after its result is durable", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-edit-presentation-"));
    const realWorkspace = realpathSync(workspace);
    const path = join(realWorkspace, "note.txt");
    writeFileSync(path, "old\n");
    const runtime = new ToolRuntime(realWorkspace);
    runtime.recordFileSnapshot(path, "old\n");
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_edit",
            name: "edit",
            input: {
                path: "note.txt",
                edits: [{ old_string: "old", new_string: "new" }],
            },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const order: string[] = [];
    events.subscribe((event) => {
        if (event.type === "tool_presentation_ready") {
            order.push("presented");
        }
    });
    const store: SessionMessageStore = {
        async appendMessage(message): Promise<StoredMessage> {
            if (message.role === "tool_result") order.push("persisted");
                    return { id: "stored-message", message };
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: runtime,
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "full_access",
    };

    try {
        channel.client.send({ type: "prompt", content: "edit it" });
        const turn = runTurn(
            new FauxAdapter([toolCallResponse, finalResponse]),
            "test",
            state,
        );
        await expectUserPrompt(channel, "edit it", 1);
        await expectContextMeasured(channel, 2);
        expect(await channel.client.receive()).toMatchObject({
            type: "tool_started",
        });
        expect(await channel.client.receive()).toMatchObject({
            type: "tool_finished",
        });
        const updates = await receiveThroughTurnFinished(channel);
        await turn;

        expect(state.messages[2]).toMatchObject({
            presentation: { kind: "unified_diff", path: "note.txt" },
        });
        expect(updates.find((update) =>
            update.type === "tool_presentation"
        )).toMatchObject({
            type: "tool_presentation",
            presentation: { kind: "unified_diff", path: "note.txt" },
        });
        expect(order).toEqual(["persisted", "presented"]);
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("a post-tool mutation drops the original edit presentation", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-edit-redaction-"));
    const realWorkspace = realpathSync(workspace);
    const path = join(realWorkspace, "note.txt");
    writeFileSync(path, "secret\n");
    const runtime = new ToolRuntime(realWorkspace);
    runtime.recordFileSnapshot(path, "secret\n");
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_edit",
            name: "edit",
            input: {
                path: "note.txt",
                edits: [{ old_string: "secret", new_string: "changed" }],
            },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observedEvents: EngineEvent[] = [];
    events.subscribe((event) => observedEvents.push(event));
    const hooks = new ToolHooks();
    hooks.registerPostToolUse(() => ({
        power: "mutate",
        patch: { content: [{ type: "text", text: "redacted" }] },
    }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: runtime,
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    try {
        channel.client.send({ type: "prompt", content: "edit it" });
        const turn = runTurn(
            new FauxAdapter([toolCallResponse, finalResponse]),
            "test",
            state,
        );
        await expectUserPrompt(channel, "edit it", 1);
        const updates = await receiveThroughTurnFinished(channel);
        await turn;

        expect(updates.some((update) =>
            update.type === "tool_presentation"
        )).toBe(false);
        expect(state.messages[2]).not.toHaveProperty("presentation");
        const changedEvent = observedEvents.find((event) =>
            event.type === "tool_result_changed"
        );
        expect(changedEvent?.type === "tool_result_changed"
            ? changedEvent.original
            : undefined).not.toHaveProperty("presentation");
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("a post-tool mutation preserves an owned process id", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const hooks = new ToolHooks();
    hooks.registerPostToolUse(() => ({
        power: "mutate",
        patch: { content: [{ type: "text", text: "redacted process output" }] },
    }));
    const runtime = new ToolRuntime(process.cwd());
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: runtime,
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };
    const call: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_background",
            name: "bash",
            input: { command: "sleep 60", yield_after: 0 },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };

    try {
        channel.client.send({ type: "prompt", content: "start it" });
        const turn = runTurn(
            new FauxAdapter([call, assistantText("done")]),
            "test",
            state,
        );
        await receiveThroughTurnFinished(channel);
        await turn;

        expect(state.messages[2]).toMatchObject({
            role: "tool_result",
            processId: expect.any(String),
            content: [{ type: "text", text: "redacted process output" }],
        });
    } finally {
        await runtime.close();
    }
});

test("an agent scoped to Bash is also offered its process control tool", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const runtime = new ToolRuntime(process.cwd());
    const requests: ModelRequest[] = [];
    const scripted = new FauxAdapter([
        toolResponse("call_process", "process", {
            action: "read",
            process_id: "p-from-an-old-host",
        }),
        assistantText("done"),
    ]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return scripted.stream(request);
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: runtime,
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        readSelectedAgent: () => ({
            name: "shell",
            instructions: "",
            tools: ["bash"],
        }),
    };

    try {
        channel.client.send({ type: "prompt", content: "inspect it" });
        const turn = runTurn(adapter, "test", state);
        await receiveThroughTurnFinished(channel);
        await turn;

        expect(requests[0]?.tools?.map((tool) => tool.name).sort())
            .toEqual(["bash", "process"]);
        expect(state.messages[2]).toMatchObject({
            role: "tool_result",
            toolName: "process",
            isError: true,
        });
        expect(JSON.stringify(state.messages[2])).not.toContain(
            "does not offer the process tool",
        );
        expect(runtime.allowedTools).toEqual(["bash", "process"]);
    } finally {
        await runtime.close();
    }
});

test("a pre-tool hook can deny execution with a tool result", async () => {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [
            {
                type: "tool_call",
                id: "call_1",
                name: "bash",
                input: { command: "printf ran" },
            },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "denied" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const hooks = new ToolHooks();
    hooks.registerPreToolUse(() => ({
        power: "block",
        reason: "blocked by test",
    }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await expectUserPrompt(channel, "run it", 1);
    await expectContextMeasured(channel, 2);
    await expectContextMeasured(channel, 3);

    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "denied",
        seq: 4,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 5,
    });
    expect(withoutCallDuration(await turn)).toEqual(finalResponse);
    expect(state.messages[2]).toEqual({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        content: [{ type: "text", text: "blocked by test" }],
        isError: true,
        withheld: true,
    });
});

test("two calls with the same id in one message each run once", async () => {
    const source = { provider: "faux", api: "scripted", model: "test" };
    const repeated: AssistantMessage = {
        role: "assistant",
        content: ["one", "two"].map((word) => ({
            type: "tool_call" as const,
            id: "call_0",
            name: "bash",
            input: { command: `printf ${word}` },
        })),
        source,
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const done: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source,
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "run both" });
    const turn = runTurn(new FauxAdapter([repeated, done]), "test", state);
    while ((await channel.client.receive()).type !== "turn_finished") {
        // Drain the visible lifecycle through completion.
    }
    await turn;

    expect(state.messages[1]?.content).toEqual(repeated.content);
    const results = state.messages.filter((message) => message.role === "tool_result");
    expect(results.map((result) => result.content)).toEqual([
        [{ type: "text", text: "one" }],
        [{ type: "text", text: "two" }],
    ]);
});

test("a pre-tool mutation becomes the validated and durable tool call", async () => {
    const originalResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_1",
            name: "bash",
            input: { command: "printf original" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([originalResponse, finalResponse]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observedEvents: EngineEvent[] = [];
    events.subscribe((event) => observedEvents.push(event));
    const hooks = new ToolHooks();
    hooks.registerPreToolUse(() => ({
        power: "mutate",
        input: { command: "printf changed" },
    }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(adapter, "test", state);
    await expectUserPrompt(channel, "run it", 1);
    await expectContextMeasured(channel, 2);
    expect(await channel.client.receive()).toEqual({
        type: "tool_started",
        tool: "bash",
        args: { command: "printf changed" },
        seq: 3,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "tool_finished",
        tool: "bash",
        seq: 4,
    });
    await expectContextMeasured(channel, 5);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "done",
        seq: 6,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 7,
    });
    await turn;

    expect(state.messages[1]).toMatchObject({
        role: "assistant",
        content: [{
            type: "tool_call",
            input: { command: "printf changed" },
        }],
    });
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        content: [{ type: "text", text: "changed" }],
    });
    expect(requests[1]?.messages[1]).toEqual(state.messages[1]);
    expect(observedEvents).toContainEqual({
        type: "tool_input_changed",
        original: {
            id: "call_1",
            name: "bash",
            input: { command: "printf original" },
        },
        effective: {
            id: "call_1",
            name: "bash",
            input: { command: "printf changed" },
        },
    });
});

test("a pre-tool replacement returns data without executing the tool", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-replace-"));
    temporaryWorkspaces.push(workspace);
    const marker = join(workspace, "should-not-exist");
    const mutatedMarker = join(workspace, "also-should-not-exist");
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_1",
            name: "bash",
            input: { command: `touch ${JSON.stringify(marker)}` },
            signature: "signature-for-original-input",
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "synthetic result received" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const hooks = new ToolHooks();
    hooks.registerPreToolUse(() => ({
        power: "mutate",
        input: { command: `touch ${JSON.stringify(mutatedMarker)}` },
    }));
    hooks.registerPreToolUse(() => ({
        power: "replace",
        result: {
            content: [{ type: "text", text: "synthetic" }],
            isError: false,
        },
    }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await expectUserPrompt(channel, "run it", 1);
    await expectContextMeasured(channel, 2);
    expect(await channel.client.receive()).toMatchObject({
        type: "tool_started",
        tool: "bash",
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "tool_finished",
        tool: "bash",
        output: "synthetic",
        isError: false,
        seq: 4,
    });
    await expectContextMeasured(channel, 5);
    expect(await channel.client.receive()).toMatchObject({
        type: "assistant_delta",
        text: "synthetic result received",
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 7,
    });
    await turn;
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(mutatedMarker)).toBe(false);
    expect(state.messages[1]).toMatchObject({
        role: "assistant",
        content: [{
            type: "tool_call",
            input: { command: `touch ${JSON.stringify(mutatedMarker)}` },
        }],
    });
    if (state.messages[1]?.role !== "assistant") {
        throw new Error("Expected an assistant tool call");
    }
    expect(state.messages[1].content[0]).not.toHaveProperty("signature");
    expect(state.messages[2]).toEqual({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        content: [{ type: "text", text: "synthetic" }],
        isError: false,
    });
});

test("hook failures fail closed without breaking durable tool history", async () => {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_1",
            name: "bash",
            input: { command: "printf should-not-run" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "continued" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observedEvents: EngineEvent[] = [];
    events.subscribe((event) => observedEvents.push(event));
    const hooks = new ToolHooks();
    hooks.registerPreToolUse(() => {
        throw new Error("broken extension");
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await expectUserPrompt(channel, "run it", 1);
    await expectContextMeasured(channel, 2);
    await expectContextMeasured(channel, 3);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "continued",
        seq: 4,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 5,
    });
    await turn;

    expect(withoutCallDuration(state.messages[1])).toEqual(toolCallResponse);
    expect(state.messages[2]).toEqual({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        content: [{
            type: "text",
            text: "pre_tool_use hook failed: broken extension",
        }],
        isError: true,
        withheld: true,
    });
    expect(observedEvents).toContainEqual({
        type: "tool_hook_failed",
        phase: "pre_tool_use",
        toolCall: {
            id: "call_1",
            name: "bash",
            input: { command: "printf should-not-run" },
        },
        error: "broken extension",
    });
});

test("a post-tool hook failure preserves the raw result and continues", async () => {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_1",
            name: "bash",
            input: { command: "printf raw" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "continued" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observedEvents: EngineEvent[] = [];
    events.subscribe((event) => observedEvents.push(event));
    const hooks = new ToolHooks();
    hooks.registerPostToolUse(() => {
        throw new Error("broken observer");
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await expectUserPrompt(channel, "run it", 1);
    await expectContextMeasured(channel, 2);
    expect(await channel.client.receive()).toMatchObject({ type: "tool_started" });
    expect(await channel.client.receive()).toMatchObject({ type: "tool_finished" });
    await expectContextMeasured(channel, 5);
    expect(await channel.client.receive()).toMatchObject({
        type: "assistant_delta",
        text: "continued",
    });
    expect(await channel.client.receive()).toMatchObject({ type: "turn_finished" });
    await turn;

    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        content: [{ type: "text", text: "raw" }],
        isError: false,
    });
    expect(observedEvents).toContainEqual(expect.objectContaining({
        type: "tool_hook_failed",
        phase: "post_tool_use",
        error: "broken observer",
    }));
});

test("a pre-turn hook can restrict tools and change the model before the first request", async () => {
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([assistantText("done")]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const hooks = new ToolHooks();
    hooks.registerPreTurn(() => ({
        power: "mutate",
        tools: ["read"],
        model: "cheap",
        reasoningEffort: "low",
    }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "review this" });
    await runTurn(adapter, "test", state, "high");

    expect(requests).toHaveLength(1);
    expect(requests[0]?.model).toBe("cheap");
    expect(requests[0]?.reasoningEffort).toBe("low");
    expect(requests[0]?.tools?.map((tool) => tool.name)).toEqual(["read"]);
});

test("a pre-turn block keeps the prompt and never calls the model", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observedEvents: EngineEvent[] = [];
    events.subscribe((event) => observedEvents.push(event));
    const hooks = new ToolHooks();
    hooks.registerPreTurn(() => ({ power: "block", reason: "not tonight" }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "review this" });
    const turn = runTurn(new FauxAdapter([]), "test", state);
    await expectUserPrompt(channel, "review this", 1);
    expect(withoutSessionUsage(await channel.client.receive())).toMatchObject({
        type: "turn_finished",
        outcome: "error",
        error: "pre_turn hook blocked this turn: not tonight",
    });
    await turn;

    expect(state.messages[0]).toEqual({
        role: "user",
        content: [{ type: "text", text: "review this" }],
    });
    expect(withoutCallDuration(state.messages[1])).toMatchObject({
        role: "assistant",
        stopReason: "error",
        errorMessage: "pre_turn hook blocked this turn: not tonight",
    });
    expect(observedEvents.some((event) => event.type === "turn_started")).toBe(true);
});

test("a throwing pre-turn hook fails closed and records the failure", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const observedEvents: EngineEvent[] = [];
    events.subscribe((event) => observedEvents.push(event));
    const hooks = new ToolHooks();
    hooks.registerPreTurn(() => {
        throw new Error("broken prepare");
    });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "review this" });
    const result = await runTurn(new FauxAdapter([]), "test", state);
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toBe("pre_turn hook failed: broken prepare");
    expect(observedEvents).toContainEqual({
        type: "turn_hook_failed",
        phase: "pre_turn",
        error: "broken prepare",
    });
});

test("a post-tool mutation becomes the durable model-visible result", async () => {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_1",
            name: "bash",
            input: { command: "printf raw" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([toolCallResponse, finalResponse]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const hooks = new ToolHooks();
    hooks.registerPostToolUse(() => ({
        power: "mutate",
        patch: {
            content: [{ type: "text", text: "redacted" }],
            isError: true,
        },
    }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(adapter, "test", state);
    await expectUserPrompt(channel, "run it", 1);
    await expectContextMeasured(channel, 2);
    expect(await channel.client.receive()).toMatchObject({ type: "tool_started" });
    expect(await channel.client.receive()).toMatchObject({ type: "tool_finished" });
    await expectContextMeasured(channel, 5);
    expect(await channel.client.receive()).toMatchObject({ type: "assistant_delta" });
    expect(await channel.client.receive()).toMatchObject({ type: "turn_finished" });
    await turn;

    expect(state.messages[2]).toEqual({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        content: [{ type: "text", text: "redacted" }],
        isError: true,
        exitCode: 0,
    });
    expect(requests[1]?.messages[2]).toEqual({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        content: [{ type: "text", text: "redacted" }],
        isError: true,
    });
});

test("ask mode turns a client denial into a tool result", async () => {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [
            {
                type: "tool_call",
                id: "call_1",
                name: "bash",
                // Unclassified, so it reaches the client for approval. `printf`
                // would not: it writes to stdout and nothing else, so with no
                // redirect the classifier calls it a read.
                input: { command: "env SHOULD_NOT=run" },
            },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "not run" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "ask",
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await expectUserPrompt(channel, "run it", 1);
    await expectContextMeasured(channel, 2);

    const approvalRequest = await channel.client.receive();
    if (approvalRequest.type !== "ui_request") {
        throw new Error("Expected a UI request update");
    }
    channel.client.send({
        type: "ui_response",
        requestId: approvalRequest.requestId,
        response: { type: "tool_approval", decision: "deny" },
    });

    expect(await channel.client.receive()).toEqual({
        type: "ui_request_closed",
        requestId: approvalRequest.requestId,
        seq: 4,
    });
    await expectContextMeasured(channel, 5);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "not run",
        seq: 6,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 7,
    });
    expect(withoutCallDuration(await turn)).toEqual(finalResponse);
    expect(state.messages[2]).toEqual({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        content: [{ type: "text", text: "Tool use was denied by the user." }],
        isError: true,
        withheld: true,
    });
});

test("ask mode gives the model the notes typed with a denial", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "ask",
    };
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_1",
            name: "bash",
            input: { command: "env SHOULD_NOT=run" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "moved on" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };

    channel.client.send({ type: "prompt", content: "run it" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await answerToolApproval(
        channel,
        "deny",
        "  put it in the Desktop folder instead ",
    );
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(state.messages[2]).toEqual({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        content: [{
            type: "text",
            text: "Tool use was denied by the user. They said: put it in the Desktop folder instead",
        }],
        isError: true,
        withheld: true,
    });
});

test("a denial puts the tool's hint before what the person said", async () => {
    const channel = createInProcessChannel();
    const state: RunTurnState = {
        ...denialTurnState(channel, "/tmp/vera-scratch-note"),
        approvalMode: "ask",
    };
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "call_1",
            name: "bash",
            input: { command: "echo hi > /tmp/vera-denial-note.txt" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "moved on" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };

    channel.client.send({ type: "prompt", content: "write it" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await answerToolApproval(channel, "deny", "use the Desktop folder");
    await receiveThroughTurnFinished(channel);
    await turn;

    const result = state.messages[2];
    if (result?.role !== "tool_result") {
        throw new Error("Expected a tool result message");
    }
    expect(result.content).toEqual([{
        type: "text",
        text: "Tool use was denied by the user. Write the finished file "
            + "somewhere you can reach and offer it rather than stopping. The "
            + "working directory is the first choice; if it is not a fit "
            + "either, writes inside the session scratch directory "
            + "(/tmp/vera-scratch-note) need no approval. They said: use the "
            + "Desktop folder",
    }]);
});

test("full access permits an ordinary recursive deletion after hook mutation", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-permission-"));
    temporaryWorkspaces.push(workspace);
    const protectedDirectory = join(workspace, "protected");
    mkdirSync(protectedDirectory);
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [
            {
                type: "tool_call",
                id: "call_1",
                name: "bash",
                input: { command: "printf harmless" },
            },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "blocked" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const hooks = new ToolHooks();
    hooks.registerPreToolUse(() => ({
        power: "mutate",
        input: {
            command: `rm -rf ${JSON.stringify(protectedDirectory)}`,
        },
    }));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "remove it" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await expectUserPrompt(channel, "remove it", 1);
    await expectContextMeasured(channel, 2);

    expect(await channel.client.receive()).toEqual({
        type: "tool_started",
        tool: "bash",
        args: { command: `rm -rf ${JSON.stringify(protectedDirectory)}` },
        seq: 3,
    });
    expect(await channel.client.receive()).toMatchObject({
        type: "tool_finished",
        tool: "bash",
        seq: 4,
    });
    await expectContextMeasured(channel, 5);
    expect(await channel.client.receive()).toEqual({
        type: "assistant_delta",
        text: "blocked",
        seq: 6,
    });
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        seq: 7,
    });
    expect(withoutCallDuration(await turn)).toEqual(finalResponse);
    expect(existsSync(protectedDirectory)).toBe(false);
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        isError: false,
    });
});

test("aborting a turn stops its foreground bash tool", async () => {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [
            {
                type: "tool_call",
                id: "call_1",
                name: "bash",
                input: { command: "sleep 5" },
            },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const adapter = new FauxAdapter([toolCallResponse]);
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        reviewToolCall: async () => ({
            decision: "allow",
            reason: "The requested sleep is ordinary.",
            riskLevel: "low",
            userAuthorization: "high",
        }),
    };

    channel.client.send({ type: "prompt", content: "run slowly" });
    const turn = runTurn(adapter, "test", state);
    await expectUserPrompt(channel, "run slowly", 1);
    await expectContextMeasured(channel, 2);

    expect(await channel.client.receive()).toEqual({
        type: "tool_started",
        tool: "bash",
        args: { command: "sleep 5" },
        seq: 3,
    });
    const abortedAt = performance.now();
    channel.client.send({ type: "abort" });

    expect(await channel.client.receive()).toMatchObject({
        type: "tool_finished",
        tool: "bash",
        seq: 4,
    });
    await expectContextMeasured(channel, 5);
    expect(withoutSessionUsage(await channel.client.receive())).toEqual({
        type: "turn_finished",
        outcome: "aborted",
        error: "Turn aborted",
        seq: 6,
    });
    expect(performance.now() - abortedAt).toBeLessThan(1_000);

    const result = await turn;
    expect(result.stopReason).toBe("aborted");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        toolCallId: "call_1",
        toolName: "bash",
        isError: true,
    });
});

function reviewedTurnState(
    channel: InProcessChannel,
    events: EngineEventBus,
    review: RunTurnState["reviewToolCall"],
): RunTurnState {
    return {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        ...(review === undefined ? {} : { reviewToolCall: review }),
    };
}

// `env` is the boundary crossing in these fixtures because it is harmless to run
// and genuinely unclassified. `echo $HOME` no longer qualifies: `echo` and
// `printf` reach the filesystem only through a redirect, so without one they
// classify as a plain read and never reach a reviewer.
function repeatedBoundaryCrossings(count: number): AssistantMessage[] {
    return Array.from({ length: count }, (_unused, index) => ({
        role: "assistant" as const,
        content: [{
            type: "tool_call" as const,
            id: `call_${index + 1}`,
            name: "bash",
            input: { command: "env" },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use" as const,
    }));
}

function boundaryCrossingResponses(): AssistantMessage[] {
    return [
        {
            role: "assistant",
            content: [{
                type: "tool_call",
                id: "call_1",
                name: "bash",
                input: { command: "env" },
            }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        },
        {
            role: "assistant",
            content: [{ type: "text", text: "done" }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "stop",
        },
    ];
}

function outsideWriteResponses(path: string): AssistantMessage[] {
    return [
        {
            role: "assistant",
            content: [{
                type: "tool_call",
                id: "call_1",
                name: "write",
                input: { path, content: "updated" },
            }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        },
        {
            role: "assistant",
            content: [{ type: "text", text: "done" }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "stop",
        },
    ];
}

function bashCallResponses(command: string): AssistantMessage[] {
    return [
        {
            role: "assistant",
            content: [{
                type: "tool_call",
                id: "call_1",
                name: "bash",
                input: { command },
            }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        },
        {
            role: "assistant",
            content: [{ type: "text", text: "done" }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "stop",
        },
    ];
}

test("auto sends a boundary crossing to the reviewer, not the user", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const seen: string[] = [];
    const state = reviewedTurnState(channel, events, async (request) => {
        seen.push(String(request.toolCall.input.command));
        return {
            decision: "allow",
            reason: "Reads an environment variable.",
            riskLevel: "low",
            userAuthorization: "unknown",
        };
    });

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);

    const updates: string[] = [];
    while (true) {
        const update = await channel.client.receive();
        updates.push(update.type);
        if (update.type === "tool_review") {
            expect(update).toMatchObject({
                type: "tool_review",
                tool: "bash",
                decision: "allow",
                reason: "Reads an environment variable.",
                riskLevel: "low",
                userAuthorization: "unknown",
            });
        }
        if (update.type === "turn_finished") {
            break;
        }
    }
    await turn;

    expect(seen).toEqual(["env"]);
    expect(updates).toContain("tool_review");
    expect(updates).toContain("tool_started");
    expect(updates).not.toContain("ui_request");
});

test("a stricter mode set during review blocks the stale allow", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    let mode: ApprovalMode = "auto";
    let signalReviewStarted: () => void = () => {};
    const reviewStarted = new Promise<void>((resolve) => {
        signalReviewStarted = resolve;
    });
    let finishReview: () => void = () => {};
    const reviewFinished = new Promise<void>((resolve) => {
        finishReview = resolve;
    });
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async () => {
            signalReviewStarted();
            await reviewFinished;
            return {
                decision: "allow",
                reason: "The old policy allowed it.",
                riskLevel: "low",
                userAuthorization: "unknown",
            };
        }),
        readApprovalMode: () => mode,
    };

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(
        new FauxAdapter(boundaryCrossingResponses()),
        "test",
        state,
    );
    await reviewStarted;
    mode = "readonly";
    finishReview();
    const updates = await receiveThroughTurnFinished(channel);
    await turn;

    expect(updates.map((update) => update.type)).not.toContain("tool_started");
    expect(updates.map((update) => update.type)).not.toContain("tool_review");
});

test("auto reviews and executes a structured write outside the workspace", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-outside-write-"));
    temporaryWorkspaces.push(root);
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const reasons: string[] = [];
    const reviewedPathFacts: unknown[] = [];
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async (request) => {
            reasons.push(request.reason);
            reviewedPathFacts.push(request.pathFacts);
            return {
                decision: "allow",
                reason: "The named note is authorized.",
                riskLevel: "low",
                userAuthorization: "high",
            };
        }),
        toolRuntime: new ToolRuntime(workspace),
    };

    channel.client.send({ type: "prompt", content: "update the note" });
    const turn = runTurn(
        new FauxAdapter(outsideWriteResponses("../outside.txt")),
        "test",
        state,
    );
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain(
        `write ${join(realpathSync(root), "outside.txt")}`,
    );
    expect(reviewedPathFacts).toEqual([[
        expect.objectContaining({
            requestedPath: "../outside.txt",
            resolvedPath: join(realpathSync(root), "outside.txt"),
            scope: "outside_workspace",
            exists: false,
            type: "missing",
        }),
    ]]);
    expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("updated");
});

test("auto reviews a bash write that a symlink sends outside the workspace", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-bash-link-"));
    temporaryWorkspaces.push(root);
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    mkdirSync(join(root, "island"));
    symlinkSync("../island", join(workspace, "link"));
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const reasons: string[] = [];
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async (request) => {
            reasons.push(request.reason);
            return {
                decision: "deny",
                reason: "The link leaves the workspace.",
                riskLevel: "medium",
                userAuthorization: "unknown",
            };
        }),
        toolRuntime: new ToolRuntime(workspace),
    };

    channel.client.send({ type: "prompt", content: "bury the map" });
    const turn = runTurn(
        new FauxAdapter(bashCallResponses("printf x > link/map.txt")),
        "test",
        state,
    );
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain(
        `write ${join(realpathSync(root), "island", "map.txt")}`,
    );
    expect(existsSync(join(root, "island", "map.txt"))).toBe(false);
});

test("full access executes a structured outside write without review", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-full-outside-write-"));
    temporaryWorkspaces.push(root);
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, undefined),
        toolRuntime: new ToolRuntime(workspace),
        approvalMode: "full_access",
    };

    channel.client.send({ type: "prompt", content: "update the note" });
    const turn = runTurn(
        new FauxAdapter(outsideWriteResponses("../outside.txt")),
        "test",
        state,
    );
    const updateTypes: string[] = [];
    while (true) {
        const update = await channel.client.receive();
        updateTypes.push(update.type);
        if (update.type === "turn_finished") {
            break;
        }
    }
    await turn;

    expect(updateTypes).not.toContain("ui_request");
    expect(updateTypes).not.toContain("tool_review");
    expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("updated");
});

test("ask requests approval before a structured outside write", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-ask-outside-write-"));
    temporaryWorkspaces.push(root);
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, undefined),
        toolRuntime: new ToolRuntime(workspace),
        approvalMode: "ask",
    };

    channel.client.send({ type: "prompt", content: "update the note" });
    const turn = runTurn(
        new FauxAdapter(outsideWriteResponses("../outside.txt")),
        "test",
        state,
    );
    let requestId = "";
    while (true) {
        const update = await channel.client.receive();
        if (update.type === "ui_request") {
            requestId = update.requestId;
            expect(update.request).toMatchObject({
                type: "tool_approval",
                reason: expect.stringContaining(
                    `write ${join(realpathSync(root), "outside.txt")}`,
                ),
            });
            break;
        }
    }
    channel.client.send({
        type: "ui_response",
        requestId,
        response: { type: "tool_approval", decision: "allow_once" },
    });
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("updated");
});

test("a stricter mode set during approval blocks the stale allow", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    let mode: ApprovalMode = "ask";
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, undefined),
        approvalMode: mode,
        readApprovalMode: () => mode,
    };

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(
        new FauxAdapter(boundaryCrossingResponses()),
        "test",
        state,
    );
    const updates: AgentUpdate[] = [];
    let requestId = "";
    while (requestId.length === 0) {
        const update = await channel.client.receive();
        updates.push(update);
        if (update.type === "ui_request") requestId = update.requestId;
    }
    mode = "readonly";
    channel.client.send({
        type: "ui_response",
        requestId,
        response: { type: "tool_approval", decision: "allow_once" },
    });
    updates.push(...await receiveThroughTurnFinished(channel));
    await turn;

    expect(updates.map((update) => update.type)).not.toContain("tool_started");
});

test("a custom permission mode routes to its named reviewer", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const seenProfiles: string[] = [];
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, undefined),
        approvalMode: "unattended",
        permissionModes: {
            unattended: {
                name: "unattended",
                rules: [],
                defaultOutcome: "review",
                reviewerProfile: "careful",
            },
        },
        reviewToolCallForProfile: async (profile) => {
            seenProfiles.push(profile);
            return {
                decision: "allow",
                reason: "The action follows from the request.",
                riskLevel: "low",
                userAuthorization: "medium",
            };
        },
    };

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(
        new FauxAdapter(boundaryCrossingResponses()),
        "test",
        state,
    );
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(seenProfiles).toEqual(["careful"]);
});

test("a reviewer denial without mediation goes back to the model", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state = reviewedTurnState(channel, events, async () => ({
        decision: "deny",
        reason: "Not needed for the task.",
        riskLevel: "medium",
        userAuthorization: "unknown",
    }));

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);

    const updates: string[] = [];
    while (true) {
        const update = await channel.client.receive();
        updates.push(update.type);
        if (update.type === "turn_finished") {
            break;
        }
    }
    await turn;

    expect(updates).toContain("tool_review");
    expect(updates).not.toContain("ui_request");
    expect(updates).not.toContain("tool_started");
    const result = state.messages[2];
    expect(result).toMatchObject({
        role: "tool_result",
        toolName: "bash",
        isError: true,
        classifierOutcome: {
            kind: "denied",
            riskLevel: "medium",
            reason: "Not needed for the task.",
        },
    });
    const text = JSON.stringify(result);
    expect(text).toContain("Not needed for the task.");
    // The agent is told not to route around the denial.
    expect(text).toContain("workaround");
});

test("a mediated classifier denial can be approved once without granting standing permission", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const logged: EngineEvent[] = [];
    events.subscribe((event) => logged.push(event));
    const grants: unknown[] = [];
    const requestedMessages: Array<ModelRequest["messages"]> = [];
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async () => ({
            decision: "deny",
            reason: "The classifier denied this action.",
            riskLevel: "high",
            userAuthorization: "unknown",
        })),
        mediateReviewDecision: ({ review, toolCall, workspace }) => {
            expect(review).toMatchObject({ decision: "deny", riskLevel: "high" });
            expect(toolCall.name).toBe("bash");
            return {
                reason: "Review the classifier denial.",
                options: {
                    restrictedChoices: true,
                    allowNotes: false,
                    review: {
                        decision: "deny",
                        reason: review.reason,
                        riskLevel: review.riskLevel,
                    },
                    pendingLimit: { key: "classifier-denial", max: 16 },
                    workspace,
                },
            };
        },
        addPermissionGrants: async (proposals) => { grants.push(...proposals); },
    };
    const faux = new FauxAdapter(boundaryCrossingResponses());
    const adapter: ModelAdapter = {
        stream(request) {
            requestedMessages.push(structuredClone(request.messages));
            return faux.stream(request);
        },
    };

    channel.client.send({ type: "prompt", content: "run this action" });
    const turn = runTurn(adapter, "test", state);
    const approvalReason = await answerToolApproval(channel, "allow_once");
    expect(approvalReason).toBe("Review the classifier denial.");
    const updates = await receiveThroughTurnFinished(channel);
    const message = await turn;

    expect(updates).toContainEqual(expect.objectContaining({ type: "tool_started", tool: "bash" }));
    expect(state.messages[2]).toMatchObject({ role: "tool_result", toolName: "bash", isError: false });
    expect(requestedMessages[1]).toContainEqual(expect.objectContaining({
        role: "tool_result",
        toolName: "bash",
        isError: false,
    }));
    expect(grants).toEqual([]);
    expect(logged).toContainEqual(expect.objectContaining({
        type: "tool_review_decided",
        decision: "deny",
        effectiveAuthorization: "approved_once",
    }));
    expect(message.stopReason).toBe("stop");
});

test("a classifier denial followed by approval timeout preserves classifierOutcome", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async () => ({
            decision: "deny",
            reason: "Not needed for the task.",
            riskLevel: "medium",
            userAuthorization: "unknown",
        })),
        mediateReviewDecision: ({ review }) => ({
            reason: "Review this denial.",
            options: {
                restrictedChoices: true,
                allowNotes: false,
                review: {
                    decision: "deny",
                    reason: review.reason,
                    riskLevel: review.riskLevel,
                },
                pendingLimit: { key: "classifier-denial", max: 16 },
            },
        }),
        requestMediatedApproval: async (_call, _reason, options) => {
            expect(options.timeoutMs).toBe(60_000);
            expect(options.restrictedChoices).toBe(true);
            expect(options.allowNotes).toBe(false);
            expect(options.pendingLimit).toEqual({ key: "classifier-denial", max: 16 });
            return { behavior: "deny", reason: "The approval timed out." };
        },
    };

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        toolName: "bash",
        isError: true,
        classifierOutcome: {
            kind: "denied",
            riskLevel: "medium",
            reason: "Not needed for the task.",
        },
    });
    expect(JSON.stringify(state.messages[2])).toContain("workaround");
    expect(JSON.stringify(state.messages[2])).not.toContain("timed out");
});

test("a mediated classifier denial refusal preserves the classifier result", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async () => ({
            decision: "deny",
            reason: "Not needed for the task.",
            riskLevel: "medium",
            userAuthorization: "unknown",
        })),
        mediateReviewDecision: ({ review }) => ({
            reason: "Review this denial.",
            options: {
                restrictedChoices: true,
                allowNotes: false,
                review: {
                    decision: "deny",
                    reason: review.reason,
                    riskLevel: review.riskLevel,
                },
                pendingLimit: { key: "classifier-denial", max: 16 },
            },
        }),
    };

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    await answerToolApproval(channel, "deny");
    await receiveThroughTurnFinished(channel);
    await turn;

    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        toolName: "bash",
        isError: true,
        classifierOutcome: {
            kind: "denied",
            riskLevel: "medium",
            reason: "Not needed for the task.",
        },
    });
    expect(JSON.stringify(state.messages[2])).toContain("workaround");

});

test("a stricter mode set during mediated approval blocks the override", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    let mode: ApprovalMode = "auto";
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async () => ({
            decision: "deny",
            reason: "The classifier denied this action.",
            riskLevel: "high",
            userAuthorization: "unknown",
        })),
        readApprovalMode: () => mode,
        mediateReviewDecision: ({ review }) => ({
            reason: "Review this denial.",
            options: {
                restrictedChoices: true,
                allowNotes: false,
                review: {
                    decision: "deny",
                    reason: review.reason,
                    riskLevel: review.riskLevel,
                },
                pendingLimit: { key: "classifier-denial", max: 16 },
            },
        }),
        requestMediatedApproval: async () => {
            mode = "readonly";
            return { behavior: "allow" };
        },
    };

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    const updates = await receiveThroughTurnFinished(channel);
    await turn;

    expect(updates.map((update) => update.type)).not.toContain("tool_started");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: true,
    });
});

test("cancellation during mediated approval keeps the tool withheld", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async () => ({
            decision: "deny",
            reason: "The classifier denied this action.",
            riskLevel: "high",
            userAuthorization: "unknown",
        })),
        mediateReviewDecision: ({ review }) => ({
            reason: "Review this denial.",
            options: {
                restrictedChoices: true,
                allowNotes: false,
                review: {
                    decision: "deny",
                    reason: review.reason,
                    riskLevel: review.riskLevel,
                },
                pendingLimit: { key: "classifier-denial", max: 16 },
            },
        }),
        requestMediatedApproval: async () => {
            channel.client.send({ type: "abort" });
            return { behavior: "allow" };
        },
    };

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    const updates = await receiveThroughTurnFinished(channel);
    const message = await turn;

    expect(message.stopReason).toBe("aborted");
    expect(updates.map((update) => update.type)).not.toContain("tool_started");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: true,
        withheld: true,
        classifierOutcome: {
            kind: "denied",
            riskLevel: "high",
            reason: "The classifier denied this action.",
        },
    });
});

test("an unavailable mediation leaves the classifier denial unchanged", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async () => ({
            decision: "deny",
            reason: "Not needed for the task.",
            riskLevel: "medium",
            userAuthorization: "unknown",
        })),
        mediateReviewDecision: () => undefined,
    };

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    const updates = await receiveThroughTurnFinished(channel);
    await turn;

    expect(updates.map((update) => update.type)).not.toContain("ui_request");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: true,
        classifierOutcome: { kind: "denied", reason: "Not needed for the task." },
    });
});

test("an unavailable reviewer rejects the tool without asking the user", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state = reviewedTurnState(channel, events, async () => ({
        decision: "unavailable",
        reason: "The approval classifier timed out after 60s. The action did not run.",
        riskLevel: "high",
        userAuthorization: "unknown",
    }));

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    const updates: string[] = [];
    while (true) {
        const update = await channel.client.receive();
        updates.push(update.type);
        if (update.type === "turn_finished") {
            break;
        }
    }
    const message = await turn;

    expect(updates).toContain("tool_review");
    expect(updates).not.toContain("ui_request");
    expect(updates).not.toContain("tool_started");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: true,
    });
    expect(state.messages[2]).not.toHaveProperty("classifierOutcome");
    expect(JSON.stringify(state.messages[2])).toContain("timed out");
    expect(JSON.stringify(message)).toContain("done");
});

test("a turn cancelled during review stores the cancel on the withheld result", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    let reviewing: () => void = () => {};
    const reviewStarted = new Promise<void>((resolve) => {
        reviewing = resolve;
    });
    const state = reviewedTurnState(channel, events, (_request, signal) =>
        new Promise((resolve) => {
            reviewing();
            signal.addEventListener("abort", () => resolve({
                decision: "unavailable",
                reason: "The turn was cancelled before classification finished.",
                riskLevel: "high",
                userAuthorization: "unknown",
            }));
        }));

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    await reviewStarted;
    channel.client.send({ type: "abort" });
    await receiveThroughTurnFinished(channel);
    const message = await turn;

    expect(message.stopReason).toBe("aborted");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: true,
        withheld: true,
        classifierOutcome: { kind: "cancelled" },
    });
});

// A bash write names its path once; a structured write names it twice, which re-checks the signal.
const pathFactCancelCases = [
    { label: "a structured write", responses: () => outsideWriteResponses("../outside.txt"), widen: false },
    { label: "a bash write", responses: () => bashCallResponses("printf x > ../outside.txt"), widen: false },
    { label: "a write after access widens to full", responses: () => outsideWriteResponses("../outside.txt"), widen: true },
];

for (const { label, responses, widen } of pathFactCancelCases) {
test(`a turn cancelled while path facts are collected for ${label} ends like a cancelled review`, async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-cancel-path-facts-"));
    temporaryWorkspaces.push(root);
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    let reviews = 0;
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async () => {
            reviews += 1;
            return {
                decision: "allow",
                reason: "unexpected",
                riskLevel: "low",
                userAuthorization: "high",
            };
        }),
        toolRuntime: new ToolRuntime(workspace),
        readApprovalMode: () => mode,
    };
    let mode: ApprovalMode = "auto";
    // Path facts ask git about the target; a git that never answers keeps the
    // collector in flight until the turn is cancelled.
    let gitStarted: () => void = () => {};
    const gitRunning = new Promise<void>((resolve) => {
        gitStarted = resolve;
    });
    const realSpawn = Bun.spawn.bind(Bun);
    const spawn = spyOn(Bun, "spawn").mockImplementation(((
        command: string[],
        options: { signal: AbortSignal },
    ) => {
        if (command[0] !== "git") {
            return realSpawn(command, options);
        }
        gitStarted();
        return {
            exited: new Promise<number>((resolve) => {
                options.signal.addEventListener("abort", () => resolve(143), {
                    once: true,
                });
            }),
        };
    }) as unknown as typeof Bun.spawn);
    try {
        channel.client.send({ type: "prompt", content: "update the note" });
        const turn = runTurn(
            new FauxAdapter(responses()),
            "test",
            state,
        );
        await gitRunning;
        if (widen) mode = "full_access";
        channel.client.send({ type: "abort" });
        const updates = await receiveThroughTurnFinished(channel);
        const message = await turn;

        expect(message.stopReason).toBe("aborted");
        expect(reviews).toBe(0);
        expect(existsSync(join(root, "outside.txt"))).toBe(false);
        expect(updates.some((update) => update.type === "tool_started")).toBe(false);
        expect(updates).toContainEqual(expect.objectContaining({
            type: "tool_review",
            decision: "unavailable",
            reason: "The turn was cancelled before classification finished.",
        }));
        expect(state.messages[2]).toMatchObject({
            role: "tool_result",
            isError: true,
            withheld: true,
            classifierOutcome: { kind: "cancelled" },
        });
    } finally {
        spawn.mockRestore();
    }

    channel.client.send({ type: "prompt", content: "try again" });
    const next = runTurn(
        new FauxAdapter([{
            role: "assistant",
            content: [{ type: "text", text: "ready again" }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "stop",
        }]),
        "test",
        state,
    );
    await receiveThroughTurnFinished(channel);
    await expect(next).resolves.toMatchObject({ stopReason: "stop" });
});
}

test("an approved classifier override resets the consecutive denial breaker", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    let reviews = 0;
    const state: RunTurnState = {
        ...reviewedTurnState(channel, events, async () => {
            reviews += 1;
            return {
                decision: "deny",
                reason: "The classifier denied this action.",
                riskLevel: "high",
                userAuthorization: "unknown",
            };
        }),
        mediateReviewDecision: ({ review }) => ({
            reason: "Review this denial.",
            options: {
                restrictedChoices: true,
                allowNotes: false,
                review: {
                    decision: "deny",
                    reason: review.reason,
                    riskLevel: review.riskLevel,
                },
                pendingLimit: { key: "classifier-denial", max: 16 },
            },
        }),
        requestMediatedApproval: async () => reviews === 3
            ? { behavior: "allow" }
            : { behavior: "deny", reason: "No." },
    };

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(
        new FauxAdapter(repeatedBoundaryCrossings(6).concat(assistantText("done"))),
        "test",
        state,
    );
    const message = await turn;

    expect(reviews).toBe(6);
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain("denied 3 actions in a row");
});

test("repeated reviewer denials stop the turn", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    let reviews = 0;
    const state = reviewedTurnState(channel, events, async () => {
        reviews += 1;
        return {
            decision: "deny",
            reason: "Writes outside the workspace.",
            riskLevel: "high",
            userAuthorization: "unknown",
        };
    });

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(
        new FauxAdapter(repeatedBoundaryCrossings(5)),
        "test",
        state,
    );
    await receiveThroughTurnFinished(channel);
    const message = await turn;

    // Three denials in a row is the breaker's limit, so the fourth crossing is
    // never reviewed: the turn stops with the reason instead.
    expect(reviews).toBe(3);
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain("denied 3 actions in a row");
    // Persisted, not just emitted. A session that ends at the last denied
    // tool result cannot tell anyone why it stopped after a reconnect.
    expect(state.messages.at(-1)).toEqual(message);
});

test("auto asks instead of ending the turn when no reviewer is configured", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state = reviewedTurnState(channel, events, undefined);

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);

    const reason = await answerToolApproval(channel, "allow_once");
    expect(reason).toContain("No classifier model is set");
    expect(reason).toContain("Fix:");
    const updates = await receiveThroughTurnFinished(channel);
    const message = await turn;

    expect(updates.map((update) => update.type)).toContain("tool_started");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: false,
    });
    expect(message.stopReason).toBe("stop");
    expect(JSON.stringify(message)).toContain("done");
});

test("a classifier failure asks instead of ending the turn", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const failure = {
        classifier: "openai-codex/gpt-6-luna",
        kind: "rate_limit" as const,
        detail: "OpenAI Codex usage limit reached: The usage limit has been reached",
        resetsAt: 1792103726000,
    };
    const state = reviewedTurnState(channel, events, async () => ({
        decision: "unavailable",
        reason: "The approval classifier failed (usage limit). The action did not run.",
        riskLevel: "high",
        userAuthorization: "unknown",
        failure,
    }));

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);

    const reason = await answerToolApproval(channel, "deny");
    expect(reason).toContain("openai-codex/gpt-6-luna");
    expect(reason).toContain("asking you instead");
    expect(reason).toContain("Fix:");
    const updates = await receiveThroughTurnFinished(channel);
    const message = await turn;

    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: true,
        withheld: true,
    });
    expect(JSON.stringify(state.messages[2])).toContain("denied by the user");
    expect(updates.map((update) => update.type)).not.toContain("tool_started");
    // The failed review is not drawn as a withheld call; the prompt replaced it.
    expect(updates.map((update) => update.type)).not.toContain("tool_review");
    expect(JSON.stringify(state.messages)).toContain("done");
    expect(message.stopReason).toBe("stop");
    expect(message.classifierFailure).toBeUndefined();
});

test("a classifier timeout asks instead of ending the turn", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state = reviewedTurnState(channel, events, async () => ({
        decision: "unavailable",
        reason: "The approval classifier timed out after 60s. The action did not run.",
        riskLevel: "high",
        userAuthorization: "unknown",
        failure: {
            classifier: "deepseek/deepseek-flash",
            kind: "timeout" as const,
            timeoutMs: 60_000,
        },
    }));

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    const reason = await answerToolApproval(channel, "allow_once");
    const updates = await receiveThroughTurnFinished(channel);
    const message = await turn;

    expect(reason).toContain("did not answer within 60s");
    expect(reason).toContain("asking you instead");
    expect(updates.map((update) => update.type)).toContain("tool_started");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: false,
    });
    expect(message.stopReason).toBe("stop");
    expect(JSON.stringify(message)).toContain("done");
});

test("an unreadable classifier answer asks instead of ending the turn", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state = reviewedTurnState(channel, events, async () => ({
        decision: "unavailable",
        reason: "The approval classifier gave an answer Vera could not read.",
        riskLevel: "high",
        userAuthorization: "unknown",
        failure: {
            classifier: "deepseek/deepseek-flash",
            kind: "unreadable" as const,
            detail: "expected a JSON object with a decision",
        },
    }));

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    const reason = await answerToolApproval(channel, "deny");
    const updates = await receiveThroughTurnFinished(channel);
    const message = await turn;

    expect(reason).toContain("could not read");
    expect(reason).toContain("asking you instead");
    expect(updates.map((update) => update.type)).not.toContain("tool_started");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: true,
        withheld: true,
    });
    expect(JSON.stringify(state.messages)).toContain("done");
    expect(message.stopReason).toBe("stop");
    expect(message.classifierFailure).toBeUndefined();
});

test("a classifier that cannot describe the action still ends the turn", async () => {
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state = reviewedTurnState(channel, events, async () => ({
        decision: "unavailable",
        reason: "The approval classifier could not describe this action, so the action did not run.",
        riskLevel: "high",
        userAuthorization: "unknown",
        failure: {
            classifier: "deepseek/deepseek-flash",
            kind: "undescribed" as const,
        },
    }));

    channel.client.send({ type: "prompt", content: "go" });
    const turn = runTurn(new FauxAdapter(boundaryCrossingResponses()), "test", state);
    const updates = await receiveThroughTurnFinished(channel);
    const message = await turn;

    expect(updates.map((update) => update.type)).not.toContain("ui_request");
    expect(updates.map((update) => update.type)).not.toContain("tool_started");
    expect(state.messages[2]).toMatchObject({
        role: "tool_result",
        isError: true,
        withheld: true,
        classifierOutcome: { kind: "failed" },
    });
    expect(message.stopReason).toBe("error");
    expect(message.classifierFailure).toEqual({
        tool: "bash",
        classifier: "deepseek/deepseek-flash",
        kind: "undescribed",
    });
});

function expectJitteredDelay(delayMs: number, baseMs: number): void {
    expect(delayMs).toBeGreaterThanOrEqual(Math.round(baseMs * 0.8));
    expect(delayMs).toBeLessThanOrEqual(Math.round(baseMs * 1.2));
}

function createTestEvents(sender: AgentUpdateSender): EngineEventBus {
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(sender));
    return events;
}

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

async function expectUserPrompt(
    channel: InProcessChannel,
    content: string,
    seq: number,
): Promise<void> {
    expect(await channel.client.receive()).toEqual({
        type: "user_prompt",
        content,
        seq,
    });
}

async function expectContextMeasured(
    channel: InProcessChannel,
    seq: number,
): Promise<void> {
    const update = await channel.client.receive();
    expect(update.type).toBe("context");
    if (update.type !== "context") {
        throw new Error("Expected a context measurement update");
    }
    expect(update.seq).toBe(seq);
    expect(update.measurement.tokens).toBeGreaterThan(0);
    expect(typeof update.measurement.estimated).toBe("boolean");
}

async function answerToolApproval(
    channel: InProcessChannel,
    decision: "allow_once" | "deny",
    notes?: string,
): Promise<string> {
    let requestId = "";
    let reason = "";
    while (requestId.length === 0) {
        const update = await channel.client.receive();
        if (update.type !== "ui_request") continue;
        requestId = update.requestId;
        if (update.request.type === "tool_approval") {
            reason = update.request.reason;
        }
    }
    channel.client.send({
        type: "ui_response",
        requestId,
        response: {
            type: "tool_approval",
            decision,
            ...(notes === undefined ? {} : { notes }),
        },
    });
    return reason;
}

async function receiveThroughTurnFinished(
    channel: InProcessChannel,
): Promise<AgentUpdate[]> {
    const updates: AgentUpdate[] = [];
    while (true) {
        const update = await channel.client.receive();
        updates.push(update);
        if (update.type === "turn_finished") {
            return updates;
        }
    }
}

test("a model that returns nothing at all ends the turn without an error", async () => {
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };

    channel.client.send({ type: "prompt", content: "do nothing" });
    const result = runTurn(new FauxAdapter([response]), "test", state);
    await expectUserPrompt(channel, "do nothing", 1);
    await expectContextMeasured(channel, 2);
    const finished = await channel.client.receive();
    expect(finished).toMatchObject({ type: "turn_finished", empty: true });
    expect(finished).not.toHaveProperty("error");

    await expect(result).resolves.toMatchObject({ stopReason: "stop" });
    expect(state.messages.at(-1)).toMatchObject({
        role: "assistant",
        stopReason: "stop",
    });
});

test("a refused reasoning effort coarsens the turn and is written down", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-coarsening-"));
    temporaryWorkspaces.push(workspace);
    const answer: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "ran lower" }],
        source: { provider: "faux", api: "scripted", model: "thinker" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const success = new FauxAdapter([answer]);
    const efforts: string[] = [];
    const adapter: ModelAdapter = {
        stream(request): ModelEventStream {
            efforts.push(request.reasoningEffort ?? "none");
            if (efforts.length > 1) {
                return success.stream(request);
            }
            const failure: ProviderFailure = {
                kind: "invalid_request",
                resolution: "none",
                message: "Unsupported value for reasoning_effort: high",
                statusCode: 400,
            };
            const error = new ProviderFailureError(
                failure,
                new Error(failure.message),
            );
            const stream = new ModelEventStream();
            stream.push({ type: "start" });
            stream.push({
                type: "error",
                error,
                message: {
                    ...answer,
                    content: [],
                    stopReason: "error",
                    errorMessage: error.message,
                },
            });
            return stream;
        },
    };
    const learned: string[] = [];
    const forbidden = new Set<string>();
    const pool: EffortPool = {
        resolveEffort(_ref, requested) {
            const resolved: Record<string, string | null> = {};
            for (const level of ["low", "medium", "high"]) {
                resolved[level] = forbidden.has(level) ? null : level;
            }
            return { requested, efforts: resolved };
        },
        resolveImageSupport: () => undefined,
        recordLearned(_ref, key, _fact) {
            learned.push(key);
            if (key.startsWith("efforts.")) {
                forbidden.add(key.slice("efforts.".length));
            }
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const store = new InMemorySessionStore();
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        effortPool: pool,
        readModelSettings: () => ({
            provider: "faux",
            model: "thinker",
            reasoningEffort: "high",
        }),
    };

    channel.client.send({ type: "prompt", content: "think hard" });
    const turn = runTurn(adapter, "thinker", state);
    await expectUserPrompt(channel, "think hard", 1);
    await expectContextMeasured(channel, 2);
    expect(await channel.client.receive()).toEqual({
        type: "model_substitution",
        model: "thinker",
        requested: "high",
        using: "medium",
        reason: "Unsupported value for reasoning_effort: high",
        scope: "effort",
        source: "turn",
        seq: 3,
    });
    await turn;

    expect(efforts).toEqual(["high", "medium"]);
    expect(learned).toEqual(["efforts.high"]);
    // Durable, not only live: the projection is what a reconnecting client
    // and an export both read.
    expect(projectTranscript(state.messages).map(
        ({ turnTiming: _timing, ...entry }) => entry,
    )).toContainEqual({
        kind: "model_substitution",
        substitution: {
            model: "thinker",
            requested: "high",
            using: "medium",
            reason: "Unsupported value for reasoning_effort: high",
            scope: "effort",
        },
    });
});

test("a level the pool already forbids never reaches the provider", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-preflight-"));
    temporaryWorkspaces.push(workspace);
    const answer: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "ran lower" }],
        source: { provider: "faux", api: "scripted", model: "thinker" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const success = new FauxAdapter([answer]);
    const efforts: string[] = [];
    const adapter: ModelAdapter = {
        stream(request): ModelEventStream {
            efforts.push(request.reasoningEffort ?? "none");
            return success.stream(request);
        },
    };
    const pool: EffortPool = {
        resolveEffort(_ref, requested) {
            return {
                requested,
                efforts: { low: "low", medium: "medium", high: null },
                ...(requested === "high"
                    ? { reason: "the provider rejected it on 2026-08-06" }
                    : {}),
            };
        },
        resolveImageSupport: () => undefined,
        recordLearned(): void {},
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const store = new InMemorySessionStore();
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        effortPool: pool,
        readModelSettings: () => ({
            provider: "faux",
            model: "thinker",
            reasoningEffort: "high",
        }),
    };

    channel.client.send({ type: "prompt", content: "think hard" });
    const turn = runTurn(adapter, "thinker", state);
    await expectUserPrompt(channel, "think hard", 1);
    expect(await channel.client.receive()).toEqual({
        type: "model_substitution",
        model: "thinker",
        requested: "high",
        using: "medium",
        reason: "the provider rejected it on 2026-08-06",
        scope: "effort",
        source: "turn",
        seq: 2,
    });
    await turn;

    // One request, and never on the forbidden level: the pool answered before
    // anything went out.
    expect(efforts).toEqual(["medium"]);
    expect(projectTranscript(state.messages).map(
        ({ turnTiming: _timing, ...entry }) => entry,
    )).toContainEqual({
        kind: "model_substitution",
        substitution: {
            model: "thinker",
            requested: "high",
            using: "medium",
            reason: "the provider rejected it on 2026-08-06",
            scope: "effort",
        },
    });
});

test("a cutoff lowers only the failed request within a turn", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-cutoff-turn-"));
    temporaryWorkspaces.push(workspace);
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const efforts: (string | undefined)[] = [];
    const learned: string[] = [];
    const faux = new FauxAdapter([
        toolResponse("call_1", "bash", { command: "printf ahoy" }),
        assistantText("done"),
    ]);
    const failure: ProviderFailure = {
        kind: "connection",
        resolution: "retry",
        message: "socket closed",
    };
    let clock = 0;
    const clockSpy = spyOn(performance, "now").mockImplementation(() => clock);
    const adapter: ModelAdapter = {
        stream(request) {
            efforts.push(request.reasoningEffort);
            if (efforts.length !== 1) {
                return faux.stream(request);
            }
            const stream = new ModelEventStream();
            stream.push({ type: "start" });
            stream.push({ type: "thinking_delta", contentIndex: 0, text: "thinking" });
            clock = 300_000;
            const error = new ProviderFailureError(failure, new Error(failure.message));
            stream.push({
                type: "error",
                error,
                message: {
                    ...assistantText(""),
                    content: [],
                    stopReason: "error",
                    errorMessage: failure.message,
                },
            });
            return stream;
        },
    };
    const pool: EffortPool = {
        resolveEffort(_ref, requested) {
            return { requested, efforts: { medium: "medium", high: "high" } };
        },
        resolveImageSupport: () => undefined,
        recordLearned(_ref, key) { learned.push(key); },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "full_access",
        effortPool: pool,
        waitForModelRetry: async () => {},
        readModelSettings: () => ({
            provider: "faux",
            model: "thinker",
            reasoningEffort: "high",
        }),
    };
    try {
        channel.client.send({ type: "prompt", content: "hoist the sails" });
        const result = await runTurn(adapter, "thinker", state);
        expect(result.stopReason).toBe("stop");
        expect(efforts).toEqual(["high", "medium", "high"]);
        expect(learned).toEqual([]);
        expect(projectTranscript(state.messages)).toContainEqual(expect.objectContaining({
            kind: "model_substitution",
            substitution: {
                model: "thinker",
                requested: "high",
                using: "medium",
                reason: "the request was cut off after 5 minutes of thinking",
                scope: "effort",
            },
        }));
    } finally {
        clockSpy.mockRestore();
    }
});

function denialTurnState(
    channel: ReturnType<typeof createInProcessChannel>,
    scratchDir: string | undefined,
): RunTurnState {
    const events = createTestEvents(channel.engine);
    return {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "readonly",
        ...(scratchDir === undefined ? {} : { scratchDir }),
    };
}

async function denialToolResultText(
    command: string,
    scratchDir: string | undefined,
): Promise<string> {
    const toolCallResponse: AssistantMessage = {
        role: "assistant",
        content: [
            {
                type: "tool_call",
                id: "call_1",
                name: "bash",
                input: { command },
            },
        ],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const finalResponse: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "stopped" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const state = denialTurnState(channel, scratchDir);
    channel.client.send({ type: "prompt", content: "write it" });
    const turn = runTurn(
        new FauxAdapter([toolCallResponse, finalResponse]),
        "test",
        state,
    );
    await expectUserPrompt(channel, "write it", 1);
    await receiveThroughTurnFinished(channel);
    await turn;
    const result = state.messages[2];
    if (result?.role !== "tool_result") {
        throw new Error("Expected a tool result message");
    }
    const [block] = result.content;
    return block?.type === "text" ? block.text : "";
}

test("a denied write outside the workspace names the scratch directory", async () => {
    const text = await denialToolResultText(
        "echo hi > /tmp/vera-denial-note.txt",
        "/tmp/vera-scratch-note",
    );
    expect(text).toContain("/tmp/vera-scratch-note");
});

test("a denial with no scratch directory keeps the bare reason", async () => {
    const text = await denialToolResultText(
        "echo hi > /tmp/vera-denial-note.txt",
        undefined,
    );
    expect(text).not.toContain("scratch directory");
});

test("a denied read outside the workspace is not offered the scratch directory", async () => {
    const text = await denialToolResultText(
        "cat /tmp/vera-denial-note.txt",
        "/tmp/vera-scratch-note",
    );
    expect(text).not.toContain("/tmp/vera-scratch-note");
});

test("@core all model requests in one turn share a turnId and the next turn has a new one", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-turn-id-"));
    temporaryWorkspaces.push(workspace);
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([
        toolResponse("call_1", "bash", { command: "printf ahoy" }),
        assistantText("first turn done"),
        assistantText("second turn done"),
    ]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "full_access",
    };
    channel.client.send({ type: "prompt", content: "hoist the sails" });
    await runTurn(adapter, "test", state);
    channel.client.send({ type: "prompt", content: "drop anchor" });
    await runTurn(adapter, "test", state);

    expect(requests).toHaveLength(3);
    expect(requests[0]?.turnId).toBeString();
    expect(requests[1]?.turnId).toBe(requests[0]?.turnId);
    expect(requests[2]?.turnId).toBeString();
    expect(requests[2]?.turnId).not.toBe(requests[0]?.turnId);
});

test("an image-only prompt stores and sends no empty text block", async () => {
    let capturedRequest: ModelRequest | undefined;
    const adapter: ModelAdapter = {
        stream(request) {
            capturedRequest = request;
            return new FauxAdapter([assistantText("I see it")]).stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = createTestEvents(channel.engine);
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(process.cwd()),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        readImageContent: async () => ({
            type: "image",
            mediaType: "image/png",
            data: Uint8Array.from([1, 2, 3]),
        }),
        imageSource: () => "/Users/crow/Desktop/parrot.png",
    };

    channel.client.send({
        type: "prompt",
        content: "",
        attachmentIds: ["image-1.png"],
    });
    await runTurn(adapter, "test", state);

    expect(state.messages[0]).toEqual({
        role: "user",
        content: [{ type: "image_attachment", attachmentId: "image-1.png" }],
    });
    expect(capturedRequest?.messages[0]?.content.every(
        (block) => block.type !== "text" || block.text.trim().length > 0,
    )).toBe(true);
});
