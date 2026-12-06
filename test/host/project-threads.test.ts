import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyProjectThreadEffect } from "../../src/host/agent-registry/project-threads.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import type { ToolOutput } from "../../src/tools/types.ts";
import { emptyUsage, type AssistantMessage, type ModelMessage } from "../../src/model/types.ts";

const roots: string[] = [];

afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface FakeSession {
    id: string;
    role: "coordinator" | "thread";
    values: Record<string, { value: unknown; by: string; at: number }>;
}

interface SentPrompt {
    content: string;
    forwarded?: { content: string; from: "project_chat" };
}

function harness(coordinatorId = "coordinator-1") {
    const root = mkdtempSync(join(tmpdir(), "vera-project-threads-"));
    roots.push(root);
    const sessions: FakeSession[] = [
        { id: coordinatorId, role: "coordinator", values: {} },
    ];
    const agents = new Map<string, {
        store: SessionStore;
        agent: {
            sendPrompt: (content: string, release?: boolean, forwarded?: SentPrompt["forwarded"]) => void;
            failed: boolean;
            status: string;
            closed: boolean;
        };
    }>();
    const sent = new Map<string, SentPrompt[]>();
    const stored = new Map<string, {
        id: string;
        title: string;
        name: string;
        status: string;
        updated_at: string;
        session_path: string;
    }>();
    const order: string[] = [];
    let coordinatorStore: SessionStore;

    const projectRequest = async (name: string, payload: unknown): Promise<unknown> => {
        const input = payload as Record<string, unknown>;
        switch (name) {
            case "for-session": {
                const id = input.session_id as string;
                const session = sessions.find((candidate) => candidate.id === id);
                return {
                    project: session === undefined ? null : {
                        id: coordinatorId,
                        title: "Crow chart",
                        role: session.role,
                        folder: root,
                        plan_path: session.role === "coordinator"
                            ? join(root, "plan.md")
                            : join(root, "threads", id, "plan.md"),
                    },
                };
            }
            case "add-session":
                order.push("add-session");
                sessions.push({
                    id: input.session_id as string,
                    role: input.role as "coordinator" | "thread",
                    values: {},
                });
                return { session: sessions.at(-1) };
            case "remove-session": {
                const index = sessions.findIndex((session) => session.id === input.session_id);
                if (index >= 0) sessions.splice(index, 1);
                return { removed: index >= 0 };
            }
            case "get":
                return { sessions, values: {} };
            case "set-values": {
                const session = sessions.find((candidate) => candidate.id === input.session_id);
                if (session !== undefined) {
                    for (const [key, value] of Object.entries(
                        input.set as Record<string, { value: unknown; by: string }>,
                    )) {
                        if (value.value === null) delete session.values[key];
                        else session.values[key] = { ...value, at: Date.now() };
                    }
                }
                return { values: session?.values ?? {} };
            }
            default:
                throw new Error(`unexpected project request ${name}`);
        }
    };

    const createAgent = async (options: {
        id?: string;
        workspace?: string;
    }): Promise<{ id: string; workspace: string }> => {
        if (options.workspace !== undefined && !existsSync(options.workspace)) {
            throw new Error(`Session workspace is unavailable: ${options.workspace}`);
        }
        const id = options.id!;
        order.push("create");
        const store = await SessionStore.create(join(root, `${id}.jsonl`), {
            sessionId: id,
            cwd: options.workspace ?? root,
        });
        const prompts: SentPrompt[] = [];
        sent.set(id, prompts);
        agents.set(id, {
            store,
            agent: {
                sendPrompt: (content, _release, forwarded) => prompts.push({
                    content,
                    ...(forwarded === undefined ? {} : { forwarded }),
                }),
                failed: false,
                status: "idle",
                closed: false,
            },
        });
        stored.set(id, {
            id,
            title: "Thread",
            name: "Thread",
            status: "completed",
            updated_at: new Date().toISOString(),
            session_path: store.path,
        });
        return { id, workspace: options.workspace ?? root };
    };

    const registry = {
        agents,
        options: { projectRequest },
        create: createAgent,
        closeAgent: async (id: string) => {
            order.push("close");
            agents.delete(id);
        },
        closeAgentTree: async (id: string) => {
            order.push("close-tree");
            const entry = agents.get(id);
            if (entry !== undefined) entry.agent.closed = true;
            agents.delete(id);
            return { status: "closed" };
        },
        list: () => [...agents.entries()].map(([id, entry]) => ({
            id,
            title: stored.get(id)?.title ?? id,
            name: stored.get(id)?.name ?? id,
            status: entry.agent.status,
            updated_at: stored.get(id)?.updated_at,
        })),
        storedPeers: {
            list: async () => [...stored.values()],
            withTarget: async (
                id: string,
                run: (
                    summary: typeof stored extends Map<string, infer T> ? T | undefined : never,
                    resume: () => Promise<void>,
                ) => Promise<unknown>,
            ) => run(stored.get(id), async () => {
                const summary = stored.get(id);
                if (summary === undefined) return;
                const store = await SessionStore.open(summary.session_path);
                const prompts: SentPrompt[] = [];
                sent.set(id, prompts);
                agents.set(id, {
                    store,
                    agent: {
                        sendPrompt: (content, _release, forwarded) => prompts.push({
                            content,
                            ...(forwarded === undefined ? {} : { forwarded }),
                        }),
                        failed: false,
                        status: "idle",
                        closed: false,
                    },
                });
            }),
        },
    };

    return {
        root,
        coordinatorId,
        sessions,
        agents,
        stored,
        sent,
        order,
        registry: registry as unknown as AgentRegistry,
        projectRequest,
        setCoordinatorStore: (store: SessionStore) => { coordinatorStore = store; },
        getCoordinatorStore: () => coordinatorStore,
    };
}

