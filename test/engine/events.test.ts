import { expect, spyOn, test } from "bun:test";
import {
    chmod,
    mkdir,
    mkdtemp,
    readFile,
    rm,
    stat,
    writeFile,
} from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    EngineEventBus,
    createJsonlEventLogger,
    defaultEventLogPath,
    eventLogLevel,
    resolveEventLogLevel,
    modelRequestSnapshotPath,
    type EngineEvent,
} from "../../src/engine/events.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import type { PromptContributionMetadata } from "../../src/engine/prompt-contributions.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";
import {
    withoutCallDuration,
    withoutSessionUsage,
} from "../support/wire-usage.ts";

interface LoggedEventLine {
    readonly timestamp: string;
    readonly level: string;
    readonly sessionId: string;
    readonly type: EngineEvent["type"];
    readonly event?: { readonly type: string };
    readonly systemPrompt?: string;
    readonly systemPromptBytes?: number;
    readonly messageCount?: number;
    readonly toolNames?: readonly string[];
    readonly promptContributions?: readonly PromptContributionMetadata[];
}

test("a turn fans out to updates and a per-session event log", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-events-"));
    const logDirectory = join(workspace, "logs");
    const logPath = join(logDirectory, "session-test.jsonl");
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "hello" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const observed: EngineEvent[] = [];

    await mkdir(logDirectory, { mode: 0o777 });
    await chmod(logDirectory, 0o777);
    await writeFile(logPath, "", { mode: 0o666 });
    await chmod(logPath, 0o666);

    events.subscribe(createProtocolEncoder(channel.engine));
    events.subscribe(() => {
        throw new Error("broken observer");
    });
    events.subscribe(createJsonlEventLogger({
        path: logPath,
        sessionId: "session-test",
        now: () => new Date("2026-07-17T12:00:00.000Z"),
        // At debug the log mirrors the bus, which is what this test is for.
        level: "debug",
    }));
    events.subscribe((event) => {
        observed.push(event);
    });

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

    try {
        channel.client.send({ type: "prompt", content: "say hello" });
        const turn = runTurn(new FauxAdapter([response]), "test", state);

        expect(await channel.client.receive()).toEqual({
            type: "user_prompt",
            content: "say hello",
            seq: 1,
        });
        // The request is measured as it is built, so the size lands before the
        // first token rather than after the answer. The exact count tracks the
        // system prompt and is not worth pinning here.
        const measured = await channel.client.receive();
        expect(measured.type).toBe("context");
        if (measured.type !== "context") throw new Error("expected a measurement");
        expect(measured.measurement.estimated).toBe(true);
        expect(measured.measurement.tokens).toBeGreaterThan(0);
        expect(measured.seq).toBe(2);

        expect(await channel.client.receive()).toEqual({
            type: "assistant_delta",
            text: "hello",
            seq: 3,
        });
        expect(withoutSessionUsage(await channel.client.receive())).toEqual({
            type: "turn_finished",
            seq: 4,
        });
        expect(withoutCallDuration(await turn)).toEqual(response);

        const eventNames = observed.map(eventName);
        expect(eventNames).toEqual([
            "turn_started",
            "model_request",
            "context_measured",
            "model_stream:start",
            "model_stream:text_start",
            "model_stream:text_delta",
            "model_stream:text_end",
            "model_stream:done",
            "turn_finished",
        ]);

        const lines = (await readFile(logPath, "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as LoggedEventLine);
        expect(lines.map(loggedEventName)).toEqual(eventNames);
        expect(lines.every((line) =>
            line.timestamp === "2026-07-17T12:00:00.000Z"
            && line.sessionId === "session-test"
            && line.level === eventLogLevel(line.type as EngineEvent["type"])
        )).toBe(true);
        const requestLine = lines.find((line) => line.type === "model_request");
        expect(requestLine?.systemPrompt).toBeUndefined();
        expect(requestLine?.messageCount).toBe(1);
        const snapshot = JSON.parse(
            await readFile(modelRequestSnapshotPath(logPath), "utf8"),
        ) as LoggedEventLine;
        expect(requestLine?.systemPromptBytes).toBe(
            Buffer.byteLength(snapshot.systemPrompt ?? ""),
        );
        expect(snapshot.systemPrompt).toContain("## Identity\n");
        expect(snapshot.systemPrompt).toContain(
            `## Workspace\nWorking directory: ${workspace}`,
        );
        expect(requestLine?.promptContributions).toEqual([
            expect.objectContaining({
                id: "core.identity",
                target: "stable",
                order: 0,
            }),
            expect.objectContaining({
                id: "core.vocabulary",
                target: "stable",
                order: 1,
            }),
            expect.objectContaining({
                id: "core.narration",
                target: "stable",
                order: 2,
            }),
            expect.objectContaining({
                id: "core.finishing",
                target: "stable",
                order: 3,
            }),
            expect.objectContaining({
                id: "core.tools",
                target: "stable",
                order: 4,
            }),
            expect.objectContaining({
                id: "core.workspace",
                target: "stable",
                order: 5,
            }),
            expect.objectContaining({
                id: "core.date",
                target: "contextual",
                order: 6,
            }),
        ]);
        expect((await stat(logDirectory)).mode & 0o777).toBe(0o700);
        expect((await stat(logPath)).mode & 0o777).toBe(0o600);
        expect((await stat(modelRequestSnapshotPath(logPath))).mode & 0o777)
            .toBe(0o600);
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("a turn given no event log path writes no log at all", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-events-"));
    const sessionId = `unrouted-${process.pid}-${workspace.slice(-6)}`;
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "hello" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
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

    try {
        channel.client.send({ type: "prompt", content: "say hello" });
        await runTurn(new FauxAdapter([response]), sessionId, state);

        await expect(stat(defaultEventLogPath(sessionId, workspace)))
            .rejects.toThrow();
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("prompt prefix drift is logged as a warning", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-events-"));
    const logPath = join(workspace, "events.jsonl");
    try {
        const events = new EngineEventBus();
        events.subscribe(createJsonlEventLogger({
            path: logPath,
            sessionId: "session-test",
        }));
        events.emit({
            type: "prompt_prefix_drift",
            cause: "unexplained",
            changes: [{
                id: "core.tools",
                owner: "core",
                kind: "content_changed",
                previousOrder: 1,
                currentOrder: 1,
            }],
        });

        expect(JSON.parse(await readFile(logPath, "utf8"))).toEqual(
            expect.objectContaining({
                level: "warn",
                type: "prompt_prefix_drift",
                cause: "unexplained",
            }),
        );
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("provider failures keep their structured diagnostics in the event log", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-events-"));
    const logPath = join(workspace, "events.jsonl");
    try {
        const events = new EngineEventBus();
        events.subscribe(createJsonlEventLogger({
            path: logPath,
            sessionId: "session-test",
        }));
        events.emit({
            type: "model_stream_error",
            error: "Provider returned error",
            errorName: "ProviderFailureError",
            stack: "ProviderFailureError: Provider returned error",
            cause: {
                name: "Error",
                message: "Provider returned error (provider_unavailable)",
            },
            failure: {
                kind: "server",
                resolution: "retry",
                message: "Provider returned error (provider_unavailable)",
                statusCode: 503,
                providerErrorType: "provider_unavailable",
                providerCode: "overloaded_error",
                providerName: "Anthropic",
                providerMessage: "Service is temporarily overloaded",
            },
            message: {
                role: "assistant",
                content: [],
                source: {
                    provider: "openrouter",
                    api: "openrouter-chat",
                    model: "anthropic/claude-sonnet-5",
                },
                usage: emptyUsage(),
                stopReason: "error",
                errorMessage: "Provider returned error",
            },
        });

        expect(JSON.parse(await readFile(logPath, "utf8"))).toEqual(
            expect.objectContaining({
                level: "error",
                errorName: "ProviderFailureError",
                cause: expect.objectContaining({
                    message: "Provider returned error (provider_unavailable)",
                }),
                failure: expect.objectContaining({
                    statusCode: 503,
                    providerErrorType: "provider_unavailable",
                    providerCode: "overloaded_error",
                    providerName: "Anthropic",
                    providerMessage: "Service is temporarily overloaded",
                }),
            }),
        );
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

function eventName(event: EngineEvent): string {
    return event.type === "model_stream"
        ? `${event.type}:${event.event.type}`
        : event.type;
}

function loggedEventName(event: LoggedEventLine): string {
    return event.type === "model_stream"
        ? `${event.type}:${event.event?.type}`
        : event.type;
}

test("repeated model requests keep the log flat and the latest in the slot", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-events-"));
    const logPath = join(workspace, "events.jsonl");
    try {
        const events = new EngineEventBus();
        const logger = createJsonlEventLogger({
            path: logPath,
            sessionId: "session-test",
        });
        events.subscribe(logger);
        const emitRequest = (turn: number): void => {
            events.emit({
                type: "model_request",
                model: "test",
                maxTokens: 1_024,
                systemPrompt: "s".repeat(4_096),
                messages: Array.from({ length: turn }, () => ({
                    role: "user" as const,
                    content: [{
                        type: "text" as const,
                        text: "m".repeat(4_096),
                    }],
                })),
                tools: [],
                promptContributions: [],
                toolResultBytes: 0,
            });
        };
        for (let turn = 1; turn <= 20; turn += 1) {
            emitRequest(turn);
        }

        logger.flush();

        const lines = (await readFile(logPath, "utf8")).trim().split("\n");
        expect(lines).toHaveLength(20);
        const first = JSON.parse(lines[0] ?? "") as LoggedEventLine;
        const last = JSON.parse(lines[19] ?? "") as LoggedEventLine;
        expect(first.messageCount).toBe(1);
        expect(last.messageCount).toBe(20);
        expect(last.systemPromptBytes).toBe(4_096);
        // A twentieth request carries twenty messages, so an appended log
        // would be twenty times the first line here rather than level with it.
        expect((lines[19] ?? "").length).toBeLessThan(
            (lines[0] ?? "").length * 2,
        );

        await expect(stat(modelRequestSnapshotPath(logPath))).rejects.toThrow();
        logger.turnEnded?.();
        const snapshot = JSON.parse(
            await readFile(modelRequestSnapshotPath(logPath), "utf8"),
        ) as { readonly messages: readonly unknown[] };
        expect(snapshot.messages).toHaveLength(20);
        logger.close();
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

const userTurn = {
    type: "turn_started" as const,
    message: {
        role: "user" as const,
        content: [{ type: "text" as const, text: "hi" }],
    },
};

const streamFailure = {
    type: "model_stream_error" as const,
    error: "boom",
    errorName: "Error",
    message: {
        role: "assistant" as const,
        content: [],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "error" as const,
    },
};

test("the default level keeps the per-chunk stream out of the log", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-events-"));
    const logPath = join(workspace, "events.jsonl");
    try {
        const events = new EngineEventBus();
        const logger = createJsonlEventLogger({
            path: logPath,
            sessionId: "session-test",
        });
        events.subscribe(logger);

        events.emit(userTurn);
        for (let chunk = 0; chunk < 100; chunk += 1) {
            events.emit({
                type: "model_stream",
                event: { type: "text_delta", contentIndex: 0, text: "hi" },
            });
        }
        events.emit(streamFailure);
        logger.flush();

        const lines = (await readFile(logPath, "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as LoggedEventLine);
        expect(lines.map((line) => line.type)).toEqual([
            "turn_started",
            "model_stream_error",
        ]);
        expect(lines[1]?.level).toBe("error");
        logger.close();
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("a failure is on disk before the batch it arrived in drains", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-events-"));
    const logPath = join(workspace, "events.jsonl");
    try {
        const events = new EngineEventBus();
        const logger = createJsonlEventLogger({
            path: logPath,
            sessionId: "session-test",
        });
        events.subscribe(logger);

        events.emit(userTurn);
        events.emit(streamFailure);

        // No flush: an error takes the queue with it, so a reader tailing the
        // file sees the lines that led up to the failure too.
        const lines = (await readFile(logPath, "utf8")).trim().split("\n");
        expect(lines).toHaveLength(2);
        logger.close();
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("VERA_LOG_LEVEL names the level, and nonsense falls back", () => {
    expect(resolveEventLogLevel({})).toBe("info");
    expect(resolveEventLogLevel({ VERA_LOG_LEVEL: "debug" })).toBe("debug");
    expect(resolveEventLogLevel({ VERA_LOG_LEVEL: " WARN " })).toBe("warn");
    expect(resolveEventLogLevel({ VERA_LOG_LEVEL: "loud" })).toBe("info");
});

test("a process that exits mid-batch still leaves its last lines on disk", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-events-"));
    const logPath = join(workspace, "events.jsonl");
    const scriptPath = join(workspace, "emit.ts");
    try {
        await writeFile(
            scriptPath,
            [
                `import { EngineEventBus, createJsonlEventLogger } from ${
                    JSON.stringify(
                        new URL("../../src/engine/events.ts", import.meta.url)
                            .pathname,
                    )
                };`,
                "const events = new EngineEventBus();",
                `events.subscribe(createJsonlEventLogger({ path: ${
                    JSON.stringify(logPath)
                }, sessionId: "session-test" }));`,
                'events.emit({ type: "turn_started", message: { role: "user",'
                + ' content: [{ type: "text", text: "hi" }] } });',
                'events.emit({ type: "prompt_queued", content: "hi" });',
                'events.emit({ type: "model_request", model: "test", maxTokens: 1024, systemPrompt: "system", messages: [], tools: [], promptContributions: [], toolResultBytes: 0 });',
                // Exits inside the same tick the lines were queued in, so the
                // batch has had no chance to drain on its own.
                "process.exit(0);",
            ].join("\n"),
        );

        const exited = Bun.spawnSync(["bun", scriptPath]);
        expect(exited.exitCode).toBe(0);

        const lines = (await readFile(logPath, "utf8")).trim().split("\n");
        expect(lines).toHaveLength(3);
        expect(JSON.parse(await readFile(modelRequestSnapshotPath(logPath), "utf8")))
            .toMatchObject({ model: "test", systemPrompt: "system" });
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

test("@core a turn saves only its last request and the next turn replaces it", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-snapshot-turn-"));
    const logPath = join(workspace, "events.jsonl");
    const snapshotPath = modelRequestSnapshotPath(logPath);
    const renames = spyOn(fs, "renameSync");
    const snapshotWrites = (): number => renames.mock.calls.filter(
        ([, destination]) => destination === snapshotPath,
    ).length;
    const events = new EngineEventBus();
    const logger = createJsonlEventLogger({ path: logPath, sessionId: "crow" });
    events.subscribe(logger);
    const recorded: string[] = [];
    const observedInodes: (number | undefined)[] = [];
    const observedWrites: number[] = [];
    events.subscribe((event) => {
        if (event.type === "ui_request" && event.request.type === "tool_approval") {
            channel.client.send({
                type: "ui_response",
                requestId: event.requestId,
                response: { type: "tool_approval", decision: "deny" },
            });
        }
        if (event.type !== "model_request") return;
        recorded.push(JSON.stringify(event));
        observedInodes.push(existsSync(snapshotPath) ? statSync(snapshotPath).ino : undefined);
        observedWrites.push(snapshotWrites());
    });
    const channel = createInProcessChannel();
    const sessionPath = join(workspace, "session.jsonl");
    const store = await SessionStore.create(sessionPath, { sessionId: "crow", cwd: workspace });
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        loadOptionalContext: false,
    };
    const response = (id: string): AssistantMessage => ({
        role: "assistant",
        content: [{ type: "tool_call", id, name: "unknown_crow_tool", input: {} }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    });
    const answer: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    try {
        channel.client.send({ type: "prompt", content: "find the treasure" });
        await runTurn(new FauxAdapter([response("one"), response("two"), answer]), "test", state);
        expect(recorded).toHaveLength(3);
        expect(observedInodes).toEqual([undefined, undefined, undefined]);
        expect(observedWrites).toEqual([0, 0, 0]);
        expect(snapshotWrites()).toBe(1);
        const first = JSON.parse(await readFile(snapshotPath, "utf8"));
        expect(first).toMatchObject(JSON.parse(recorded[2]!));
        expect(events.currentModelRequest()).toBeUndefined();
        const inode = (await stat(snapshotPath)).ino;

        channel.client.send({ type: "prompt", content: "find another" });
        await runTurn(new FauxAdapter([answer]), "test", state);
        expect(observedInodes[3]).toBe(inode);
        expect(observedWrites[3]).toBe(1);
        expect(snapshotWrites()).toBe(2);
        expect((await stat(snapshotPath)).ino).not.toBe(inode);
        const second = JSON.parse(await readFile(snapshotPath, "utf8"));
        expect(second).toMatchObject(JSON.parse(recorded[3]!));
        expect(events.currentModelRequest()).toBeUndefined();
        const reopened = await SessionStore.open(sessionPath);
        expect(reopened.messages()).toEqual(state.messages);
    } finally {
        logger.close();
        renames.mockRestore();
        await state.toolRuntime.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

test("@core a thrown turn saves and releases its last request", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-snapshot-throw-"));
    const logPath = join(workspace, "events.jsonl");
    const events = new EngineEventBus();
    const logger = createJsonlEventLogger({ path: logPath, sessionId: "crow" });
    events.subscribe(logger);
    const channel = createInProcessChannel();
    const store = new InMemorySessionStore();
    const append = store.appendMessage.bind(store);
    store.appendMessage = async (message) => {
        if (message.role === "assistant") throw new Error("store failed");
        return append(message);
    };
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [], store, toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events), events,
        hooks: new ToolHooks(), approvalMode: "auto", loadOptionalContext: false,
    };
    try {
        channel.client.send({ type: "prompt", content: "find the treasure" });
        const answer: AssistantMessage = {
            role: "assistant", content: [{ type: "text", text: "done" }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(), stopReason: "stop",
        };
        await expect(runTurn(new FauxAdapter([answer]), "test", state)).rejects.toThrow("store failed");
        expect(events.currentModelRequest()).toBeUndefined();
        expect(JSON.parse(await readFile(modelRequestSnapshotPath(logPath), "utf8")))
            .toMatchObject({ model: "test", messages: [{ role: "user" }] });
    } finally {
        logger.close();
        await state.toolRuntime.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

test("closing a logger saves and releases a held request", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-snapshot-close-"));
    const logPath = join(workspace, "events.jsonl");
    const events = new EngineEventBus();
    const logger = createJsonlEventLogger({ path: logPath, sessionId: "crow" });
    events.subscribe(logger);
    try {
        events.emit({ type: "model_request", model: "test", maxTokens: 10,
            systemPrompt: "system", messages: [], tools: [], promptContributions: [], toolResultBytes: 0 });
        expect(events.currentModelRequest()?.model).toBe("test");
        await expect(stat(modelRequestSnapshotPath(logPath))).rejects.toThrow();
        logger.close();
        expect(events.currentModelRequest()).toBeUndefined();
        expect(JSON.parse(await readFile(modelRequestSnapshotPath(logPath), "utf8"))).toMatchObject({ model: "test" });
        const inode = (await stat(modelRequestSnapshotPath(logPath))).ino;
        logger.close();
        expect((await stat(modelRequestSnapshotPath(logPath))).ino).toBe(inode);
        events.emit({ type: "prompt_queued", content: "after close" });
        logger.flush();
        expect(await readFile(logPath, "utf8")).toContain("after close");
    } finally {
        logger.close();
        await rm(workspace, { recursive: true, force: true });
    }
});

test("the request slot is kept even at a level that logs no request line", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vera-events-"));
    const logPath = join(workspace, "events.jsonl");
    try {
        const events = new EngineEventBus();
        const logger = createJsonlEventLogger({
            path: logPath,
            sessionId: "session-test",
            level: "error",
        });
        events.subscribe(logger);

        events.emit({
            type: "model_request",
            model: "test",
            maxTokens: 1_024,
            systemPrompt: "system",
            messages: [{
                role: "user",
                content: [{ type: "text", text: "hi" }],
            }],
            tools: [],
            promptContributions: [],
            toolResultBytes: 0,
        });
        logger.flush();

        expect(await readFile(logPath, "utf8")).toBe("");
        await expect(stat(modelRequestSnapshotPath(logPath))).rejects.toThrow();
        logger.turnEnded?.();
        const slot = JSON.parse(
            await readFile(modelRequestSnapshotPath(logPath), "utf8"),
        ) as { messages: unknown[] };
        expect(slot.messages).toHaveLength(1);
        logger.close();
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});
