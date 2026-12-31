import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import type {
    AgentUpdate,
    ClientCommand,
} from "../../src/engine/protocol.ts";
import { AsyncQueue } from "../../src/engine/async-queue.ts";
import { PromptRejectedError, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import type { BackgroundAgentsSnapshot } from "../../src/host/background-agents.ts";
import type { WorkIndexSnapshot } from "../../src/host/work-index.ts";
import { listAgentsThroughHost } from "../../src/host/agent-list-client.ts";
import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { attachReconnectingAgent } from "../../src/host/reconnecting-agent-client.ts";
import { HISTORY_PAGE_MAX_ENTRIES } from "../../src/host/history-page.ts";
import { CLIENT_ATTACHMENT_QUEUE_LIMITS } from "../../src/host/attachment-update-queue.ts";
import { HOST_PROTOCOL_VERSION } from "../../src/host/protocol.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";
import { CRASH_CUT_MESSAGE, SessionStore } from "../../src/store/session-store.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import type {
    ExtensionCommandDescriptor,
    ExtensionCommandResult,
} from "../../src/extensions/commands.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import {
    createNdjsonEngineEndpoint,
    NdjsonInputEndedError,
    runAttachedStdioBridge,
} from "../../clients/stdio/ndjson-bridge.ts";

test("stdio forwards commands and rejects bad input without closing", async () => {
    const client = new FakeAttachedAgentClient();
    let output = "";
    await runAttachedStdioBridge(
        Readable.from([
            "not json\n",
            '{"type":"unknown"}\n',
            '{"type":"release_attachment","policy":"stop_if_last"}\n',
            '{"type":"prompt","content":"hello"}\n',
            '{"type":"abort"}\n',
            '{"type":"detach"}\n',
        ]),
        { write: (text) => output += text },
        client,
    );

    expect(client.sent).toEqual([
        { type: "prompt", content: "hello" },
        { type: "abort" },
    ]);
    expect(client.detached).toBe(true);
    expect(JSON.parse(output.split("\n")[2]!)).toEqual({
        type: "stdio_rejected",
        line: 1,
        reason: "invalid JSON",
    });
    expect(JSON.parse(output.split("\n")[3]!)).toEqual({
        type: "stdio_rejected",
        line: 2,
        reason: "unknown or invalid attached-client command",
    });
    expect(JSON.parse(output.split("\n")[4]!)).toEqual({
        type: "stdio_rejected",
        line: 3,
        reason: "attachment release is unavailable over stdio",
    });
});

test("stdio forwards a prompt refusal and accepts later commands", async () => {
    const client = new FakeAttachedAgentClient();
    const send = client.send.bind(client);
    spyOn(client, "send").mockImplementation((command) => command.type === "prompt"
        ? Promise.reject(new PromptRejectedError("Could not save the queued prompt."))
        : send(command));
    let output = "";
    await runAttachedStdioBridge(
        Readable.from([
            '{"type":"prompt","content":"hello","requestId":"prompt-1"}\n',
            '{"type":"abort"}\n',
            '{"type":"detach"}\n',
        ]),
        { write: (text) => output += text },
        client,
    );
    expect(output.split("\n").filter(Boolean).map((line) => JSON.parse(line))).toContainEqual({
        type: "prompt_rejected", requestId: "prompt-1", reason: "Could not save the queued prompt.",
    });
    expect(client.sent).toEqual([{ type: "abort" }]);
    expect(client.detached).toBe(true);
});

test("stdio forwards a history page request and reports a failed page", async () => {
    const client = new FakeAttachedAgentClient();
    let output = "";
    await runAttachedStdioBridge(
        Readable.from([
            '{"type":"history_page","request_id":"page-1","before":"message-1#0"}\n',
            '{"type":"detach"}\n',
        ]),
        { write: (text) => output += text },
        client,
    );

    const frames = output.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(frames).toContainEqual({
        type: "history_page_failed",
        request_id: "page-1",
        reason: "unavailable",
    });
    expect(client.sent).toEqual([]);
});

test("stdio forwards a background command count request and reports a failed read without a count", async () => {
    const answering = new FakeAttachedAgentClient();
    answering.backgroundCommandCount = 3;
    const failing = new FakeAttachedAgentClient();
    const frames = async (client: FakeAttachedAgentClient): Promise<unknown[]> => {
        let output = "";
        await runAttachedStdioBridge(
            Readable.from([
                '{"type":"read_background_command_count","request_id":"count-1"}\n',
                '{"type":"detach"}\n',
            ]),
            { write: (text) => output += text },
            client,
        );
        return output.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    };

    expect(await frames(answering)).toContainEqual({
        type: "background_command_count",
        request_id: "count-1",
        count: 3,
    });
    expect(await frames(failing)).toContainEqual({
        type: "background_command_count",
        request_id: "count-1",
    });
    expect(answering.sent).toEqual([]);
});