async function addCoordinator(harnessValue: ReturnType<typeof harness>): Promise<SessionStore> {
    const store = await SessionStore.create(join(harnessValue.root, "coordinator.jsonl"), {
        sessionId: harnessValue.coordinatorId,
        cwd: harnessValue.root,
    });
    harnessValue.setCoordinatorStore(store);
    harnessValue.agents.set(harnessValue.coordinatorId, {
        store,
        agent: {
            sendPrompt: () => {},
            failed: false,
            status: "idle",
            closed: false,
        },
    });
    return store;
}

function output(result: ToolOutput): { output: string; isError: boolean } {
    if (result.kind !== "output") throw new Error("Expected output");
    return { output: result.output, isError: result.isError === true };
}

function user(text: string): ModelMessage {
    return { role: "user", content: [{ type: "text", text }] };
}

function assistant(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

test("@core start_thread refuses forwarded words that are not in the coordinator's prompts", async () => {
    const h = harness();
    const store = await addCoordinator(h);
    await store.appendMessage(user("Please fix the crow."));
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
        forwarded: "Words nobody said.",
    }, new AbortController().signal));
    expect(result.isError).toBe(true);
    expect(result.output).toBe("forwarded must be the person's exact words from this conversation.");
    expect(h.order).toEqual([]);
});

test("@core start_thread keeps the workspace error when the folder is unavailable", async () => {
    const h = harness();
    await addCoordinator(h);
    const missing = join(h.root, "missing");
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
        folder: missing,
    }, new AbortController().signal));
    expect(result.isError).toBe(true);
    expect(result.output).toBe(`Session workspace is unavailable: ${missing}`);
    expect(h.sessions).toHaveLength(1);
});

test("@core start_thread adds the thread, grants its plan, and sends forwarded words before the brief", async () => {
    const h = harness();
    const store = await addCoordinator(h);
    await store.appendMessage(user("Please fix the crow."));
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
        forwarded: "Please fix the crow.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const payload = JSON.parse(result.output) as { thread_id: string; plan_path: string };
    expect(payload.plan_path).toBe(join(h.root, "threads", payload.thread_id, "plan.md"));
    expect(h.order).toEqual(["add-session", "create"]);
    expect(h.sent.get(payload.thread_id)).toEqual([{
        content: "Do the work.",
        forwarded: { content: "Please fix the crow.", from: "project_chat" },
    }]);
    const thread = h.agents.get(payload.thread_id)!;
    const grants = thread.store.permissionGrants();
    expect(grants.map((grant) => grant.when)).toEqual([
        { tool: "edit", verb: "write", path: payload.plan_path },
        { tool: "write", verb: "write", path: payload.plan_path },
    ]);
});

test("@core message_thread resumes a stored thread and clears its closed value", async () => {
    const h = harness();
    const coordinator = await addCoordinator(h);
    await coordinator.appendMessage(user("Please fix the crow."));
    const threadId = "thread-1";
    const threadStore = await SessionStore.create(join(h.root, "thread-1.jsonl"), {
        sessionId: threadId,
        cwd: h.root,
    });
    h.sessions.push({ id: threadId, role: "thread", values: { closed: { value: true, by: "coordinator", at: 1 } } });
    h.stored.set(threadId, {
        id: threadId,
        title: "Crow fix",
        name: "Crow fix",
        status: "completed",
        updated_at: new Date().toISOString(),
        session_path: threadStore.path,
    });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "message_thread",
        threadId,
        message: "Carry on.",
        forwarded: "Please fix the crow.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    expect(h.sent.get(threadId)).toEqual([{
        content: "Carry on.",
        forwarded: { content: "Please fix the crow.", from: "project_chat" },
    }]);
    expect(h.sessions.find((session) => session.id === threadId)?.values.closed).toBeUndefined();
});

