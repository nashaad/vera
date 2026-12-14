import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentDefinition } from "../../src/agents/definition.ts";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const REVIEWER: AgentDefinition = {
    name: "reviewer",
    description: "Test agent for background subagents.",
    instructions: "",
};

function response(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

type Received = Record<string, unknown> & { type: string };

async function readUntil(
    attachment: { receive(signal?: AbortSignal): Promise<unknown> },
    matches: (update: Received) => boolean,
): Promise<Received> {
    const signal = AbortSignal.timeout(10_000);
    for (;;) {
        const update = await attachment.receive(signal) as Received;
        if (update.type === "agent_failed") throw new Error(String(update.detail));
        if (matches(update)) return update;
    }
}

function notificationFor(deliveryId: string): (update: Received) => boolean {
    return (update) => update.type === "task_notification" && update.deliveryId === deliveryId;
}

function makeRegistry(root: string, responses: AssistantMessage[]): AgentRegistry {
    const adapter = new FauxAdapter(responses);
    return new AgentRegistry({
        createAdapter: () => ({ stream: (request) => adapter.stream(request) }),
        model: "faux/test",
        approvalMode: "auto",
        home: join(root, "home"),
        registeredAgents: [REVIEWER],
        readPool: () => [],
        sessionPathForId: (id) => join(root, `${id}.jsonl`),
        eventLogPathForId: (id) => join(root, `${id}-events.jsonl`),
    });
}

async function startBackgroundChild(
    registry: AgentRegistry,
    root: string,
    id: string,
    agentName: string | undefined,
): Promise<void> {
    await registry.createWithKind({ id, workspace: root }, "background", {
        approvalMode: "auto",
        parentId: "parent",
        modelSettings: { provider: "faux", model: "test" },
    });
    if (agentName !== undefined) {
        expect(await registry.applySelectedAgent(id, agentName)).toMatchObject({ name: agentName });
    }
    registry.agents.get(id)!.agent.sendPrompt("check the change");
    registry.trackAsyncSubagentTurn(id);
}

test("@core a background subagent's completion carries the agent it ran as to an attached parent", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-subagent-name-"));
    await mkdir(join(root, "home"), { recursive: true });
    const registry = makeRegistry(root, [
        response("review found nothing"),
        response("parent noted the review"),
    ]);
    try {
        const parent = await registry.create({ id: "parent", workspace: root, sessionPath: join(root, "parent.jsonl") });
        const attachment = parent.attach();
        await startBackgroundChild(registry, root, "child", REVIEWER.name);
        const notice = await readUntil(attachment, notificationFor("completion:child"));
        expect(notice).toMatchObject({ sourceAgentId: "child", kind: "completion", agentName: "reviewer" });
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}, 20_000);

test("@core a background subagent without a named agent sends no agentName", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-subagent-noname-"));
    await mkdir(join(root, "home"), { recursive: true });
    const registry = makeRegistry(root, [
        response("review found nothing"),
        response("parent noted the review"),
    ]);
    try {
        const parent = await registry.create({ id: "parent", workspace: root, sessionPath: join(root, "parent.jsonl") });
        const attachment = parent.attach();
        await startBackgroundChild(registry, root, "child", undefined);
        const notice = await readUntil(attachment, notificationFor("completion:child"));
        expect(notice).toMatchObject({ sourceAgentId: "child", kind: "completion" });
        expect(notice).not.toHaveProperty("agentName");
        const stored = await SessionStore.open(join(root, "parent.jsonl"));
        expect(stored.pendingDeliveries().find((delivery) => delivery.id === "completion:child")).not.toHaveProperty("agentName");
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}, 20_000);

test("a stored delivery's agent name is replayed when the parent is reopened", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-subagent-replay-"));
    await mkdir(join(root, "home"), { recursive: true });
    const store = await SessionStore.create(join(root, "parent.jsonl"), { sessionId: "parent", cwd: root });
    await store.recordDelivery({
        id: "completion:child",
        sourceAgentId: "child",
        content: "Reviewed.",
        kind: "completion",
        agentName: "reviewer",
    });
    const reopened = makeRegistry(root, [response("parent noted the review")]);
    try {
        const parent = await reopened.resume({ sessionPath: join(root, "parent.jsonl") });
        const attachment = parent.attach();
        const notice = await readUntil(attachment, notificationFor("completion:child"));
        expect(notice).toMatchObject({ sourceAgentId: "child", content: "Reviewed.", agentName: "reviewer" });
    } finally {
        await reopened.close();
        await rm(root, { recursive: true, force: true });
    }
}, 20_000);
