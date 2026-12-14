import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { subagentPoolPolicy } from "../../src/host/subagent-policy.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { defaultSessionDirectory, readSessionHeader } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const POLICY = { answerTimeoutMs: 5_000 };

function response(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "openrouter", api: "scripted", model: "parent" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function toolCall(id: string, name: string, input: Record<string, unknown>): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "tool_call", id, name, input }],
        source: { provider: "openrouter", api: "scripted", model: "parent" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

async function waitForTurn(attachment: { receive(signal?: AbortSignal): Promise<unknown> }): Promise<void> {
    const signal = AbortSignal.timeout(10_000);
    for (;;) {
        const update = await attachment.receive(signal) as Update;
        if (update.type === "agent_failed") throw new Error(String(update.detail));
        if (update.type === "turn_finished") return;
    }
}

test("@core a foreground subagent of an unattended session is stored unattended", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-unattended-fg-"));
    // Foreground children are stored in the default session directory, so the home is scratch for this test.
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = join(root, "home");
    const configPath = join(root, "config.json");
    await writeFile(configPath, JSON.stringify({
        schema_version: 1, provider: "openrouter", model: "parent", approval_mode: "auto",
    }));
    let adapters = 0;
    const registry = new AgentRegistry({
        createAdapter() {
            adapters += 1;
            const responses = adapters === 1
                ? [toolCall("spawn", "subagent", { description: "do the work" }), response("parent finished")]
                : [response("child finished")];
            const adapter = new FauxAdapter(responses);
            return { stream: (request) => adapter.stream(request) };
        },
        provider: "openrouter",
        model: "parent",
        approvalMode: "auto",
        readPool: () => [],
        readPolicy: () => subagentPoolPolicy({ userPath: join(root, "pool.json"), configPath }),
        sessionPathForId: (id) => join(root, `${id}.jsonl`),
    });
    try {
        const parent = await registry.create({
            id: "parent",
            workspace: root,
            sessionPath: join(root, "parent.jsonl"),
            unattended: POLICY,
        });
        const attachment = parent.attach();
        attachment.send({ type: "prompt", content: "delegate" });
        await waitForTurn(attachment);

        expect((await readSessionHeader(join(root, "parent.jsonl"))).unattended).toEqual(POLICY);
        const directory = defaultSessionDirectory();
        const children: string[] = [];
        for (const name of await readdir(directory)) {
            if (!name.endsWith(".jsonl")) continue;
            const header = await readSessionHeader(join(directory, name));
            if (header.parentId === "parent") children.push(name);
        }
        expect(children.length).toBeGreaterThan(0);
        for (const name of children) {
            expect((await readSessionHeader(join(directory, name))).unattended).toEqual(POLICY);
        }
    } finally {
        await registry.close();
        if (previousHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousHome;
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a background subagent of an unattended session is stored unattended", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-unattended-bg-"));
    let adapters = 0;
    const registry = new AgentRegistry({
        createAdapter() {
            adapters += 1;
            const adapter = adapters === 1
                ? new FauxAdapter([
                    toolCall("start-background", "async_subagent", { description: "Run the checks" }),
                    response("started"),
                    response("incorporated"),
                ])
                : new FauxAdapter([response("checks pass")], { delayMs: 100 });
            return { stream: (request) => adapter.stream(request) };
        },
        model: "faux/test",
        approvalMode: "auto",
        sessionPathForId: (id) => join(root, `${id}.jsonl`),
        eventLogPathForId: (id) => join(root, `${id}-events.jsonl`),
    });
    try {
        const parent = await registry.create({
            id: "parent",
            workspace: root,
            sessionPath: join(root, "parent.jsonl"),
            unattended: POLICY,
        });
        const attachment = parent.attach();
        attachment.send({ type: "prompt", content: "start the checks" });
        await waitForTurn(attachment);

        const child = registry.list().find((agent) => agent.id !== "parent");
        expect(child).toBeDefined();
        expect((await readSessionHeader(child!.session_path)).unattended).toEqual(POLICY);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a background subagent's approval is answered by the host with nobody attached", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-unattended-bg-approval-"));
    const outsideRoot = await mkdtemp(join(tmpdir(), "vera-unattended-outside-"));
    const outside = join(outsideRoot, "note.txt");
    let adapters = 0;
    const registry = new AgentRegistry({
        createAdapter() {
            adapters += 1;
            const adapter = adapters === 1
                ? new FauxAdapter([
                    toolCall("start-background", "async_subagent", { description: "Write the note" }),
                    response("started"),
                    response("incorporated"),
                ])
                : new FauxAdapter([
                    toolCall("write-note", "write", { path: outside, content: "hello" }),
                    response("note skipped"),
                ], { delayMs: 100 });
            return { stream: (request) => adapter.stream(request) };
        },
        model: "faux/test",
        approvalMode: "ask",
        sessionPathForId: (id) => join(root, `${id}.jsonl`),
        eventLogPathForId: (id) => join(root, `${id}-events.jsonl`),
    });
    try {
        const parent = await registry.create({
            id: "parent",
            workspace: root,
            sessionPath: join(root, "parent.jsonl"),
            unattended: {},
        });
        const attachment = parent.attach();
        attachment.send({ type: "prompt", content: "write the note" });
        // The parent's second turn runs on the child's completion, so this waits for the child to finish.
        const history = await readThroughTurnFinished(attachment, "incorporated");

        // The child's approval is relayed to the parent's stream, where the host answered it.
        const approvals = history.filter((update) => update.type === "ui_request" && requestType(update) === "tool_approval");
        expect(approvals).toHaveLength(1);
        expect(approvals[0]).toMatchObject({ timeoutMs: 0 });
        expect(history.some((update) => update.type === "ui_request_closed" && update.requestId === approvals[0]!.requestId)).toBe(true);
        expect(history.filter((update) =>
            update.type === "task_notification"
            && typeof update.deliveryId === "string"
            && update.deliveryId.startsWith("attention:approval-timeout:"),
        )).toEqual([]);
        const child = registry.list().find((agent) => agent.id !== "parent");
        expect(child?.status).toBe("completed");
        const childEntries = (await Bun.file(child!.session_path).text()).trim().split("\n").map((line) => JSON.parse(line));
        const denied = childEntries.find((entry) => entry.message?.role === "tool_result" && entry.message.toolCallId === "write-note");
        expect(denied?.message.isError).toBe(true);
        await expect(Bun.file(outside).exists()).resolves.toBe(false);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
        await rm(outsideRoot, { recursive: true, force: true });
    }
}, 20_000);

test("@core a foreground subagent's approval is relayed to the parent and answered by the host", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-unattended-fg-approval-"));
    const outsideRoot = await mkdtemp(join(tmpdir(), "vera-unattended-outside-"));
    const outside = join(outsideRoot, "note.txt");
    // Foreground children are stored in the default session directory, so the home is scratch for this test.
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = join(root, "home");
    const configPath = join(root, "config.json");
    await writeFile(configPath, JSON.stringify({
        schema_version: 1, provider: "openrouter", model: "parent", approval_mode: "ask",
    }));
    // A foreground child streams from the parent's model, so one script holds the parent's and the child's turns in order.
    const adapter = new FauxAdapter([
        toolCall("spawn", "subagent", { description: "write the note" }),
        toolCall("write-note", "write", { path: outside, content: "hello" }),
        response("note skipped"),
        response("parent finished"),
    ]);
    const registry = new AgentRegistry({
        createAdapter() {
            return { stream: (request) => adapter.stream(request) };
        },
        provider: "openrouter",
        model: "parent",
        approvalMode: "ask",
        readPool: () => [],
        readPolicy: () => subagentPoolPolicy({ userPath: join(root, "pool.json"), configPath }),
        sessionPathForId: (id) => join(root, `${id}.jsonl`),
    });
    try {
        const parent = await registry.create({
            id: "parent",
            workspace: root,
            sessionPath: join(root, "parent.jsonl"),
            unattended: {},
        });
        const attachment = parent.attach();
        attachment.send({ type: "prompt", content: "delegate" });
        const history = await readThroughTurnFinished(attachment);

        const approvals = history.filter((update) => update.type === "ui_request" && requestType(update) === "tool_approval");
        expect(approvals).toHaveLength(1);
        expect(approvals[0]).toMatchObject({ timeoutMs: 0 });
        expect(history.some((update) => update.type === "ui_request_closed" && update.requestId === approvals[0]!.requestId)).toBe(true);
        await expect(Bun.file(outside).exists()).resolves.toBe(false);
    } finally {
        await registry.close();
        if (previousHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousHome;
        await rm(root, { recursive: true, force: true });
        await rm(outsideRoot, { recursive: true, force: true });
    }
});

type Update = { type: string; [key: string]: unknown };

function requestType(update: Update): unknown {
    return typeof update.request === "object" && update.request !== null
        ? (update.request as { type?: unknown }).type
        : undefined;
}

// Collects updates until a turn finishes, or until the turn that finishes with `finalText` when one is given.
async function readThroughTurnFinished(
    attachment: { receive(signal?: AbortSignal): Promise<unknown> },
    finalText?: string,
): Promise<Update[]> {
    const updates: Update[] = [];
    const signal = AbortSignal.timeout(10_000);
    for (;;) {
        const update = await attachment.receive(signal) as Update;
        updates.push(update);
        if (update.type === "agent_failed") throw new Error(String(update.detail));
        if (update.type === "turn_finished" && (finalText === undefined || update.finalText === finalText)) return updates;
    }
}

