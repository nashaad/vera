import { randomUUID } from "node:crypto";
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decideToolPermission } from "../../src/engine/permissions.ts";
import { canonicalPermissionPath } from "../../src/engine/workspace-scope.ts";
import { applyProjectThreadEffect } from "../../src/host/agent-registry/project-threads.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import type { ToolOutput } from "../../src/tools/types.ts";
import { emptyUsage, type AssistantMessage, type ModelMessage } from "../../src/model/types.ts";
import { ImageAttachmentService, readSessionImageContent } from "../../src/attachments/service.ts";
import { IMAGE_ATTACHMENT_LIMITS } from "../../src/attachments/image.ts";
import type { ForwardedPrompt } from "../../src/model/forwarded-source.ts";
import { SessionStoppedError } from "../../src/host/resident-agent.ts";

const PNG_BYTES = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
);

const roots: string[] = [];

afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface FakeSession {
    id: string;
    role: "coordinator" | "thread";
    projectId?: string;
    added_at?: number;
    status?: string;
    summary?: string;
    reported_at?: number;
    read_at?: number;
    resolved?: boolean;
    values: Record<string, { value: unknown; by: string; at: number }>;
}

interface SentPrompt {
    content: string;
    forwarded?: ForwardedPrompt;
    sourceAgentId?: string;
    brief?: { descriptionPath: string };
}

