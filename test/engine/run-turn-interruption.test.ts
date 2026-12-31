import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EngineEventBus } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { createProtocolEncoder, type AgentUpdate } from "../../src/engine/protocol.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { offerInterruptingTurnMessage, setTurnMessageAnchorRecorder } from "../../src/engine/turn-message-slot.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter, type ModelRequest } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool, ToolExecutionResult } from "../../src/tools/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

test("@core an interrupted turn persists partial output and a separate tool-free reply", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-turn-interrupt-"));
    try {
        const path = join(workspace, "session.jsonl");
        const store = await SessionStore.create(path, { sessionId: "turn-interrupt", cwd: workspace });
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        const updates: AgentUpdate[] = [];
        const protocol = createProtocolEncoder({ send: (update) => updates.push(update) }, undefined, () => store.projectedHarnessMessages());
        events.subscribe(protocol);
        const router = new InboundCommandRouter(channel.engine, events);
        const hooks = new ToolHooks();
        let endingHooks = 0;
        let toolsStarted = 0;
        hooks.registerTurnEnding(() => { endingHooks += 1; return { power: "observe" }; });
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [], store, inbound: router, events, hooks,
            toolRuntime: new ToolRuntime(workspace), approvalMode: "auto",
        };
        setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
            await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
            protocol.checkpoint(state.messages, store.activeMessageStamps());
        });
        const requests: ModelRequest[] = [];
        const closing: AssistantMessage = {
            role: "assistant",
            source: { provider: "faux", api: "scripted", model: "test" },
            content: [
                { type: "text", text: "A short handoff" },
                { type: "tool_call", id: "late", name: "bash", input: { command: "not executed" } },
            ],
            usage: emptyUsage(),
            stopReason: "tool_use",
        };
        const adapter: ModelAdapter = {
            stream(request) {
                requests.push(request);
                if (requests.length === 1) {
                    const stream = new ModelEventStream();
                    stream.push({ type: "start" });
                    stream.push({ type: "text_start", contentIndex: 0 });
                    stream.push({ type: "text_delta", contentIndex: 0, text: "Partial work" });
                    return stream;
                }
                return new FauxAdapter([closing]).stream(request);
            },
        };
        events.subscribe((event) => {
            if (event.type === "tool_execution_started") toolsStarted += 1;
            if (event.type === "model_stream" && event.event.type === "text_delta" && event.event.text === "Partial work") {
                expect(offerInterruptingTurnMessage(router, { text: "Provide a short handoff", transcript: "Work interrupted" }, Date.now() + 5_000)).toBe(true);
            }
        });
        channel.client.send({ type: "prompt", content: "work" });
        await runTurn(adapter, "test", state);
        expect(requests).toHaveLength(2);
        expect(requests[0]?.signal?.aborted).toBe(true);
        expect(requests[1]?.tools).toEqual([]);
        expect(requests[1]?.messages.slice(0, requests[0]?.messages.length)).toEqual([...(requests[0]?.messages ?? [])]);
        expect(endingHooks).toBe(0);
        expect(toolsStarted).toBe(0);
        expect(updates.filter((update) => update.type === "turn_finished")).toHaveLength(1);
        const checkpoint = updates.findIndex((update) => update.type === "history"
            && update.entries.some((entry) => entry.kind === "harness" && entry.text === "Work interrupted"));
        const closingDelta = updates.findIndex((update) => update.type === "assistant_delta" && update.text === "A short handoff");
        expect(checkpoint).toBeGreaterThanOrEqual(0);
        expect(closingDelta).toBeGreaterThan(checkpoint);
        const reopened = await SessionStore.open(path);
        const assistants = reopened.messages().filter((message) => message.role === "assistant");
        expect(assistants).toHaveLength(2);
        expect(assistants[0]).toMatchObject({ stopReason: "aborted", content: [{ type: "text", text: "Partial work" }] });
        expect(assistants[1]?.content).toContainEqual({ type: "text", text: "A short handoff" });
        expect(reopened.projectedHarnessMessages().map((message) => message.text)).toEqual(["Work interrupted"]);
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("@core closing output is published only after append and append failure is reported", async () => {
    for (const fail of [false, true]) {
        const workspace = mkdtempSync(join(tmpdir(), "vera-close-append-"));
        const release = Promise.withResolvers<void>();
        try {
            const path = join(workspace, "session.jsonl");
            const store = await SessionStore.create(path, { sessionId: `close-append-${fail}`, cwd: workspace });
            const append = store.appendMessage.bind(store);
            const entered = Promise.withResolvers<void>();
            store.appendMessage = async (message, options) => {
                if (message.role === "assistant" && message.content.some((block) => block.type === "text" && block.text === "Saved closing")) {
                    entered.resolve();
                    await release.promise;
                    if (fail) throw new Error("injected append failure");
                }
                return append(message, options);
            };
            const channel = createInProcessChannel();
            const events = new EngineEventBus();
            const updates: AgentUpdate[] = [];
            const protocol = createProtocolEncoder({ send: (update) => updates.push(update) }, undefined, () => store.projectedHarnessMessages());
            events.subscribe(protocol);
            const router = new InboundCommandRouter(channel.engine, events);
            const state: RunTurnState = {
                turnRole: "lead",
                messages: [], store, inbound: router, events, hooks: new ToolHooks(),
                toolRuntime: new ToolRuntime(workspace), approvalMode: "auto", loadOptionalContext: false,
            };
            setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
                await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
                protocol.checkpoint(state.messages, store.activeMessageStamps());
            });
            const first: AssistantMessage = {
                role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
                content: [{ type: "text", text: "Partial work" }], usage: emptyUsage(), stopReason: "stop",
            };
            const closing: AssistantMessage = { ...first, content: [{ type: "text", text: "Saved closing" }] };
            events.subscribe((event) => {
                if (event.type === "model_stream" && event.event.type === "text_delta" && event.event.text === "Partial work") {
                    expect(offerInterruptingTurnMessage(router, { text: "Close", transcript: "Interrupted" }, Date.now() + 1_000)).toBe(true);
                }
            });
            channel.client.send({ type: "prompt", content: "work" });
            const turn = runTurn(new FauxAdapter([first, closing]), "test", state);
            await entered.promise;
            expect(updates.some((update) => update.type === "assistant_delta" && update.text === "Saved closing")).toBe(false);
            expect(JSON.stringify((await SessionStore.open(path)).messages())).not.toContain("Saved closing");
            release.resolve();
            const result = await turn;
            const reopened = await SessionStore.open(path);
            expect(JSON.stringify(reopened.messages()).includes("Saved closing")).toBe(!fail);
            expect(updates.some((update) => update.type === "assistant_delta" && update.text === "Saved closing")).toBe(!fail);
            expect(updates.some((update) => update.type === "notice" && update.key === "turn_message_save_failed")).toBe(fail);
            expect(result.stopReason).toBe(fail ? "aborted" : "stop");
            expect(router.timelineBlocked()).toBe(false);
            expect(updates.filter((update) => update.type === "turn_finished")).toHaveLength(1);
            expect(reopened.projectedHarnessMessages().map((message) => message.text)).toEqual(["Interrupted"]);
            protocol.checkpoint(state.messages, store.activeMessageStamps());
            const history = updates.at(-1);
            expect(history?.type).toBe("history");
            expect(JSON.stringify(history).includes("Saved closing")).toBe(!fail);
        } finally {
            release.resolve();
            rmSync(workspace, { recursive: true, force: true });
        }
    }
});