test("the reusable NDJSON endpoint frames engine messages and EOF", async () => {
    let output = "";
    const endpoint = createNdjsonEngineEndpoint(
        Readable.from(['{"type":"prompt","content":"hello"}\n']),
        { write: (text) => output += text },
    );

    await expect(endpoint.receive()).resolves.toEqual({
        type: "prompt",
        content: "hello",
    });
    await expect(endpoint.receive()).rejects.toBeInstanceOf(NdjsonInputEndedError);
    endpoint.send({ type: "history", entries: [], seq: 0 });
    expect(JSON.parse(output)).toEqual({
        type: "history",
        entries: [],
        seq: 0,
    });
});

test("stdio forwards exit codes in live and replayed tool results", async () => {
    const client = new FakeAttachedAgentClient();
    const input = new Readable({ read() {} });
    const frames: Record<string, unknown>[] = [];
    const written = Promise.withResolvers<void>();
    const run = runAttachedStdioBridge(input, {
        write: (text) => {
            const frame = JSON.parse(text) as Record<string, unknown>;
            frames.push(frame);
            if (frame.type === "history") written.resolve();
        },
    }, client);
    client.updates.push({
        type: "tool_finished", tool: "bash", output: "failed command",
        isError: true, exitCode: 11, seq: 1,
    });
    client.updates.push({
        type: "history", entries: [{ kind: "tool_result", tool: "bash",
            output: "failed command", isError: true, exitCode: 11 }], seq: 2,
    });

    await written.promise;
    input.push(null);
    await run;
    expect(frames).toContainEqual({
        type: "tool_finished", tool: "bash", output: "failed command",
        isError: true, exitCode: 11, seq: 1,
    });
    expect(frames).toContainEqual({
        type: "history", entries: [{ kind: "tool_result", tool: "bash",
            output: "failed command", isError: true, exitCode: 11 }], seq: 2,
    });
});

test("stdio carries the local build failure in live and replayed updates", async () => {
    const client = new FakeAttachedAgentClient();
    const input = new Readable({ read() {} });
    const frames: Record<string, unknown>[] = [];
    let finish!: () => void;
    const written = new Promise<void>((resolve) => finish = resolve);
    const run = runAttachedStdioBridge(input, {
        write: (text) => {
            const frame = JSON.parse(text) as Record<string, unknown>;
            frames.push(frame);
            if (frame.type === "turn_finished") finish();
        },
    }, client);
    const modelFailure = { model: "stub/crow", kind: "request_build" as const };
    client.updates.push({
        type: "history",
        entries: [{ kind: "error", outcome: "error", detail: "duplicate ID", modelFailure }],
        seq: 1,
    });
    client.updates.push({
        type: "turn_finished",
        outcome: "error",
        error: "duplicate ID",
        modelFailure,
        seq: 2,
    });
    await written;
    input.push(null);
    await run;

    expect(frames).toContainEqual({
        type: "history",
        entries: [{ kind: "error", outcome: "error", detail: "duplicate ID", modelFailure }],
        seq: 1,
    });
    expect(frames).toContainEqual({
        type: "turn_finished",
        outcome: "error",
        error: "duplicate ID",
        modelFailure,
        seq: 2,
    });
});

test("stdio frames updates after its attached marker", async () => {
    const client = new FakeAttachedAgentClient();
    const input = new Readable({ read() {} });
    let output = "";
    let sawHistory!: () => void;
    const historyWritten = new Promise<void>((resolve) => sawHistory = resolve);
    const run = runAttachedStdioBridge(
        input,
        {
            write: (text) => {
                output += text;
                if (text.includes('"type":"history"')) sawHistory();
            },
        },
        client,
    );
    client.updates.push({ type: "history", entries: [{ kind: "reasoning", text: "follow the stars" }], seq: 0 });

    await historyWritten;
    input.push(null);
    await run;

    expect(output.split("\n").filter(Boolean).map((line) => JSON.parse(line))).toEqual([
        {
            type: "stdio_attached",
            agent_id: "agent-1",
            workspace: "/workspace",
            protocol_version: HOST_PROTOCOL_VERSION,
            build_id: thisProcessBuildId(),
            capabilities: [],
        },
        {
            type: "background_agents",
            running: 0,
            children: [],
            has_parent: false,
        },
        { type: "history", entries: [{ kind: "reasoning", text: "follow the stars" }], seq: 0 },
    ]);
});