function harness(coordinatorId = "coordinator-1", rootOverride?: string) {
    const root = rootOverride ?? mkdtempSync(join(tmpdir(), "vera-project-threads-"));
    if (rootOverride === undefined) roots.push(root);
    const sessions: FakeSession[] = [
        { id: coordinatorId, role: "coordinator", values: {} },
    ];
    let projectFolders: string[] = [root];
    const filesFolder = join(root, "files");
    const attachCalls: string[] = [];
    const agents = new Map<string, {
        store: SessionStore;
        peerHop: number;
        agent: {
            sendPrompt: (content: string, release?: boolean, forwarded?: SentPrompt["forwarded"], sourceAgentId?: string, brief?: SentPrompt["brief"]) => void;
            attach: () => { receive: () => Promise<never>; detach: () => void };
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
    const requestSignals: { name: string; aborted: boolean }[] = [];
    let beforeSend: (() => void) | undefined;
    let failAddSession = false;
    let failSetValues = false;
    const hostLogs: { type: string; level: string; session_id?: string; message?: string }[] = [];
    const projectSessionEvents: { projectId: string; sessionId: string; title: string }[] = [];
    let coordinatorStore: SessionStore;

    const projectRequest = async (
        name: string,
        payload: unknown,
        signal?: AbortSignal,
    ): Promise<unknown> => {
        requestSignals.push({ name, aborted: signal?.aborted === true });
        if (signal?.aborted === true) throw new Error("aborted");
        const input = payload as Record<string, unknown>;
        switch (name) {
            case "for-session": {
                const id = input.session_id as string;
                const session = sessions.find((candidate) => candidate.id === id);
                return {
                    project: session === undefined ? null : {
                        id: session.projectId ?? coordinatorId,
                        title: "Crow chart",
                        role: session.role,
                        folder: root,
                        files: filesFolder,
                        folders: projectFolders,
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
                    added_at: Date.now(),
                    values: {},
                });
                if (failAddSession) throw new Error("add-session response lost");
                return { session: sessions.at(-1) };
            case "remove-session": {
                const index = sessions.findIndex((session) => session.id === input.session_id);
                if (index >= 0) sessions.splice(index, 1);
                return { removed: index >= 0 };
            }
            case "get":
                return { sessions, values: {} };
            case "set-values": {
                if (failSetValues) throw new Error("set-values unavailable");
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
            case "report-thread": {
                const session = sessions.find((candidate) => candidate.id === input.session_id);
                if (session === undefined) throw new Error("unknown thread");
                if (session.role !== "thread") throw new Error("session is not a thread");
                session.status = input.status as string;
                session.summary = input.summary as string;
                session.reported_at = Date.now();
                return {
                    report: {
                        status: session.status,
                        summary: session.summary,
                        reported_at: session.reported_at,
                    },
                    updated_at: session.reported_at,
                };
            }
            case "mark-thread-read": {
                const session = sessions.find((candidate) => candidate.id === input.session_id);
                if (session === undefined) throw new Error("unknown thread");
                if (session.role !== "thread") throw new Error("session is not a thread");
                session.read_at = Date.now();
                return { read_at: session.read_at, updated_at: Date.now() };
            }
            case "set-thread-resolved": {
                const session = sessions.find((candidate) => candidate.id === input.session_id);
                if (session === undefined) throw new Error("unknown thread");
                if (session.role !== "thread") throw new Error("session is not a thread");
                session.resolved = input.resolved as boolean;
                return { resolved: session.resolved, updated_at: Date.now() };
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
            peerHop: 0,
            agent: {
                sendPrompt: (content, _release, forwarded, sourceAgentId, brief) => {
                    beforeSend?.();
                    prompts.push({
                        content,
                        ...(forwarded === undefined ? {} : { forwarded }),
                        ...(sourceAgentId === undefined ? {} : { sourceAgentId }),
                        ...(brief === undefined ? {} : { brief }),
                    });
                },
                attach: () => {
                    attachCalls.push(id);
                    return { receive: () => new Promise<never>(() => {}), detach: () => {} };
                },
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
        mintSessionId: () => randomUUID(),
        options: {
            projectRequest,
            onProjectSessionAdded: (projectId: string, sessionId: string, title: string) => {
                projectSessionEvents.push({ projectId, sessionId, title });
            },
            hostLog: (entry: { type: string; level: string; session_id?: string; message?: string }) => {
                hostLogs.push(entry);
            },
        },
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
                    peerHop: 0,
                    agent: {
                        sendPrompt: (content, _release, forwarded, sourceAgentId, brief) => {
                            beforeSend?.();
                            prompts.push({
                                content,
                                ...(forwarded === undefined ? {} : { forwarded }),
                                ...(sourceAgentId === undefined ? {} : { sourceAgentId }),
                                ...(brief === undefined ? {} : { brief }),
                            });
                        },
                        attach: () => {
                            attachCalls.push(id);
                            return { receive: () => new Promise<never>(() => {}), detach: () => {} };
                        },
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
        requestSignals,
        hostLogs,
        projectSessionEvents,
        attachCalls,
        registry: registry as unknown as AgentRegistry,
        projectRequest,
        setBeforeSend: (hook: (() => void) | undefined) => { beforeSend = hook; },
        setFailAddSession: (value: boolean) => { failAddSession = value; },
        setFailSetValues: (value: boolean) => { failSetValues = value; },
        setCoordinatorStore: (store: SessionStore) => { coordinatorStore = store; },
        getCoordinatorStore: () => coordinatorStore,
        setProjectFolders: (folders: string[], files: string) => {
            projectFolders = folders;
            mkdirSync(files, { recursive: true });
        },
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
        peerHop: 0,
        agent: {
            sendPrompt: () => {},
            attach: () => {
                harnessValue.attachCalls.push(harnessValue.coordinatorId);
                return { receive: () => new Promise<never>(() => {}), detach: () => {} };
            },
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

test("@core start_thread forwards the person's message from this turn byte for byte", async () => {
    const h = harness();
    const store = await addCoordinator(h);
    const person = `  crow at dawn\n\ttabs and spaces  \n🦜 42 “quoted”\n${"x".repeat(32_000)}`;
    await store.appendMessage(user(person), { turnStart: true });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const threadId = (JSON.parse(result.output) as { thread_id: string }).thread_id;
    expect(h.sent.get(threadId)?.[0]?.forwarded).toEqual({
        content: person,
        from: "project_chat",
    });
    expect(h.sent.get(threadId)?.[0]?.content).toBe(
        `Do the work.\nProject description: ${join(h.root, "description.md")}`,
    );
});

test("@core start_thread forwards a mid-turn person message only as the turn's first message", async () => {
    const h = harness();
    const store = await addCoordinator(h);
    await store.appendMessage(user("the first words"), { turnStart: true });
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "a later mid-turn message" }],
        arrivedDuringTurn: true,
    });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const threadId = (JSON.parse(result.output) as { thread_id: string }).thread_id;
    expect(h.sent.get(threadId)?.[0]?.forwarded?.content).toBe("the first words");
});

test("@core start_thread forwards nothing when the turn has no person message", async () => {
    const h = harness();
    await addCoordinator(h);
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const threadId = (JSON.parse(result.output) as { thread_id: string }).thread_id;
    expect(h.sent.get(threadId)?.[0]?.forwarded).toBeUndefined();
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

test("@core start_thread defaults to the first project folder", async () => {
    const h = harness();
    await addCoordinator(h);
    const first = join(h.root, "first");
    const second = join(h.root, "second");
    mkdirSync(first);
    mkdirSync(second);
    h.setProjectFolders([first, second], join(h.root, "files"));
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const threadId = (JSON.parse(result.output) as { thread_id: string }).thread_id;
    expect(h.agents.get(threadId)!.store.header.cwd).toBe(first);
});

test("@core start_thread runs in another listed project folder", async () => {
    const h = harness();
    await addCoordinator(h);
    const first = join(h.root, "first");
    const second = join(h.root, "second");
    mkdirSync(first);
    mkdirSync(second);
    h.setProjectFolders([first, second], join(h.root, "files"));
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Heron fix",
        brief: "Do the work.",
        folder: second,
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const threadId = (JSON.parse(result.output) as { thread_id: string }).thread_id;
    expect(h.agents.get(threadId)!.store.header.cwd).toBe(second);
});

test("@core start_thread uses the project files folder when no folder is listed", async () => {
    const h = harness();
    await addCoordinator(h);
    const files = join(h.root, "files");
    h.setProjectFolders([], files);
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const threadId = (JSON.parse(result.output) as { thread_id: string }).thread_id;
    expect(existsSync(files)).toBe(true);
    expect(h.agents.get(threadId)!.store.header.cwd).toBe(files);
});

test("@core a start_thread folder outside the project asks until a session grant allows it", async () => {
    const h = harness();
    const listed = join(h.root, "listed");
    const outside = join(h.root, "outside");
    mkdirSync(listed);
    mkdirSync(outside);
    h.setProjectFolders([listed], join(h.root, "files"));
    const call = {
        id: "call-start",
        name: "start_thread",
        input: { title: "Crow fix", brief: "Do the work.", folder: outside },
    };
    expect(decideToolPermission("ask", call, listed, [], { homeDirectory: h.root }).behavior).toBe("ask");
    const grants = [{
        id: "grant-1",
        kind: "action" as const,
        when: { tool: "start_thread", verb: "write" as const, path: canonicalPermissionPath(outside) },
        scope: "session" as const,
        lifetime: "session" as const,
    }];
    expect(decideToolPermission("ask", call, listed, grants, { homeDirectory: h.root }).behavior).toBe("allow");
});

test("@core start_thread adds the thread, grants its plan, and sends forwarded words before the brief", async () => {
    const h = harness();
    const store = await addCoordinator(h);
    await store.appendMessage(user("Please fix the crow."), { turnStart: true });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const payload = JSON.parse(result.output) as { thread_id: string; plan_path: string };
    expect(payload.plan_path).toBe(join(h.root, "threads", payload.thread_id, "plan.md"));
    expect(h.order).toEqual(["add-session", "create"]);
    expect(typeof h.sessions.find((session) => session.id === payload.thread_id)?.added_at).toBe("number");
    expect(h.sent.get(payload.thread_id)).toEqual([{
        content: `Do the work.\nProject description: ${join(h.root, "description.md")}`,
        forwarded: { content: "Please fix the crow.", from: "project_chat" },
        sourceAgentId: h.coordinatorId,
        brief: { descriptionPath: join(h.root, "description.md") },
    }]);
    const thread = h.agents.get(payload.thread_id)!;
    const grants = thread.store.permissionGrants();
    expect(grants.map((grant) => grant.when)).toEqual([
        { tool: "edit", verb: "write", path: payload.plan_path },
        { tool: "write", verb: "write", path: payload.plan_path },
    ]);
});

test("@core start_thread announces the new thread to its project", async () => {
    const h = harness();
    await addCoordinator(h);
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const threadId = (JSON.parse(result.output) as { thread_id: string }).thread_id;
    expect(h.projectSessionEvents).toEqual([{ projectId: h.coordinatorId, sessionId: threadId, title: "Crow fix" }]);
});

test("@core a start_thread that fails announces no thread", async () => {
    const h = harness();
    await addCoordinator(h);
    h.setBeforeSend(() => { throw new Error("send failed"); });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(true);
    expect(h.projectSessionEvents).toEqual([]);
});

test("@core start_thread keeps the description path directly below the brief", async () => {
    const h = harness();
    await addCoordinator(h);
    const start = async (title: string, brief: string) => {
        const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
            type: "start_thread",
            title,
            brief,
        }, new AbortController().signal));
        expect(result.isError).toBe(false);
        return (JSON.parse(result.output) as { thread_id: string }).thread_id;
    };
    const endingWithNewline = await start("Crow fix", "Do the work.\n");
    const endingWithout = await start("Heron fix", "Do the work.");
    const expected = `Do the work.\nProject description: ${join(h.root, "description.md")}`;
    expect(h.sent.get(endingWithNewline)).toEqual([{
        content: expected,
        sourceAgentId: h.coordinatorId,
        brief: { descriptionPath: join(h.root, "description.md") },
    }]);
    expect(h.sent.get(endingWithout)).toEqual([{
        content: expected,
        sourceAgentId: h.coordinatorId,
        brief: { descriptionPath: join(h.root, "description.md") },
    }]);
});

test("@core message_thread resumes a stored thread and clears its closed value", async () => {
    const h = harness();
    const coordinator = await addCoordinator(h);
    await coordinator.appendMessage(user("Please fix the crow."), { turnStart: true });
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
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    expect(h.sent.get(threadId)).toEqual([{
        content: "Carry on.",
        forwarded: { content: "Please fix the crow.", from: "project_chat" },
        sourceAgentId: h.coordinatorId,
    }]);
    expect(h.sessions.find((session) => session.id === threadId)?.values.closed).toBeUndefined();
});

test("@core a thread receives the person's message once per turn including the one that started it", async () => {
    const h = harness();
    const store = await addCoordinator(h);
    await store.appendMessage(user("Please fix the crow."), { turnStart: true });
    const started = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    const threadId = (JSON.parse(started.output) as { thread_id: string }).thread_id;
    for (const message of ["First note.", "Second note."]) {
        const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
            type: "message_thread",
            threadId,
            message,
        }, new AbortController().signal));
        expect(result.isError).toBe(false);
    }
    expect(h.sent.get(threadId)?.map((prompt) => prompt.forwarded?.content)).toEqual([
        "Please fix the crow.",
        undefined,
        undefined,
    ]);
});

test("@core start_thread records the wake hop on the new thread", async () => {
    const h = harness();
    await addCoordinator(h);
    const started = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    const threadId = (JSON.parse(started.output) as { thread_id: string }).thread_id;
    expect(h.sessions.find((session) => session.id === threadId)?.values.wake_hop?.value).toEqual({
        coordinator: h.coordinatorId,
        hop: 1,
    });
    expect(h.attachCalls).toEqual([]);
});

test("@core message_thread records the hop the next prompt carries", async () => {
    const h = harness();
    await addCoordinator(h);
    const started = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    const threadId = (JSON.parse(started.output) as { thread_id: string }).thread_id;
    h.agents.get(h.coordinatorId)!.peerHop = 2;
    for (const message of ["First note.", "Second note."]) {
        const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
            type: "message_thread",
            threadId,
            message,
        }, new AbortController().signal));
        expect(result.isError).toBe(false);
    }
    expect(h.sessions.find((session) => session.id === threadId)?.values.wake_hop?.value).toEqual({
        coordinator: h.coordinatorId,
        hop: 3,
    });
    expect(h.attachCalls).toEqual([]);
});

