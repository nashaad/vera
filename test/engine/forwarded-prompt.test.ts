import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ImageAttachmentService, readSessionImageContent } from "../../src/attachments/service.ts";
import { IMAGE_ATTACHMENT_LIMITS } from "../../src/attachments/image.ts";
import { EngineEventBus } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter, type InboundTurn } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { createProtocolEncoder, type AgentUpdateSender } from "../../src/engine/protocol.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelRequest,
} from "../../src/model/types.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";

const PNG_BYTES = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
);
const RED_PNG_BYTES = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
);

test("@core forwarded words commit as a marked user message before the prompt", async () => {
    const { channel, state, requests, adapter } = setup();
    channel.client.send({
        type: "prompt",
        content: "Carry on with the thread.",
        forwarded: { content: "The person's exact words.", from: "source-a" },
    });
    const updates = await runOneTurn(channel, state, adapter);

    expect(state.messages.filter((message) => message.role === "user")).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "The person's exact words." }],
            forwardedFrom: "source-a",
        },
        {
            role: "user",
            content: [{ type: "text", text: "Carry on with the thread." }],
        },
    ]);
    expect(requests[0]?.messages.filter((message) => message.role === "user")).toMatchObject([
        { content: [{ type: "text", text: "The person's exact words." }] },
        { content: [{ type: "text", text: "Carry on with the thread." }] },
    ]);
    expect(requests[0]?.messages[0]).not.toHaveProperty("forwardedFrom");
    expect(updates.filter((update) => update.type === "user_prompt")).toMatchObject([
        { type: "user_prompt", content: "The person's exact words.", forwarded_from: "source-a" },
        { type: "user_prompt", content: "Carry on with the thread." },
    ]);
});