test("stdio forwards unsent prompt facts with their attachment identities", async () => {
    const client = new FakeAttachedAgentClient();
    const input = new Readable({ read() {} });
    let output = "";
    const written = Promise.withResolvers<void>();
    const run = runAttachedStdioBridge(input, {
        write: (text) => {
            output += text;
            if (text.includes('"type":"history"')) written.resolve();
        },
    }, client);
    client.updates.push({
        type: "history", entries: [], seq: 0,
        unsentPrompts: [{ content: "check the chart", attachmentIds: ["image-1"] }],
    });
    await written.promise;
    input.push(null);
    await run;
    const frames = output.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(frames.find((frame) => frame.type === "history")).toMatchObject({
        unsentPrompts: [{ content: "check the chart", attachmentIds: ["image-1"] }],
    });
});

test("stdio forwards current background agents and later pushes", async () => {
    const client = new FakeAttachedAgentClient({
        running: 1,
        children: ["child-1"],
        has_parent: true,
    });
    const input = new Readable({ read() {} });
    let output = "";
    let run!: Promise<void>;
    const backgroundWritten = new Promise<void>((resolve) => {
        run = runAttachedStdioBridge(
            input,
            {
                write: (text) => {
                    output += text;
                    if (text.includes('"running":2')) resolve();
                },
            },
            client,
        );
    });

    client.emitBackgroundAgents({
        running: 2,
        children: ["child-1", "child-2"],
        has_parent: true,
    });
    await backgroundWritten;
    input.push('{"type":"detach"}\n');
    await run;
    expect(output.split("\n").filter(Boolean).map((line) => JSON.parse(line)))
        .toContainEqual({
            type: "background_agents",
            running: 2,
            children: ["child-1", "child-2"],
            has_parent: true,
        });
});

test("stdio forwards the current work index and later pushes", async () => {
    const client = new FakeAttachedAgentClient();
    const initial: WorkIndexSnapshot = {
        rows: [],
        needs_you: 0,
        working: 0,
    };
    const changed: WorkIndexSnapshot = {
        rows: [{
            id: "approval:agent-2",
            session_id: "agent-2",
            session_path: "/sessions/agent-2.jsonl",
            title: "Review changes",
            section: "needs_you",
            reason: "approval",
            summary: "Approve bash",
            workspace: "/workspace",
            updated_at: "2026-08-22T12:00:00.000Z",
        }],
        needs_you: 1,
        working: 0,
    };
    client.setWorkIndex(initial);
    const input = new Readable({ read() {} });
    let output = "";
    let sawChanged!: () => void;
    const changedWritten = new Promise<void>((resolve) => sawChanged = resolve);
    const run = runAttachedStdioBridge(
        input,
        {
            write: (text) => {
                output += text;
                if (text.includes('"needs_you":1')) sawChanged();
            },
        },
        client,
    );

    client.emitWorkIndex(changed);
    await changedWritten;
    input.push('{"type":"detach"}\n');
    await run;

    const frames = output.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(frames[0]).toMatchObject({ type: "stdio_attached" });
    expect(frames.slice(2)).toEqual([
        { type: "work_index", index: initial },
        { type: "work_index", index: changed },
    ]);
});

test("stdio refuses a queued-prompt withdrawal when the attachment lacks correlated results", async () => {
    const client = new FakeAttachedAgentClient();
    let output = "";
    await runAttachedStdioBridge(
        Readable.from([
            '{"type":"withdraw_queued_prompt","requestId":"withdraw-1"}\n',
            '{"type":"detach"}\n',
        ]),
        { write: (text) => output += text },
        client,
    );

    expect(client.sent).toEqual([]);
    expect(output.split("\n").filter(Boolean).map((line) => JSON.parse(line))).toContainEqual({
        type: "stdio_rejected",
        line: 1,
        reason: "queued prompt recall needs a host that correlates withdrawal results",
    });
});

test("stdio refuses a withdrawal when its attachment cannot check and send atomically", async () => {
    const client = new FakeAttachedAgentClient();
    client.capabilities = ["prompt-queue.withdraw-correlated.v1"];
    (client as { sendIfCapable?: unknown }).sendIfCapable = undefined;
    let output = "";
    await runAttachedStdioBridge(
        Readable.from([
            '{"type":"withdraw_queued_prompt","requestId":"withdraw-1"}\n',
            '{"type":"detach"}\n',
        ]),
        { write: (text) => output += text },
        client,
    );

    expect(client.sent).toEqual([]);
    expect(output.split("\n").filter(Boolean).map((line) => JSON.parse(line))).toContainEqual({
        type: "stdio_rejected",
        line: 1,
        reason: "queued prompt recall needs a host that correlates withdrawal results",
    });
});

