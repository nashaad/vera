import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { runHeadlessLoop } from "../../src/engine/run-turn.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelMessage,
    type ModelRequest,
} from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("@core a marked prompt that arrives mid-turn keeps its marker through the queue, commit and reopen", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-marked-mid-turn-"));
    try {
        const store = await SessionStore.create(join(root, "session.jsonl"), {
            sessionId: "marked-mid-turn",
            cwd: root,
        });
        const channel = createInProcessChannel();
        let firstStream!: ModelEventStream;
        let firstStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            firstStarted = resolve;
        });
        const requests: ModelRequest[] = [];
        const adapter: ModelAdapter = {
            stream(request) {
                requests.push(request);
                const stream = new ModelEventStream();
                if (requests.length === 1) {
                    firstStream = stream;
                    firstStarted();
                } else {
                    stream.push({ type: "done", message: assistant("done") });
                }
                return stream;
            },
        };
        void runHeadlessLoop(channel.engine, adapter, "test", undefined, {
            approvalMode: "auto",
            loadOptionalContext: false,
        }, {
            sessionStore: store,
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
        });

        channel.client.send({ type: "prompt", content: "first" });
        await started;
        channel.client.send({
            type: "prompt",
            content: "brief",
            sourceAgentId: "agent-1",
            approvalUserText: "clean the ship",
        });
        const queued = await waitFor(() =>
            store.queuedPrompts().length > 0 ? store.queuedPrompts() : undefined
        );
        expect(queued).toEqual([{
            type: "queued_prompt",
            id: expect.any(String),
            timestamp: expect.any(String),
            content: "brief",
            sourceAgentId: "agent-1",
            approvalUserText: "clean the ship",
        }]);

        firstStream.push({ type: "done", message: toolUse() });
        await waitFor(() =>
            store.messages().some((message) => text(message) === "done") || undefined
        );

        expect(store.messages()).toContainEqual(expect.objectContaining({
            role: "user",
            content: [{ type: "text", text: "brief" }],
            sourceAgentId: "agent-1",
            approvalUserText: "clean the ship",
        }));
        expect(store.queuedPrompts()).toEqual([]);

        const reopened = await SessionStore.open(store.path);
        expect(reopened.messages()).toContainEqual(expect.objectContaining({
            role: "user",
            content: [{ type: "text", text: "brief" }],
            sourceAgentId: "agent-1",
            approvalUserText: "clean the ship",
        }));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a forwarded-only prompt arrives mid-turn without a marker and commits", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-forwarded-only-mid-turn-"));
    try {
        const store = await SessionStore.create(join(root, "session.jsonl"), {
            sessionId: "forwarded-only-mid-turn",
            cwd: root,
        });
        const channel = createInProcessChannel();
        let firstStream!: ModelEventStream;
        let firstStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            firstStarted = resolve;
        });
        const requests: ModelRequest[] = [];
        const adapter: ModelAdapter = {
            stream(request) {
                requests.push(request);
                const stream = new ModelEventStream();
                if (requests.length === 1) {
                    firstStream = stream;
                    firstStarted();
                } else {
                    stream.push({ type: "done", message: assistant("done") });
                }
                return stream;
            },
        };
        void runHeadlessLoop(channel.engine, adapter, "test", undefined, {
            approvalMode: "auto",
            loadOptionalContext: false,
        }, {
            sessionStore: store,
            readApprovalMode: () => "auto",
            updateApprovalMode: async () => undefined,
        });

        channel.client.send({ type: "prompt", content: "first" });
        await started;
        channel.client.send({
            type: "prompt",
            content: "",
            forwarded: { content: "the person's words", from: "source-a" },
            sourceAgentId: "agent-1",
        });
        const queued = await waitFor(() =>
            store.queuedPrompts().length > 0 ? store.queuedPrompts() : undefined
        );
        expect(queued).toEqual([{
            type: "queued_prompt",
            id: expect.any(String),
            timestamp: expect.any(String),
            content: "",
            forwarded: { content: "the person's words", from: "source-a" },
        }]);

        firstStream.push({ type: "done", message: toolUse() });
        await waitFor(() =>
            store.messages().some((message) => text(message) === "done") || undefined
        );

        const forwarded = store.messages().filter((message) => text(message) === "the person's words");
        expect(forwarded).toHaveLength(1);
        expect(forwarded[0]).toMatchObject({
            role: "user",
            content: [{ type: "text", text: "the person's words" }],
            forwardedFrom: "source-a",
        });
        expect(forwarded[0]).not.toHaveProperty("sourceAgentId");
        expect(store.queuedPrompts()).toEqual([]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

async function waitFor<T>(read: () => T | undefined, timeoutMs = 5_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = read();
        if (value !== undefined) return value;
        await Bun.sleep(5);
    }
    throw new Error("Timed out waiting for the engine");
}

function text(message: ModelMessage): string {
    return message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
}

function toolUse(): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "tool_call", id: "list-call", name: "list", input: { path: "." } }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

function assistant(value: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text: value }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}