test("@core message_thread forwards the person's message again when the first send fails", async () => {
    const h = harness();
    const coordinator = await addCoordinator(h);
    await coordinator.appendMessage(user("Please fix the crow."), { turnStart: true });
    const threadId = "thread-1";
    const threadStore = await SessionStore.create(join(h.root, "thread-1.jsonl"), {
        sessionId: threadId,
        cwd: h.root,
    });
    h.sessions.push({ id: threadId, role: "thread", values: {} });
    h.stored.set(threadId, {
        id: threadId,
        title: "Crow fix",
        name: "Crow fix",
        status: "completed",
        updated_at: new Date().toISOString(),
        session_path: threadStore.path,
    });
    let failures = 1;
    h.setBeforeSend(() => {
        if (failures === 0) return;
        failures -= 1;
        throw new Error("send failed");
    });
    const first = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "message_thread",
        threadId,
        message: "Carry on.",
    }, new AbortController().signal));
    expect(first.isError).toBe(true);
    h.setBeforeSend(undefined);
    const second = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "message_thread",
        threadId,
        message: "Carry on.",
    }, new AbortController().signal));
    expect(second.isError).toBe(false);
    expect(h.sent.get(threadId)).toEqual([{
        content: "Carry on.",
        forwarded: { content: "Please fix the crow.", from: "project_chat" },
        sourceAgentId: h.coordinatorId,
    }]);
});