test("@core forwarded image attachments commit on the forwarded message", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-forwarded-images-"));
    try {
        const store = await SessionStore.create(join(root, "session.jsonl"), {
            sessionId: "forwarded-images",
            cwd: root,
        });
        const first = await new ImageAttachmentService(store, IMAGE_ATTACHMENT_LIMITS)
            .attach(PNG_BYTES, "crow.png");
        const second = await new ImageAttachmentService(store, IMAGE_ATTACHMENT_LIMITS)
            .attach(RED_PNG_BYTES, "gate.png");
        const { channel, state, requests, adapter } = setup(
            store,
            (attachmentId) => readSessionImageContent(store, attachmentId),
        );
        channel.client.send({
            type: "prompt",
            content: "Carry on with the thread.",
            forwarded: {
                content: "Here is the crow.",
                from: "source-a",
                attachmentIds: [first.id, second.id],
            },
        });
        const updates = await runOneTurn(channel, state, adapter);

    expect(state.messages.filter((message) => message.role === "user")).toEqual([
        {
            role: "user",
            content: [
                { type: "text", text: "Here is the crow." },
                { type: "image_attachment", attachmentId: first.id },
                { type: "image_attachment", attachmentId: second.id },
            ],
            forwardedFrom: "source-a",
        },
        {
            role: "user",
            content: [{ type: "text", text: "Carry on with the thread." }],
        },
    ]);
    const requested = requests[0]?.messages.filter((message) => message.role === "user") ?? [];
    expect(requested.map((message) => message.content.map((part) => part.type))).toEqual([
        ["text", "image", "image"],
        ["text"],
    ]);
    expect(requested[0]?.content[0]).toEqual({ type: "text", text: "Here is the crow." });
    expect(updates.filter((update) => update.type === "user_prompt")).toMatchObject([
        {
            type: "user_prompt",
            content: "Here is the crow.",
            forwarded_from: "source-a",
            attachments: [{ id: first.id }, { id: second.id }],
        },
        { type: "user_prompt", content: "Carry on with the thread." },
    ]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core an empty prompt sends only the forwarded words, marked", async () => {
    const { channel, state, requests, adapter } = setup();
    channel.client.send({
        type: "prompt",
        content: "",
        forwarded: { content: "Only these words.", from: "source-a" },
    });
    const updates = await runOneTurn(channel, state, adapter);

    expect(state.messages.filter((message) => message.role === "user")).toEqual([{
        role: "user",
        content: [{ type: "text", text: "Only these words." }],
        forwardedFrom: "source-a",
    }]);
    expect(requests[0]?.messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(updates.filter((update) => update.type === "user_prompt")).toMatchObject([
        { type: "user_prompt", content: "Only these words.", forwarded_from: "source-a" },
    ]);
});

test("@core sourceAgentId marks the prompt, not the forwarded words, and stays out of requests", async () => {
    const { channel, state, requests, adapter } = setup();
    channel.client.send({
        type: "prompt",
        content: "Carry on with the thread.",
        forwarded: { content: "The person's exact words.", from: "source-a" },
        sourceAgentId: "agent-1",
    });
    const updates = await runOneTurn(channel, state, adapter);

    expect(state.messages.filter((message) => message.role === "user")).toEqual([
        {
            role: "user",
            content: [{ type: "text", text: "The person's exact words." }],
            forwardedFrom: "source-a",
        },
        {
            role: "user",
            content: [{ type: "text", text: "Carry on with the thread." }],
            sourceAgentId: "agent-1",
        },
    ]);
    for (const message of requests[0]?.messages.filter((candidate) => candidate.role === "user") ?? []) {
        expect(message).not.toHaveProperty("sourceAgentId");
    }
    expect(updates.filter((update) => update.type === "user_prompt")).toMatchObject([
        { type: "user_prompt", content: "The person's exact words.", forwarded_from: "source-a" },
        { type: "user_prompt", content: "Carry on with the thread." },
    ]);
    for (const update of updates.filter((candidate) => candidate.type === "user_prompt")) {
        expect(update).not.toHaveProperty("sourceAgentId");
    }
});

test("@core a forwarded-only prompt ignores a sourceAgentId and commits without one", async () => {
    const { channel, state, requests, adapter } = setup();
    const inbound = state.inbound;
    const startTurn = inbound.startTurn.bind(inbound);
    let started: InboundTurn | undefined;
    inbound.startTurn = async () => {
        started = await startTurn();
        return started;
    };
    channel.client.send({
        type: "prompt",
        content: "",
        forwarded: { content: "Only these words.", from: "source-a" },
        sourceAgentId: "agent-1",
    });
    const updates = await runOneTurn(channel, state, adapter);

    expect(state.messages.filter((message) => message.role === "user")).toEqual([{
        role: "user",
        content: [{ type: "text", text: "Only these words." }],
        forwardedFrom: "source-a",
    }]);
    expect(started).toBeDefined();
    expect(started?.prompt).not.toHaveProperty("sourceAgentId");
    expect(requests[0]?.messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(updates.filter((update) => update.type === "user_prompt")).toMatchObject([
        { type: "user_prompt", content: "Only these words.", forwarded_from: "source-a" },
    ]);
});

function setup(
    store: RunTurnState["store"] = new InMemorySessionStore(),
    readImageContent?: RunTurnState["readImageContent"],
): {
    readonly channel: ReturnType<typeof createInProcessChannel>;
    readonly state: RunTurnState;
    readonly requests: ModelRequest[];
    readonly adapter: ModelAdapter;
} {
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([assistantText("done")]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine as AgentUpdateSender));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        ...(readImageContent === undefined ? {} : { readImageContent }),
        toolRuntime: new ToolRuntime("/work/vera"),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
    };
    return { channel, state, requests, adapter };
}

async function runOneTurn(
    channel: ReturnType<typeof createInProcessChannel>,
    state: RunTurnState,
    adapter: ModelAdapter,
): Promise<readonly { readonly type: string }[]> {
    const turn = runTurn(adapter, "test", state);
    const updates: { readonly type: string }[] = [];
    while (true) {
        const update = await channel.client.receive();
        updates.push(update);
        if (update.type === "turn_finished") break;
    }
    await turn;
    return updates;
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