test("stdio sends a prompt with an output schema only to a host that checks it", async () => {
    const line = { type: "prompt", content: "Count the gold.", requestId: "r1", outputSchema: { type: "object" } };
    for (const supported of [true, false]) {
        const client = new FakeAttachedAgentClient();
        client.capabilities = supported ? ["agent.output-schema.v1"] : ["agent.turn-result.v1"];
        let output = "";
        await runAttachedStdioBridge(
            Readable.from([`${JSON.stringify(line)}\n`, '{"type":"detach"}\n']),
            { write: (text) => output += text },
            client,
        );
        expect(client.sent).toEqual((supported ? [line] : []) as typeof client.sent);
        const rejected = output.split("\n").filter(Boolean).map((text) => JSON.parse(text))
            .filter((frame) => frame.type === "prompt_rejected");
        expect(rejected).toEqual(supported
            ? []
            : [{ type: "prompt_rejected", reason: "outputSchema needs a newer host", requestId: "r1" }]);
    }
});

test("stdio forwards a correlated withdrawal and its result unchanged", async () => {
    const client = new FakeAttachedAgentClient();
    client.capabilities = ["prompt-queue.withdraw-correlated.v1"];
    const input = new Readable({ read() {} });
    let output = "";
    let sawWithdrawn!: () => void;
    let sawCommand!: () => void;
    const withdrawnWritten = new Promise<void>((resolve) => sawWithdrawn = resolve);
    const commandSent = new Promise<void>((resolve) => sawCommand = resolve);
    client.onCommand((command) => {
        if (command.type === "withdraw_queued_prompt") sawCommand();
    });
    const run = runAttachedStdioBridge(input, {
        write: (text) => {
            output += text;
            if (text.includes('"type":"prompt_withdrawn"')) sawWithdrawn();
        },
    }, client);

    input.push('{"type":"withdraw_queued_prompt","requestId":"withdraw-1"}\n');
    await commandSent;
    client.updates.push({
        type: "prompt_withdrawn",
        requestId: "withdraw-1",
        content: "redo",
        attachmentIds: ["image-1"],
        seq: 2,
    });
    await withdrawnWritten;
    input.push('{"type":"detach"}\n');
    await run;

    expect(client.sent).toContainEqual({ type: "withdraw_queued_prompt", requestId: "withdraw-1" });
    expect(output.split("\n").filter(Boolean).map((line) => JSON.parse(line))).toContainEqual({
        type: "prompt_withdrawn",
        requestId: "withdraw-1",
        content: "redo",
        attachmentIds: ["image-1"],
        seq: 2,
    });
});

test("stdio forwards UI requests and responses unchanged", async () => {
    const client = new FakeAttachedAgentClient();
    const input = new Readable({ read() {} });
    const request: AgentUpdate = {
        type: "ui_request",
        requestId: "question-1",
        request: {
            type: "user_question",
            question: "Continue?",
            choices: [{ id: "yes", label: "Yes" }],
        },
        seq: 1,
    };
    const response: ClientCommand = {
        type: "ui_response",
        requestId: "question-1",
        response: { type: "user_question", outcome: "selected", choiceId: "yes" },
    };
    let output = "";
    let sawRequest!: () => void;
    let sawResponse!: () => void;
    const requestWritten = new Promise<void>((resolve) => sawRequest = resolve);
    const responseForwarded = new Promise<void>((resolve) => sawResponse = resolve);
    const stopWatching = client.onCommand((command) => {
        if (command.type === "ui_response") sawResponse();
    });
    const run = runAttachedStdioBridge(
        input,
        {
            write: (text) => {
                output += text;
                if (text.includes('"type":"ui_request"')) sawRequest();
            },
        },
        client,
    );

    client.updates.push(request);
    await requestWritten;
    input.push(`${JSON.stringify(response)}\n`);
    await responseForwarded;
    input.push('{"type":"detach"}\n');
    await run;
    stopWatching();

    expect(output.split("\n").filter(Boolean).map((line) => JSON.parse(line))[2])
        .toEqual(request);
    expect(client.sent).toContainEqual(response);
});