test("@core read_thread returns recent user and assistant text and one message page", async () => {
    const h = harness();
    await addCoordinator(h);
    const threadId = "thread-1";
    const threadStore = await SessionStore.create(join(h.root, "thread-1.jsonl"), {
        sessionId: threadId,
        cwd: h.root,
    });
    await threadStore.appendMessage(user("first question"));
    await threadStore.appendMessage(assistant("first answer"));
    await threadStore.appendMessage({
        role: "tool_result",
        toolCallId: "call-1",
        toolName: "read",
        content: [{ type: "text", text: "tool output" }],
        isError: false,
    });
    await threadStore.appendMessage(user("second question"));
    h.sessions.push({ id: threadId, role: "thread", values: {} });
    h.stored.set(threadId, {
        id: threadId,
        title: "Crow fix",
        name: "Crow fix",
        status: "completed",
        updated_at: new Date().toISOString(),
        session_path: threadStore.path,
    });
    const recent = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "read_thread",
        threadId,
        limit: 20,
    }, new AbortController().signal));
    const payload = JSON.parse(recent.output) as {
        messages: { id: string; role: string; text: string }[];
    };
    expect(payload.messages.map((message) => [message.role, message.text])).toEqual([
        ["user", "first question"],
        ["assistant", "first answer"],
        ["user", "second question"],
    ]);
    const full = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "read_thread",
        threadId,
        messageId: payload.messages[0]!.id,
        offset: 6,
    }, new AbortController().signal));
    expect(JSON.parse(full.output)).toMatchObject({
        message_id: payload.messages[0]!.id,
        offset: 6,
        next_offset: 14,
        text: "question",
    });
});

test("@core thread_status reads 250 threads within the host budget", async () => {
    const h = harness();
    await addCoordinator(h);
    for (let index = 0; index < 250; index += 1) {
        const id = `thread-${index}`;
        h.sessions.push({ id, role: "thread", values: {} });
        h.stored.set(id, {
            id,
            title: `Thread ${index}`,
            name: `Thread ${index}`,
            status: "completed",
            updated_at: new Date(1_765_000_000_000).toISOString(),
            session_path: join(h.root, `${id}.jsonl`),
        });
    }
    const start = performance.now();
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "thread_status",
    }, new AbortController().signal));
    const elapsed = performance.now() - start;
    const payload = JSON.parse(result.output) as {
        threads: { id: string; status: string; live: boolean }[];
    };
    expect(payload.threads).toHaveLength(250);
    expect(payload.threads[0]).toMatchObject({ id: "thread-0", status: "completed", live: false });
    expect(elapsed).toBeLessThan(50);
});

test("@core read_thread reads a 1,000-message thread and a 5 MiB message within the worker budget", async () => {
    const h = harness();
    await addCoordinator(h);
    const threadId = "long-thread";
    const threadStore = await SessionStore.create(join(h.root, "long-thread.jsonl"), {
        sessionId: threadId,
        cwd: h.root,
    });
    for (let index = 0; index < 500; index += 1) {
        await threadStore.appendMessage(user(`question ${index}`));
        await threadStore.appendMessage(assistant(`answer ${index}`));
    }
    const big = "x".repeat(5 * 1024 * 1024);
    await threadStore.appendMessage(user(big));
    h.sessions.push({ id: threadId, role: "thread", values: {} });
    h.stored.set(threadId, {
        id: threadId,
        title: "Long thread",
        name: "Long thread",
        status: "completed",
        updated_at: new Date().toISOString(),
        session_path: threadStore.path,
    });
    const started = performance.now();
    const recent = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "read_thread",
        threadId,
        limit: 50,
    }, new AbortController().signal));
    const recentElapsed = performance.now() - started;
    const rows = JSON.parse(recent.output) as {
        messages: { id: string; text: string; truncated: boolean }[];
        truncated: boolean;
    };
    expect(rows.messages).toHaveLength(50);
    expect(rows.messages.at(-1)?.truncated).toBe(true);
    expect(rows.truncated).toBe(true);
    const bigId = rows.messages.at(-1)?.id;
    expect(bigId).toBeDefined();
    const pageStarted = performance.now();
    const page = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "read_thread",
        threadId,
        messageId: bigId,
        offset: 0,
    }, new AbortController().signal));
    const pageElapsed = performance.now() - pageStarted;
    const pagePayload = JSON.parse(page.output) as { text: string; next_offset: number };
    expect(Buffer.byteLength(pagePayload.text, "utf8")).toBeGreaterThan(0);
    expect(Buffer.byteLength(pagePayload.text, "utf8")).toBeLessThanOrEqual(32 * 1024);
    expect(pagePayload.next_offset).toBe(Buffer.byteLength(pagePayload.text, "utf8"));
    console.log(`read_thread scale: recent ${recentElapsed.toFixed(1)}ms, page ${pageElapsed.toFixed(1)}ms`);
    expect(recentElapsed).toBeLessThan(200);
    expect(pageElapsed).toBeLessThan(200);
});

test("@core close_thread closes a live tree and records the closed value", async () => {
    const h = harness();
    await addCoordinator(h);
    const threadId = "thread-1";
    await h.registry.create({ id: threadId, workspace: h.root });
    h.sessions.push({ id: threadId, role: "thread", values: {} });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "close_thread",
        threadId,
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    expect(h.order).toContain("close-tree");
    expect(h.sessions.find((session) => session.id === threadId)?.values.closed).toMatchObject({
        value: true,
        by: "coordinator",
    });
});