test("@core message_thread forwards nothing when the turn has no person message", async () => {
    const h = harness();
    await addCoordinator(h);
    const threadId = "thread-1";
    const threadStore = await SessionStore.create(join(h.root, "thread-1.jsonl"), {
        sessionId: threadId,
        cwd: h.root,
    });
    h.sessions.push({ id: threadId, role: "thread", values: {} });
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
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    expect(h.sent.get(threadId)).toEqual([{
        content: "Carry on.",
        sourceAgentId: h.coordinatorId,
    }]);
});

test("@core two threads started in one turn both receive the person's message", async () => {
    const h = harness();
    const store = await addCoordinator(h);
    await store.appendMessage(user("Please fix the crow and the gate."), { turnStart: true });
    const ids: string[] = [];
    for (const title of ["Crow fix", "Gate fix"]) {
        const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
            type: "start_thread",
            title,
            brief: `Do ${title}.`,
        }, new AbortController().signal));
        expect(result.isError).toBe(false);
        ids.push((JSON.parse(result.output) as { thread_id: string }).thread_id);
    }
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(h.sent.get(ids[0]!)?.[0]?.forwarded?.content).toBe("Please fix the crow and the gate.");
    expect(h.sent.get(ids[1]!)?.[0]?.forwarded?.content).toBe("Please fix the crow and the gate.");
});