test("stdio forwards extension command responses", async () => {
    const client = new FakeAttachedAgentClient();
    let output = "";
    await runAttachedStdioBridge(
        Readable.from([
            '{"type":"list_extension_commands","request_id":"list-1"}\n',
            '{"type":"run_extension_command","request_id":"run-1","command":"hello","arguments_text":"world"}\n',
            '{"type":"detach"}\n',
        ]),
        { write: (text) => output += text },
        client,
    );

    expect(output.split("\n").filter(Boolean).map((line) => JSON.parse(line))).toEqual([
        {
            type: "stdio_attached",
            agent_id: "agent-1",
            workspace: "/workspace",
            protocol_version: HOST_PROTOCOL_VERSION,
            build_id: thisProcessBuildId(),
            capabilities: [],
        },
        {
            type: "background_agents",
            running: 0,
            children: [],
            has_parent: false,
        },
        {
            type: "extension_command_list",
            request_id: "list-1",
            commands: [{
                name: "hello",
                description: "Say hello",
                usage: "/hello",
                source: "test",
            }],
        },
        {
            type: "extension_command_result",
            request_id: "run-1",
            result: {
                version: 1,
                source: "test/hello",
                body: { kind: "text", text: "world" },
            },
        },
    ]);
});

test("stdio does not swallow an attached-host failure", async () => {
    const client = new FakeAttachedAgentClient();
    const run = runAttachedStdioBridge(
        new Readable({ read() {} }),
        { write: () => {} },
        client,
    );
    client.updates.fail(new Error("host connection lost"));

    await expect(run).rejects.toThrow("host connection lost");
});

test("stdio treats an already-aborted signal like a clean detach", async () => {
    const client = new FakeAttachedAgentClient();
    const stopping = new AbortController();
    stopping.abort();

    await runAttachedStdioBridge(
        new Readable({ read() {} }),
        { write: () => {} },
        client,
        { signal: stopping.signal },
    );

    expect(client.detached).toBe(true);
});