test("@core interruption cancels a foreground tool and prevents later hooks and tools", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-tool-interrupt-"));
    try {
        const store = await SessionStore.create(join(workspace, "session.jsonl"), { sessionId: "tool-interrupt", cwd: workspace });
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        const router = new InboundCommandRouter(channel.engine, events);
        const hooks = new ToolHooks();
        const started = Promise.withResolvers<AbortSignal>();
        let postHooks = 0;
        let startedTools = 0;
        hooks.registerPostToolUse(() => { postHooks += 1; return { power: "observe" }; });
        const tool: RegisteredTool = {
            definition: { name: "test_gate", description: "Wait for cancellation.", inputSchema: { type: "object", properties: {} } },
            async execute(_input, _runtime, signal) {
                startedTools += 1;
                started.resolve(signal);
                await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
                return { kind: "output", output: "Stopped partial tool work", isError: false };
            },
        };
        const request: AssistantMessage = {
            role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
            content: [
                { type: "tool_call", id: "one", name: "test_gate", input: {} },
                { type: "tool_call", id: "two", name: "test_gate", input: {} },
            ], usage: emptyUsage(), stopReason: "tool_use",
        };
        const closing: AssistantMessage = {
            role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
            content: [{ type: "text", text: "Stopped" }], usage: emptyUsage(), stopReason: "stop",
        };
        const requests: ModelRequest[] = [];
        const faux = new FauxAdapter([request, closing]);
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [], store, inbound: router, events, hooks,
            toolRuntime: new ToolRuntime(workspace), approvalMode: "auto", extensionTools: [tool],
            reviewToolCall: async () => ({ decision: "allow", reason: "Allowed", riskLevel: "low", userAuthorization: "unknown" }),
            loadOptionalContext: false,
        };
        setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
            await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
        });
        channel.client.send({ type: "prompt", content: "work" });
        const turn = runTurn({ stream(request) { requests.push(request); return faux.stream(request); } }, "test", state);
        const signal = await started.promise;
        expect(offerInterruptingTurnMessage(router, { text: "Close", transcript: "Interrupted" }, Date.now() + 5_000)).toBe(true);
        await turn;
        expect(signal.aborted).toBe(true);
        expect(startedTools).toBe(1);
        expect(postHooks).toBe(0);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.tools).toEqual([]);
        const reopened = await SessionStore.open(store.path);
        expect(reopened.messages().some((message) => message.role === "tool_result" && message.isError
            && message.content.some((block) => block.type === "text" && block.text === "Interrupted.\nStopped partial tool work"))).toBe(true);
        expect(reopened.projectedHarnessMessages().map((message) => message.text)).toEqual(["Interrupted"]);
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("@core interruption closes a non-cooperative tool before its late result", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-tool-stuck-"));
    const released = Promise.withResolvers<ToolExecutionResult>();
    try {
        const store = await SessionStore.create(join(workspace, "session.jsonl"), { sessionId: "tool-stuck", cwd: workspace });
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        const router = new InboundCommandRouter(channel.engine, events);
        const hooks = new ToolHooks();
        const started = Promise.withResolvers<AbortSignal>();
        let calls = 0;
        let postHooks = 0;
        let effects = 0;
        hooks.registerPostToolUse(() => { postHooks += 1; return { power: "observe" }; });
        const tool: RegisteredTool = {
            definition: { name: "test_stuck", description: "Wait.", inputSchema: { type: "object", properties: {} } },
            async execute(_input, _runtime, signal) {
                calls += 1;
                if (calls === 1) return { kind: "output", output: "finished before", isError: false };
                started.resolve(signal);
                return await released.promise;
            },
        };
        const request: AssistantMessage = {
            role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
            content: ["one", "two", "three"].map((id) => ({ type: "tool_call" as const, id, name: "test_stuck", input: {} })),
            usage: emptyUsage(), stopReason: "tool_use",
        };
        const closing: AssistantMessage = {
            role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
            content: [{ type: "text", text: "Stopped" }], usage: emptyUsage(), stopReason: "stop",
        };
        const faux = new FauxAdapter([request, closing]);
        const runtime = new ToolRuntime(workspace);
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [], store, inbound: router, events, hooks, toolRuntime: runtime,
            approvalMode: "auto", extensionTools: [tool], loadOptionalContext: false,
            applyToolEffect: async () => { effects += 1; return { kind: "output", output: "effect", isError: false }; },
            reviewToolCall: async () => ({ decision: "allow", reason: "Allowed", riskLevel: "low", userAuthorization: "unknown" }),
        };
        setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
            await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
        });
        channel.client.send({ type: "prompt", content: "work" });
        const turn = runTurn(faux, "test", state);
        const signal = await started.promise;
        expect(offerInterruptingTurnMessage(router, { text: "Close", transcript: "Interrupted" }, Date.now() + 20)).toBe(true);
        const closedWhileHeld = await Promise.race([turn.then(() => true), Bun.sleep(150).then(() => false)]);
        if (!closedWhileHeld) {
            released.resolve({ kind: "output", output: "late result", isError: false });
            await turn;
        }
        expect(closedWhileHeld).toBe(true);
        expect(signal.aborted).toBe(true);
        expect(calls).toBe(2);
        expect(postHooks).toBe(1);
        const before = (await SessionStore.open(store.path)).messages();
        const results = before.filter((message) => message.role === "tool_result");
        expect(results.map((message) => message.toolCallId)).toEqual(["one", "two", "three"]);
        expect(results[0]?.content).toContainEqual({ type: "text", text: "finished before" });
        expect(results.slice(1).every((message) => message.isError)).toBe(true);
        runtime.currentToolCallId = "new-call";
        released.resolve({ kind: "effect", effect: { type: "agent_roster", details: false } });
        await Bun.sleep(10);
        expect(runtime.currentToolCallId).toBe("new-call");
        expect((await SessionStore.open(store.path)).messages()).toEqual(before);
        expect(postHooks).toBe(1);
        expect(effects).toBe(0);
    } finally {
        released.resolve({ kind: "output", output: "late result", isError: false });
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("@core interruption retains a finished parallel result and cancels its stuck sibling", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-parallel-stuck-"));
    const release = Promise.withResolvers<ToolExecutionResult>();
    try {
        const store = await SessionStore.create(join(workspace, "session.jsonl"), { sessionId: "parallel-stuck", cwd: workspace });
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        const router = new InboundCommandRouter(channel.engine, events);
        const stuck = Promise.withResolvers<AbortSignal>();
        const finished = Promise.withResolvers<void>();
        events.subscribe((event) => {
            if (event.type === "tool_execution_finished" && event.toolCall.id === "fast") finished.resolve();
        });
        const tool: RegisteredTool = {
            definition: { name: "test_parallel", description: "Wait.", inputSchema: { type: "object", properties: {} } },
            parallel: true,
            async execute(input, _runtime, signal) {
                if (input.kind === "fast") return { kind: "output", output: "finished before", isError: false };
                stuck.resolve(signal);
                return await release.promise;
            },
        };
        const request: AssistantMessage = {
            role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
            content: [
                { type: "tool_call", id: "fast", name: "test_parallel", input: { kind: "fast" } },
                { type: "tool_call", id: "stuck", name: "test_parallel", input: { kind: "stuck" } },
            ], usage: emptyUsage(), stopReason: "tool_use",
        };
        const closing: AssistantMessage = { ...request, content: [{ type: "text", text: "Stopped" }], stopReason: "stop" };
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [], store, inbound: router, events, hooks: new ToolHooks(),
            toolRuntime: new ToolRuntime(workspace), approvalMode: "auto", extensionTools: [tool], loadOptionalContext: false,
            reviewToolCall: async () => ({ decision: "allow", reason: "Allowed", riskLevel: "low", userAuthorization: "unknown" }),
        };
        setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
            await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
        });
        channel.client.send({ type: "prompt", content: "work" });
        const turn = runTurn(new FauxAdapter([request, closing]), "test", state);
        const [signal] = await Promise.all([stuck.promise, finished.promise]);
        expect(offerInterruptingTurnMessage(router, { text: "Close", transcript: "Interrupted" }, Date.now() + 20)).toBe(true);
        const closedWhileHeld = await Promise.race([turn.then(() => true), Bun.sleep(150).then(() => false)]);
        if (!closedWhileHeld) {
            release.resolve({ kind: "output", output: "late", isError: false });
            await turn;
        }
        expect(closedWhileHeld).toBe(true);
        expect(signal.aborted).toBe(true);
        const before = (await SessionStore.open(store.path)).messages();
        const results = before.filter((message) => message.role === "tool_result");
        expect(results.map((message) => message.toolCallId)).toEqual(["fast", "stuck"]);
        expect(results[0]?.content).toEqual([{ type: "text", text: "finished before" }]);
        expect(results[1]?.isError).toBe(true);
        release.resolve({ kind: "output", output: "late", isError: false });
        await Bun.sleep(10);
        expect((await SessionStore.open(store.path)).messages()).toEqual(before);
    } finally {
        release.resolve({ kind: "output", output: "late", isError: false });
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("@core interruption closes a pending approval and ignores a late approval", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-approval-interrupt-"));
    try {
        const store = await SessionStore.create(join(workspace, "session.jsonl"), { sessionId: "approval-interrupt", cwd: workspace });
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        const router = new InboundCommandRouter(channel.engine, events);
        let executions = 0;
        let closed = 0;
        const tool: RegisteredTool = {
            definition: { name: "test_gate", description: "Test approval.", inputSchema: { type: "object", properties: {} } },
            async execute() { executions += 1; return { kind: "output", output: "unexpected", isError: false }; },
        };
        const request: AssistantMessage = {
            role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
            content: [{ type: "tool_call", id: "one", name: "test_gate", input: {} }],
            usage: emptyUsage(), stopReason: "tool_use",
        };
        const closing: AssistantMessage = {
            role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
            content: [{ type: "text", text: "Stopped" }], usage: emptyUsage(), stopReason: "stop",
        };
        const faux = new FauxAdapter([request, closing]);
        const requests: ModelRequest[] = [];
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [], store, inbound: router, events, hooks: new ToolHooks(),
            toolRuntime: new ToolRuntime(workspace), approvalMode: "ask", extensionTools: [tool],
            loadOptionalContext: false,
        };
        setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
            await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
        });
        events.subscribe((event) => {
            if (event.type === "ui_request" && event.request.type === "tool_approval") {
                expect(offerInterruptingTurnMessage(router, { text: "Close", transcript: "Interrupted" }, Date.now() + 5_000)).toBe(true);
                channel.client.send({ type: "ui_response", requestId: event.requestId, response: { type: "tool_approval", decision: "allow_once" } });
            }
            if (event.type === "ui_request_closed") closed += 1;
        });
        channel.client.send({ type: "prompt", content: "work" });
        await runTurn({ stream(value) { requests.push(value); return faux.stream(value); } }, "test", state);
        expect(closed).toBe(1);
        expect(executions).toBe(0);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.tools).toEqual([]);
        const reopened = await SessionStore.open(store.path);
        expect(reopened.projectedHarnessMessages().map((message) => message.text)).toEqual(["Interrupted"]);
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("@core interruption during a continuation write prevents normal compaction", async () => {
    for (const continuation of ["ending", "length"] as const) {
        const workspace = mkdtempSync(join(tmpdir(), "vera-compact-write-"));
        try {
            const store = await SessionStore.create(join(workspace, "session.jsonl"), { sessionId: `write-${continuation}`, cwd: workspace });
            const channel = createInProcessChannel();
            const events = new EngineEventBus();
            const router = new InboundCommandRouter(channel.engine, events);
            const hooks = new ToolHooks();
            if (continuation === "ending") hooks.registerTurnEnding(() => ({ power: "continue", context: "continue" }));
            const append = store.appendMessage.bind(store);
            let offered = false;
            store.appendMessage = async (message, options) => {
                const entry = await append(message, options);
                if (!offered && message.role === "user" && message.internal === true
                    && (continuation === "ending" ? message.contextSource === "turn_ending" : message.contextSource === undefined)) {
                    offered = offerInterruptingTurnMessage(router, { text: "Close", transcript: "Interrupted" }, Date.now() + 1_000);
                }
                return entry;
            };
            const first: AssistantMessage = {
                role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
                content: [{ type: "text", text: "Work" }], usage: emptyUsage(),
                stopReason: continuation === "ending" ? "stop" : "length",
            };
            const closing: AssistantMessage = { ...first, stopReason: "stop", content: [{ type: "text", text: "Stopped" }] };
            const faux = new FauxAdapter([first, closing]);
            const requests: ModelRequest[] = [];
            let compactions = 0;
            const state: RunTurnState = {
                turnRole: "lead",
                messages: [], store, inbound: router, events, hooks,
                toolRuntime: new ToolRuntime(workspace), approvalMode: "auto", loadOptionalContext: false,
                async compact() { compactions += 1; },
            };
            setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
                await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
            });
            channel.client.send({ type: "prompt", content: "work" });
            await runTurn({ stream(value) { requests.push(value); return faux.stream(value); } }, "test", state);
            expect(offered).toBe(true);
            expect(compactions).toBe(1);
            expect(requests).toHaveLength(2);
            expect(requests[1]?.tools).toEqual([]);
            expect((await SessionStore.open(store.path)).projectedHarnessMessages().map((message) => message.text)).toEqual(["Interrupted"]);
        } finally {
            rmSync(workspace, { recursive: true, force: true });
        }
    }
});