test("@core start_thread clears a thread row when the add-session response is lost", async () => {
    const h = harness();
    await addCoordinator(h);
    h.setFailAddSession(true);
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(true);
    expect(h.sessions).toHaveLength(1);
    expect(h.requestSignals).toContainEqual({ name: "remove-session", aborted: false });
});

test("@core message_thread clears closed with its own signal and logs a failed clear", async () => {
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
    h.setFailSetValues(true);
    const controller = new AbortController();
    h.setBeforeSend(() => controller.abort());
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "message_thread",
        threadId,
        message: "Carry on.",
    }, controller.signal));
    expect(result.isError).toBe(false);
    expect(h.sent.get(threadId)?.[0]?.content).toBe("Carry on.");
    expect(h.requestSignals.filter((request) => request.name === "set-values"))
        .toEqual([
            { name: "set-values", aborted: false },
            { name: "set-values", aborted: false },
        ]);
    expect(h.hostLogs).toContainEqual(expect.objectContaining({
        type: "project_thread_closed_clear_failed",
        level: "warn",
        session_id: threadId,
    }));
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

test("@core read_thread keeps the newest messages when recent text exceeds the cap", async () => {
    const h = harness();
    await addCoordinator(h);
    const threadId = "over-cap-thread";
    const threadStore = await SessionStore.create(join(h.root, "over-cap-thread.jsonl"), {
        sessionId: threadId,
        cwd: h.root,
    });
    for (let index = 0; index < 40; index += 1) {
        await threadStore.appendMessage(user(`padded ${index} ${"x".repeat(2_000)}`));
    }
    h.sessions.push({ id: threadId, role: "thread", values: {} });
    h.stored.set(threadId, {
        id: threadId,
        title: "Over cap",
        name: "Over cap",
        status: "completed",
        updated_at: new Date().toISOString(),
        session_path: threadStore.path,
    });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "read_thread",
        threadId,
        limit: 50,
    }, new AbortController().signal));
    const rows = JSON.parse(result.output) as {
        messages: { text: string }[];
        truncated: boolean;
    };
    expect(rows.messages.length).toBeLessThan(50);
    expect(rows.messages.at(-1)?.text).toContain("padded 39 ");
    expect(rows.messages.some((message) => message.text.includes("padded 0 "))).toBe(false);
    expect(rows.truncated).toBe(true);
    const order = rows.messages.map((message) =>
        Number(/padded (\d+) /.exec(message.text)?.[1])
    );
    expect(order).toEqual([...order].sort((left, right) => left - right));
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