test("stdio drives a real resident host turn and leaves the agent running", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-stdio-host-"));
    const workspace = await realpath(root);
    const socketPath = join(root, "host.sock");
    const host = await startResidentHost({
        config: {
            schema_version: 1,
            provider: "openrouter",
            model: "moonshotai/kimi-k3",
            approval_mode: "auto",
        },
        createAdapter: () => new FauxAdapter([textResponse("hello")]),
        socketPath,
        lockPath: join(root, "host.json"),
        sessionDirectory: join(root, "sessions"),
        eventLogDirectory: join(root, "logs"),
    });

    try {
        const created = await createAgentThroughHost(socketPath, workspace);
        const client = await attachReconnectingAgent({
            socketPath: () => socketPath,
            agentId: created.id,
            buildId: thisProcessBuildId(),
        });
        try {
            const input = new Readable({ read() {} });
            const frames: Record<string, unknown>[] = [];
            let resolveTurn: (() => void) | undefined;
            const turnFinished = new Promise<void>((resolve) => {
                resolveTurn = resolve;
            });
            const run = runAttachedStdioBridge(
                input,
                {
                    write: (text) => {
                        for (const line of text.split("\n")) {
                            if (line.trim().length === 0) continue;
                            const frame = JSON.parse(line) as Record<string, unknown>;
                            frames.push(frame);
                            if (frame.type === "turn_finished") resolveTurn?.();
                        }
                    },
                },
                client,
            );

            input.push('{"type":"prompt","content":"say hi"}\n');
            await turnFinished;
            input.push(null);
            await run;

            expect(frames[0]).toEqual({
                type: "stdio_attached",
                agent_id: created.id,
                workspace,
                protocol_version: HOST_PROTOCOL_VERSION,
                build_id: thisProcessBuildId(),
                capabilities: expect.arrayContaining([
                    "prompt-queue.withdraw-correlated.v1",
                ]),
            });
            expect(frames.some((frame) => frame.type === "context"
                && typeof (frame.measurement as { capacity?: unknown })?.capacity === "number"))
                .toBe(true);
            expect(frames.some((frame) => frame.type === "turn_finished")).toBe(true);
        } finally {
            if (!client.closed) client.close();
        }

        expect(await listAgentsThroughHost(socketPath)).toContainEqual(
            expect.objectContaining({ id: created.id }),
        );
    } finally {
        await host.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("stdio carries a breaker trip out of a real resident host turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-stdio-breaker-"));
    const workspace = await realpath(root);
    const socketPath = join(root, "host.sock");
    const host = await startResidentHost({
        config: {
            schema_version: 1,
            provider: "openrouter",
            model: "moonshotai/kimi-k3",
            approval_mode: "readonly",
        },
        createAdapter: () =>
            new FauxAdapter([
                toolCallResponse("b1", "bash", { command: "touch one" }),
                toolCallResponse("b2", "bash", { command: "touch two" }),
                toolCallResponse("b3", "bash", { command: "touch three" }),
                textResponse("stopped"),
            ]),
        socketPath,
        lockPath: join(root, "host.json"),
        sessionDirectory: join(root, "sessions"),
        eventLogDirectory: join(root, "logs"),
    });

    try {
        const created = await createAgentThroughHost(socketPath, workspace);
        const client = await attachReconnectingAgent({
            socketPath: () => socketPath,
            agentId: created.id,
            buildId: thisProcessBuildId(),
        });
        try {
            const input = new Readable({ read() {} });
            const frames: Record<string, unknown>[] = [];
            let resolveTurn: (() => void) | undefined;
            const turnFinished = new Promise<void>((resolve) => {
                resolveTurn = resolve;
            });
            const run = runAttachedStdioBridge(
                input,
                {
                    write: (text) => {
                        for (const line of text.split("\n")) {
                            if (line.trim().length === 0) continue;
                            const frame = JSON.parse(line) as Record<string, unknown>;
                            frames.push(frame);
                            if (frame.type === "turn_finished") resolveTurn?.();
                        }
                    },
                },
                client,
            );

            input.push('{"type":"prompt","content":"run the script"}\n');
            await turnFinished;
            input.push(null);
            await run;

            const trips = frames.filter(
                (frame) => frame.type === "tool_breaker_tripped",
            );
            expect(trips).toHaveLength(1);
            expect(trips[0]).toMatchObject({
                type: "tool_breaker_tripped",
                tool: "bash",
                denials: 3,
                action: "withheld",
            });
            expect(typeof trips[0]!.seq).toBe("number");
        } finally {
            if (!client.closed) client.close();
        }
    } finally {
        await host.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("vera stdio creates, attaches, and resumes through a temporary host", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-stdio-cli-"));
    const runtime = join(root, "runtime");
    await mkdir(runtime, { recursive: true });
    const startHost = (
        responses: AssistantMessage[],
    ): ReturnType<typeof startResidentHost> => startResidentHost({
        config: {
            schema_version: 1,
            provider: "openrouter",
            model: "moonshotai/kimi-k3",
            approval_mode: "auto",
        },
        createAdapter: () => new FauxAdapter(responses),
        socketPath: join(runtime, "host.sock"),
        lockPath: join(runtime, "host.json"),
        sessionDirectory: join(runtime, "sessions"),
        eventLogDirectory: join(runtime, "logs"),
    });
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined =
        await startHost([textResponse("created"), textResponse("attached")]);
    const attach = spyOn(ResidentAgent.prototype, "attach");

    try {
        const createdFrames = await driveStdio([], "create a session", true);
        expect(createdFrames[0]).toMatchObject({
            type: "stdio_attached",
            workspace: process.cwd(),
            protocol_version: HOST_PROTOCOL_VERSION,
            build_id: thisProcessBuildId(),
        });
        expect(createdFrames).toContainEqual(expect.objectContaining({
            type: "stdio_rejected",
            line: 1,
            reason: "invalid JSON",
        }));
        expect(createdFrames.some((frame) => frame.type === "context"
            && typeof (frame.measurement as { capacity?: unknown })?.capacity
                === "number")).toBe(true);

        const agentId = createdFrames[0]?.agent_id;
        if (typeof agentId !== "string") {
            throw new Error("stdio did not report its created agent id");
        }
        expect(historyFrame(createdFrames).entries).toHaveLength(0);
        expect(historyFrame(createdFrames).page).toMatchObject({ pageVersion: 1, hasMore: false });
        expect(attach.mock.calls.at(-1)?.[1]).toBe(CLIENT_ATTACHMENT_QUEUE_LIMITS);

        const attachedFrames = await driveStdio(
            ["--attach", agentId],
            "attach to the session",
        );
        expect(attachedFrames[0]).toMatchObject({
            type: "stdio_attached",
            agent_id: agentId,
        });
        expect(historyFrame(attachedFrames).entries).toHaveLength(2);
        expect(historyFrame(attachedFrames).page).toMatchObject({ pageVersion: 1, hasMore: false });

        const registered = (await listAgentsThroughHost(join(runtime, "host.sock")))
            .find((agent) => agent.id === agentId);
        if (registered === undefined) {
            throw new Error("created stdio agent was not registered");
        }
        await host.close();
        host = undefined;
        const entryCount = await appendHistory(
            registered.session_path,
            HISTORY_PAGE_MAX_ENTRIES + 20,
        );
        expect(entryCount).toBeGreaterThan(HISTORY_PAGE_MAX_ENTRIES);
        host = await startHost([
            textResponse("resumed"),
            textResponse("attached again"),
        ]);

        const resumedFrames = await driveStdio(
            ["--resume", registered.session_path],
            "resume the session",
        );
        expect(resumedFrames[0]).toMatchObject({
            type: "stdio_attached",
            workspace: process.cwd(),
        });
        expect(historyFrame(resumedFrames).entries.length)
            .toBeLessThanOrEqual(HISTORY_PAGE_MAX_ENTRIES);
        expect(historyFrame(resumedFrames).entries).not.toContainEqual({
            kind: "harness", text: CRASH_CUT_MESSAGE, tone: "soft",
        });
        expect(historyFrame(resumedFrames).page?.hasMore).toBe(true);
        expect(resumedFrames.some((frame) => frame.type === "turn_finished"))
            .toBe(true);

        const resumedAgentId = resumedFrames[0]?.agent_id;
        if (typeof resumedAgentId !== "string") {
            throw new Error("stdio did not report its resumed agent id");
        }
        const largeAttachFrames = await driveStdio(
            ["--attach", resumedAgentId],
            "attach to the larger session",
        );
        expect(historyFrame(largeAttachFrames).entries.length)
            .toBeLessThanOrEqual(HISTORY_PAGE_MAX_ENTRIES);
        expect(historyFrame(largeAttachFrames).page?.hasMore).toBe(true);
    } finally {
        attach.mockRestore();
        await host?.close();
        await rm(root, { recursive: true, force: true });
    }

    async function driveStdio(
        args: readonly string[],
        prompt: string,
        rejectFirst = false,
    ): Promise<readonly Record<string, unknown>[]> {
        const child = Bun.spawn([
            process.execPath,
            "clients/cli/main.ts",
            "stdio",
            ...args,
        ], {
            cwd: process.cwd(),
            env: {
                ...process.env,
                VERA_HOME: root,
            },
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
        });
        try {
            const input = child.stdin as {
                write(value: string): unknown;
                end(): unknown;
            };
            const output = collectProcessFrames(
                child.stdout as ReadableStream<Uint8Array>,
            );
            const errorOutput = new Response(
                child.stderr as ReadableStream<Uint8Array>,
            ).text();
            if (rejectFirst) input.write("not json\n");
            input.write(`${JSON.stringify({ type: "prompt", content: prompt })}\n`);
            await output.turnFinished;
            input.end();

            const [frames, exitCode, errors] = await Promise.all([
                output.done,
                child.exited,
                errorOutput,
            ]);
            expect(exitCode).toBe(0);
            expect(errors).toBe("");
            expect(frames.some((frame) => frame.type === "turn_finished"))
                .toBe(true);
            return frames;
        } finally {
            if (!child.killed) {
                child.kill("SIGKILL");
                await child.exited;
            }
        }
    }
}, 20_000);

class FakeAttachedAgentClient implements AttachedAgentClient {
    readonly agentId = "agent-1";
    readonly workspace = "/workspace";
    readonly lastSequence = undefined;
    capabilities: string[] = [];
    private currentBackgroundAgents: BackgroundAgentsSnapshot = {
        running: 0,
        children: [],
        has_parent: false,
    };
    readonly updates = new AsyncQueue<AgentUpdate>();
    readonly sent: ClientCommand[] = [];
    detached = false;
    private currentWorkIndex: WorkIndexSnapshot | undefined;
    private readonly backgroundListeners = new Set<
        (agents: BackgroundAgentsSnapshot) => void
    >();
    private readonly workIndexListeners = new Set<
        (index: WorkIndexSnapshot) => void
    >();
    private readonly commandListeners = new Set<
        (command: ClientCommand) => void
    >();

    constructor(backgroundAgents?: BackgroundAgentsSnapshot) {
        if (backgroundAgents !== undefined) {
            this.currentBackgroundAgents = backgroundAgents;
        }
    }

    supportsHostCapability(capability: string): boolean {
        return this.capabilities.includes(capability);
    }

    readImageAttachment(): Promise<never> {
        return Promise.reject(new Error("unused"));
    }

    requestHistoryPage(): Promise<never> {
        return Promise.reject(new Error("History paging is not supported"));
    }

    backgroundCommandCount: number | undefined;

    readBackgroundCommandCount(): Promise<number> {
        return this.backgroundCommandCount === undefined
            ? Promise.reject(new Error("Background command counts are not supported"))
            : Promise.resolve(this.backgroundCommandCount);
    }

    get backgroundAgents(): BackgroundAgentsSnapshot {
        return this.currentBackgroundAgents;
    }

    onBackgroundAgents(
        listener: (agents: BackgroundAgentsSnapshot) => void,
    ): () => void {
        this.backgroundListeners.add(listener);
        return () => this.backgroundListeners.delete(listener);
    }

    emitBackgroundAgents(agents: BackgroundAgentsSnapshot): void {
        this.currentBackgroundAgents = agents;
        for (const listener of this.backgroundListeners) listener(agents);
    }

    get workIndex(): WorkIndexSnapshot | undefined {
        return this.currentWorkIndex;
    }

    onWorkIndex(listener: (index: WorkIndexSnapshot) => void): () => void {
        this.workIndexListeners.add(listener);
        return () => this.workIndexListeners.delete(listener);
    }

    readonly sessionTitle = undefined;

    onSessionTitle(): () => void {
        return () => undefined;
    }

    onSessionShow(): () => void {
        return () => undefined;
    }

    readonly stopWait = undefined;
    readonly hostLost = false;

    onStopWait(): () => void {
        return () => undefined;
    }

    setWorkIndex(index: WorkIndexSnapshot): void {
        this.currentWorkIndex = index;
    }

    emitWorkIndex(index: WorkIndexSnapshot): void {
        this.setWorkIndex(index);
        for (const listener of this.workIndexListeners) listener(index);
    }

    onCommand(listener: (command: ClientCommand) => void): () => void {
        this.commandListeners.add(listener);
        return () => this.commandListeners.delete(listener);
    }

    send(command: ClientCommand): Promise<void> {
        this.sent.push(command);
        for (const listener of this.commandListeners) listener(command);
        return Promise.resolve();
    }

    sendIfCapable(command: ClientCommand, capability: string): Promise<boolean> {
        if (!this.supportsHostCapability(capability)) return Promise.resolve(false);
        return this.send(command).then(() => true);
    }

    receive(signal?: AbortSignal): Promise<AgentUpdate> {
        return this.updates.receive(signal);
    }

    listExtensionCommands(): Promise<readonly ExtensionCommandDescriptor[]> {
        return Promise.resolve([{
            name: "hello",
            description: "Say hello",
            usage: "/hello",
            source: "test",
        }]);
    }

    runExtensionCommand(
        _command: string,
        argumentsText: string,
    ): Promise<ExtensionCommandResult> {
        return Promise.resolve({
            version: 1,
            source: "test/hello",
            body: { kind: "text", text: argumentsText },
        });
    }

    async detach(): Promise<void> {
        this.detached = true;
        this.updates.fail(new Error("detached"));
    }

    close(): void {
        this.updates.fail(new Error("closed"));
    }

    get closed(): boolean {
        return this.detached;
    }
}

function historyFrame(
    frames: readonly Record<string, unknown>[],
): { readonly entries: readonly unknown[]; readonly page?: { readonly pageVersion?: number; readonly hasMore?: boolean } } {
    const frame = frames.find((candidate) => candidate.type === "history");
    if (frame === undefined) {
        throw new Error("stdio did not send history");
    }
    return frame as {
        readonly entries: readonly unknown[];
        readonly page?: { readonly pageVersion?: number; readonly hasMore?: boolean };
    };
}

async function appendHistory(path: string, count: number): Promise<number> {
    const store = await SessionStore.open(path);
    for (let index = 0; index < count; index += 1) {
        await store.appendMessage(index % 2 === 0
            ? { role: "user", content: [{ type: "text", text: `earlier message ${index}` }] }
            : textResponse(`earlier message ${index}`));
    }
    return store.messages().length;
}

function textResponse(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function toolCallResponse(
    id: string,
    name: string,
    input: Record<string, unknown>,
): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "tool_call", id, name, input }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

function collectProcessFrames(
    stream: ReadableStream<Uint8Array>,
): {
    readonly turnFinished: Promise<void>;
    readonly done: Promise<readonly Record<string, unknown>[]>;
} {
    const frames: Record<string, unknown>[] = [];
    let resolveTurn: (() => void) | undefined;
    let rejectTurn: ((error: Error) => void) | undefined;
    const turnFinished = new Promise<void>((resolve, reject) => {
        resolveTurn = resolve;
        rejectTurn = reject;
    });
    const done = (async (): Promise<readonly Record<string, unknown>[]> => {
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        let buffered = "";
        try {
            while (true) {
                const { done: ended, value } = await reader.read();
                buffered += decoder.decode(value, { stream: !ended });
                let newline = buffered.indexOf("\n");
                while (newline !== -1) {
                    const line = buffered.slice(0, newline);
                    buffered = buffered.slice(newline + 1);
                    if (line.trim().length > 0) {
                        const frame = JSON.parse(line) as Record<string, unknown>;
                        frames.push(frame);
                        if (frame.type === "turn_finished") resolveTurn?.();
                    }
                    newline = buffered.indexOf("\n");
                }
                if (ended) break;
            }
            if (!frames.some((frame) => frame.type === "turn_finished")) {
                rejectTurn?.(new Error("vera stdio exited before turn_finished"));
            }
            return frames;
        } catch (error) {
            rejectTurn?.(error instanceof Error ? error : new Error(String(error)));
            throw error;
        } finally {
            reader.releaseLock();
        }
    })();
    return { turnFinished, done };
}