test("@core continuation compaction follows the interruption signal", async () => {
    for (const continuation of ["ending", "length"] as const) {
        const workspace = mkdtempSync(join(tmpdir(), "vera-compact-interrupt-"));
        const release = Promise.withResolvers<void>();
        try {
            const store = await SessionStore.create(join(workspace, "session.jsonl"), { sessionId: `compact-${continuation}`, cwd: workspace });
            const channel = createInProcessChannel();
            const events = new EngineEventBus();
            const router = new InboundCommandRouter(channel.engine, events);
            const hooks = new ToolHooks();
            if (continuation === "ending") hooks.registerTurnEnding(() => ({ power: "continue", context: "continue" }));
            const entered = Promise.withResolvers<AbortSignal>();
            let compactions = 0;
            const first: AssistantMessage = {
                role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
                content: [{ type: "text", text: "Work" }], usage: emptyUsage(),
                stopReason: continuation === "ending" ? "stop" : "length",
            };
            const closing: AssistantMessage = { ...first, stopReason: "stop", content: [{ type: "text", text: "Stopped" }] };
            const faux = new FauxAdapter([first, closing]);
            const requests: ModelRequest[] = [];
            const state: RunTurnState = {
                turnRole: "lead",
                messages: [], store, inbound: router, events, hooks,
                toolRuntime: new ToolRuntime(workspace), approvalMode: "auto", loadOptionalContext: false,
                async compact(signal) {
                    compactions += 1;
                    if (compactions !== 2) return;
                    entered.resolve(signal);
                    await Promise.race([
                        new Promise<void>((resolve) => {
                            if (signal.aborted) resolve();
                            else signal.addEventListener("abort", () => resolve(), { once: true });
                        }),
                        release.promise,
                    ]);
                },
            };
            setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
                await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
            });
            channel.client.send({ type: "prompt", content: "work" });
            const turn = runTurn({ stream(value) { requests.push(value); return faux.stream(value); } }, "test", state);
            const signal = await Promise.race([entered.promise, Bun.sleep(200).then(() => undefined)]);
            expect(signal).toBeDefined();
            expect(offerInterruptingTurnMessage(router, { text: "Close", transcript: "Interrupted" }, Date.now() + 100)).toBe(true);
            const closedWhileHeld = await Promise.race([turn.then(() => true), Bun.sleep(150).then(() => false)]);
            release.resolve();
            await turn;
            expect(closedWhileHeld).toBe(true);
            expect(signal?.aborted).toBe(true);
            expect(compactions).toBe(2);
            expect(requests).toHaveLength(2);
            expect(requests[1]?.tools).toEqual([]);
        } finally {
            release.resolve();
            rmSync(workspace, { recursive: true, force: true });
        }
    }
});