test("@core start_thread rolls back its record when the brief cannot be sent", async () => {
    const h = harness();
    await addCoordinator(h);
    h.setBeforeSend(() => { throw new Error("send failed"); });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(true);
    expect(result.output).toBe("The thread could not be started.");
    expect(h.order).toEqual(["add-session", "create", "close"]);
    expect(h.sessions.map((session) => session.id)).toEqual([h.coordinatorId]);
    expect(h.requestSignals.filter((signal) => signal.name === "remove-session"))
        .toEqual([{ name: "remove-session", aborted: false }]);
});

test("@core start_thread cleanup runs after the caller is cancelled", async () => {
    const h = harness();
    await addCoordinator(h);
    const controller = new AbortController();
    h.setBeforeSend(() => {
        controller.abort();
        throw new Error("cancelled");
    });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, controller.signal));
    expect(result.isError).toBe(true);
    expect(result.output).toBe("The thread could not be started.");
    expect(h.sessions.map((session) => session.id)).toEqual([h.coordinatorId]);
    expect(h.requestSignals.filter((signal) => signal.name === "remove-session"))
        .toEqual([{ name: "remove-session", aborted: false }]);
});

test("@core message_thread keeps a closed thread closed when the send fails", async () => {
    const h = harness();
    await addCoordinator(h);
    const threadId = "thread-closed-send";
    const threadStore = await SessionStore.create(join(h.root, "thread-closed-send.jsonl"), {
        sessionId: threadId,
        cwd: h.root,
    });
    h.sessions.push({
        id: threadId,
        role: "thread",
        values: { closed: { value: true, by: "coordinator", at: 1 } },
    });
    h.stored.set(threadId, {
        id: threadId,
        title: "Crow fix",
        name: "Crow fix",
        status: "completed",
        updated_at: new Date().toISOString(),
        session_path: threadStore.path,
    });
    h.setBeforeSend(() => { throw new Error("send failed"); });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "message_thread",
        threadId,
        message: "Carry on.",
    }, new AbortController().signal));
    expect(result.isError).toBe(true);
    expect(result.output).toBe("The message could not be sent.");
    expect(h.sessions.find((session) => session.id === threadId)?.values.closed)
        .toMatchObject({ value: true });
});

test("@core message_thread says so when the thread was stopped and waits for the user", async () => {
    const h = harness();
    await addCoordinator(h);
    const threadId = "thread-stopped";
    const threadStore = await SessionStore.create(join(h.root, "thread-stopped.jsonl"), {
        sessionId: threadId,
        cwd: h.root,
    });
    h.sessions.push({ id: threadId, role: "thread", values: {} });
    h.stored.set(threadId, {
        id: threadId,
        title: "Crow fix",
        name: "Crow fix",
        status: "completed",
        updated_at: new Date().toISOString(),
        session_path: threadStore.path,
    });
    h.setBeforeSend(() => { throw new SessionStoppedError(); });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "message_thread",
        threadId,
        message: "Carry on.",
    }, new AbortController().signal));
    expect(result.isError).toBe(true);
    expect(result.output).toContain("waits for the user");
});

test("@core message_thread refuses a thread in another project", async () => {
    const h = harness();
    await addCoordinator(h);
    const threadId = "other-project-thread";
    const threadStore = await SessionStore.create(join(h.root, "other-project-thread.jsonl"), {
        sessionId: threadId,
        cwd: h.root,
    });
    h.sessions.push({ id: threadId, role: "thread", projectId: "other-project", values: {} });
    h.stored.set(threadId, {
        id: threadId,
        title: "Other work",
        name: "Other work",
        status: "completed",
        updated_at: new Date().toISOString(),
        session_path: threadStore.path,
    });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "message_thread",
        threadId,
        message: "Carry on.",
    }, new AbortController().signal));
    expect(result.isError).toBe(true);
    expect(result.output).toBe(`No thread ${threadId} in this project.`);
    expect(h.sent.get(threadId)).toBeUndefined();
});

test("@core report_thread saves a thread report and thread_status returns it", async () => {
    const h = harness();
    await addCoordinator(h);
    h.sessions.push({ id: "thread-1", role: "thread", values: {} });
    const result = output(await applyProjectThreadEffect(h.registry, "thread-1", {
        type: "report_thread",
        status: "needs_you",
        summary: "Which token should the client use?",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.output)).toMatchObject({
        report: {
            status: "needs_you",
            summary: "Which token should the client use?",
            reported_at: expect.any(Number),
        },
    });
    expect(h.sessions.find((session) => session.id === "thread-1")).toMatchObject({
        status: "needs_you",
        summary: "Which token should the client use?",
    });

    const status = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "thread_status",
    }, new AbortController().signal));
    const threads = (JSON.parse(status.output) as {
        threads: { id: string; report?: { status: string; summary: string; reported_at: number } }[];
    }).threads;
    expect(threads.find((thread) => thread.id === "thread-1")?.report).toMatchObject({
        status: "needs_you",
        summary: "Which token should the client use?",
        reported_at: expect.any(Number),
    });

    const coordinator = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "report_thread",
        status: "done",
        summary: "Finished.",
    }, new AbortController().signal));
    expect(coordinator.isError).toBe(true);
    expect(coordinator.output).toBe("This session is not a project thread.");
    const unknown = output(await applyProjectThreadEffect(h.registry, "ghost-thread", {
        type: "report_thread",
        status: "done",
        summary: "Finished.",
    }, new AbortController().signal));
    expect(unknown.isError).toBe(true);
    expect(unknown.output).toBe("This session is not a project thread.");
});

test("@core thread effects refuse a non-coordinator caller", async () => {
    const h = harness();
    const threadId = "caller-thread";
    h.sessions.push({ id: threadId, role: "thread", values: {} });
    const result = output(await applyProjectThreadEffect(h.registry, threadId, {
        type: "thread_status",
    }, new AbortController().signal));
    expect(result.isError).toBe(true);
    expect(result.output).toBe("This session is not a project coordinator.");
});

test("@core start_thread forwards nothing when the open turn started with another session's message", async () => {
    const h = harness();
    const store = await addCoordinator(h);
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "Coordinator brief." }],
        sourceAgentId: "thread-2",
    }, { turnStart: true });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const threadId = (JSON.parse(result.output) as { thread_id: string }).thread_id;
    expect(h.sent.get(threadId)?.[0]?.forwarded).toBeUndefined();
});

test("@core start_thread copies the person's image attachments into the thread", async () => {
    const h = harness();
    const store = await addCoordinator(h);
    const attached = await new ImageAttachmentService(store, IMAGE_ATTACHMENT_LIMITS)
        .attach(PNG_BYTES, "crow.png");
    await store.appendMessage({
        role: "user",
        content: [
            { type: "text", text: "Here is the crow." },
            { type: "image_attachment", attachmentId: attached.id },
        ],
    }, { turnStart: true });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
    }, new AbortController().signal));
    expect(result.isError).toBe(false);
    const threadId = (JSON.parse(result.output) as { thread_id: string }).thread_id;
    expect(h.sent.get(threadId)?.[0]?.forwarded).toEqual({
        content: "Here is the crow.",
        from: "project_chat",
        attachmentIds: [attached.id],
    });
    const thread = h.agents.get(threadId);
    expect(thread?.store.attachmentRecords().map((record) => record.id)).toContain(attached.id);
    const copied = await readSessionImageContent(thread!.store, attached.id);
    expect(Buffer.from(copied.data).equals(PNG_BYTES)).toBe(true);
});