test("@core interruption detaches non-cooperative pre-turn and ending hooks", async () => {
    for (const stage of ["pre-turn", "ending"] as const) {
        const workspace = mkdtempSync(join(tmpdir(), "vera-hook-stuck-"));
        const release = Promise.withResolvers<void>();
        try {
            const store = await SessionStore.create(join(workspace, "session.jsonl"), { sessionId: `hook-${stage}`, cwd: workspace });
            const channel = createInProcessChannel();
            const events = new EngineEventBus();
            const router = new InboundCommandRouter(channel.engine, events);
            const hooks = new ToolHooks();
            const entered = Promise.withResolvers<void>();
            let laterHooks = 0;
            const held = async () => { entered.resolve(); await release.promise; return { power: "observe" as const }; };
            const later = () => { laterHooks += 1; return { power: "observe" as const }; };
            if (stage === "pre-turn") {
                hooks.registerPreTurn(held);
                hooks.registerPreTurn(later);
            } else {
                hooks.registerTurnEnding(held);
                hooks.registerTurnEnding(later);
            }
            const response: AssistantMessage = {
                role: "assistant", source: { provider: "faux", api: "scripted", model: "test" },
                content: [{ type: "text", text: "Work" }], usage: emptyUsage(), stopReason: "stop",
            };
            const faux = new FauxAdapter([response, response]);
            const state: RunTurnState = {
                turnRole: "lead",
                messages: [], store, inbound: router, events, hooks,
                toolRuntime: new ToolRuntime(workspace), approvalMode: "auto", loadOptionalContext: false,
            };
            setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
                await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
            });
            channel.client.send({ type: "prompt", content: "work" });
            const turn = runTurn(faux, "test", state);
            await entered.promise;
            expect(offerInterruptingTurnMessage(router, { text: "Close", transcript: "Interrupted" }, Date.now() + 100)).toBe(true);
            const closedWhileHeld = await Promise.race([turn.then(() => true), Bun.sleep(150).then(() => false)]);
            release.resolve();
            await turn;
            expect(closedWhileHeld).toBe(true);
            await Bun.sleep(5);
            expect(laterHooks).toBe(0);
        } finally {
            release.resolve();
            rmSync(workspace, { recursive: true, force: true });
        }
    }
});