test("@core thread_status reports closed, failed, working, missing and stored states", async () => {
    const h = harness();
    await addCoordinator(h);
    h.sessions.push({
        id: "closed-row",
        role: "thread",
        values: { closed: { value: true, by: "coordinator", at: 10 } },
    });
    h.stored.set("closed-row", {
        id: "closed-row",
        title: "Closed row",
        name: "Closed row",
        status: "completed",
        updated_at: new Date(5).toISOString(),
        session_path: join(h.root, "closed-row.jsonl"),
    });
    h.sessions.push({ id: "failed-row", role: "thread", values: {} });
    await h.registry.create({ id: "failed-row", workspace: h.root });
    h.agents.get("failed-row")!.agent.failed = true;
    h.sessions.push({ id: "working-row", role: "thread", values: {} });
    await h.registry.create({ id: "working-row", workspace: h.root });
    h.agents.get("working-row")!.agent.status = "working";
    h.sessions.push({ id: "missing-row", role: "thread", values: {} });
    h.sessions.push({ id: "stored-row", role: "thread", values: {} });
    h.stored.set("stored-row", {
        id: "stored-row",
        title: "Stored row",
        name: "Stored row",
        status: "completed",
        updated_at: new Date().toISOString(),
        session_path: join(h.root, "stored-row.jsonl"),
    });
    const result = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "thread_status",
    }, new AbortController().signal));
    const rows = (JSON.parse(result.output) as {
        threads: { id: string; status: string; live: boolean }[];
    }).threads;
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get("closed-row")).toMatchObject({ status: "closed", live: false });
    expect(byId.get("failed-row")).toMatchObject({ status: "failed", live: true });
    expect(byId.get("working-row")).toMatchObject({ status: "working", live: true });
    expect(byId.get("missing-row")).toMatchObject({ status: "missing", live: false });
    expect(byId.get("stored-row")).toMatchObject({ status: "completed", live: false });
});

test("@core the thread plan grant allows its plan and asks outside it in ask mode", async () => {
    const realRoot = mkdtempSync(join(tmpdir(), "vera-project-threads-real-"));
    const linkRoot = `${realRoot}-link`;
    symlinkSync(realRoot, linkRoot);
    roots.push(realRoot, linkRoot);
    const h = harness("coordinator-1", linkRoot);
    const coordinator = await addCoordinator(h);
    await coordinator.appendMessage(user("Please fix the crow."), { turnStart: true });
    const workspace = join(h.root, "thread-workspace");
    mkdirSync(workspace);
    const started = output(await applyProjectThreadEffect(h.registry, h.coordinatorId, {
        type: "start_thread",
        title: "Crow fix",
        brief: "Do the work.",
        folder: workspace,
    }, new AbortController().signal));
    const payload = JSON.parse(started.output) as { thread_id: string; plan_path: string };
    const planGrantPath = canonicalPermissionPath(payload.plan_path);
    expect(payload.plan_path).not.toBe(planGrantPath);
    expect(h.agents.get(payload.thread_id)!.store.permissionGrants().map((grant) => grant.when.path))
        .toEqual([planGrantPath, planGrantPath]);
    const grants = h.agents.get(payload.thread_id)!.store.permissionGrants();
    const edit = (path: string) => ({
        id: "call_1",
        name: "edit",
        input: { path: canonicalPermissionPath(path), old_string: "a", new_string: "b" },
    });
    expect(decideToolPermission("ask", edit(payload.plan_path), workspace, grants, {
        homeDirectory: h.root,
    }).behavior).toBe("allow");
    expect(decideToolPermission("ask", edit(join(h.root, "notes.txt")), workspace, grants, {
        homeDirectory: h.root,
    }).behavior).toBe("ask");
    expect(decideToolPermission("ask", {
        id: "call_2",
        name: "read",
        input: { path: join(h.root, "description.md") },
    }, workspace, grants, {
        homeDirectory: h.root,
    }).behavior).toBe("allow");
});