test("@core interruption stops a hook chain before closing", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-hook-interrupt-"));
    try {
        const store = await SessionStore.create(join(workspace, "session.jsonl"), { sessionId: "hook-interrupt", cwd: workspace });
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        const router = new InboundCommandRouter(channel.engine, events);
        const hooks = new ToolHooks();
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>((resolve) => { enter = resolve; });
        const held = new Promise<void>((resolve) => { release = resolve; });
        let laterHooks = 0;
        let toolsStarted = 0;
        hooks.registerPreToolUse(async () => { enter(); await held; return { power: "observe" }; });
        hooks.registerPreToolUse(() => { laterHooks += 1; return { power: "observe" }; });
        events.subscribe((event) => { if (event.type === "tool_execution_started") toolsStarted += 1; });
        const requests: ModelRequest[] = [];
        const toolRequest: AssistantMessage = {
            role: "assistant",
            source: { provider: "faux", api: "scripted", model: "test" },
            content: [{ type: "tool_call", id: "one", name: "bash", input: { command: "not executed" } }],
            usage: emptyUsage(),
            stopReason: "tool_use",
        };
        const closing: AssistantMessage = {
            role: "assistant",
            source: { provider: "faux", api: "scripted", model: "test" },
            content: [{ type: "text", text: "Stopped" }],
            usage: emptyUsage(),
            stopReason: "stop",
        };
        const faux = new FauxAdapter([toolRequest, closing]);
        const adapter: ModelAdapter = { stream(request) { requests.push(request); return faux.stream(request); } };
        const state: RunTurnState = {
            turnRole: "lead",
            messages: [], store, inbound: router, events, hooks,
            toolRuntime: new ToolRuntime(workspace), approvalMode: "auto",
        };
        setTurnMessageAnchorRecorder(router, async (text, afterMessageId) => {
            await store.appendHarnessMessage(text, "soft", undefined, afterMessageId);
        });
        channel.client.send({ type: "prompt", content: "work" });
        const turn = runTurn(adapter, "test", state);
        await entered;
        expect(offerInterruptingTurnMessage(router, { text: "Close", transcript: "Interrupted" }, Date.now() + 5_000)).toBe(true);
        const closedWhileHeld = await Promise.race([turn.then(() => true), Bun.sleep(150).then(() => false)]);
        release();
        await turn;
        expect(closedWhileHeld).toBe(true);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.tools).toEqual([]);
        expect(laterHooks).toBe(0);
        expect(toolsStarted).toBe(0);
        const reopened = await SessionStore.open(store.path);
        expect(reopened.messages().filter((message) => message.role === "assistant")[0]?.stopReason).toBe("aborted");
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});
