import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { applyBranchSync, branchSyncDelta } from "../../src/host/agent-registry/context-sync.ts";
import { ProjectContextFeeder } from "../../src/host/pool/project-context.ts";
import type { ProjectMembershipReader, ProjectThreadReport } from "../../src/host/pool/project-membership.ts";
import { ProjectContextCursorStore } from "../../src/store/project-context-cursors.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { emptyUsage } from "../../src/model/types.ts";

const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
const internalUser = (text: string) => ({
    role: "user" as const,
    internal: true as const,
    content: [{ type: "text" as const, text }],
});
const answer = (text: string) => ({
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    source: { provider: "faux", api: "scripted", model: "test" },
    usage: emptyUsage(),
    stopReason: "stop" as const,
});

function membership(
    threads: () => readonly string[],
    addedAt: () => Readonly<Record<string, number>> = () => ({}),
    reports: () => Readonly<Record<string, ProjectThreadReport>> = () => ({}),
): ProjectMembershipReader {
    return {
        forSession: async (id: string) => ["thread", "thread-2", "new-thread"].includes(id)
            ? { projectId: "project-1", title: "Project", role: "thread" as const }
            : id === "coordinator"
                ? { projectId: "project-1", title: "Project", role: "coordinator" as const }
                : undefined,
        project: async () => ({
            status: "found" as const,
            project: {
                id: "project-1",
                title: "Project",
                coordinators: ["coordinator"],
                threads: [...threads()],
                threadAddedAt: addedAt(),
                threadReports: reports(),
            },
        }),
    } as unknown as ProjectMembershipReader;
}

async function feed(
    registry: AgentRegistry,
    membershipReader: ProjectMembershipReader,
    cursors: ProjectContextCursorStore,
): Promise<void> {
    const feeder = new ProjectContextFeeder({
        list: () => registry.list(),
        onChanged: () => () => {},
        membership: membershipReader,
        transport: {
            projectContextPage: (id, cursor, request) => branchSyncDelta(registry, id, cursor, request),
            applyProjectContext: (id, delta, request) => applyBranchSync(registry, id, delta, request),
        },
        cursors,
    });
    await feeder.syncOnce();
    feeder.close();
}

test("@core project context waits for an idle source", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-context-idle-"));
    try {
        const store = await SessionStore.create(join(root, "thread.jsonl"), {
            sessionId: "thread",
            cwd: root,
        });
        await store.appendMessage(user("ask"));
        await store.appendMessage(answer("reply"));
        const entry = {
            agent: { closed: false, failed: false, status: "working" as string },
            store,
        };
        const registry = { agents: new Map([["thread", entry]]) } as unknown as AgentRegistry;

        expect(await branchSyncDelta(registry, "thread", null, { project: { title: "Thread" } }))
            .toEqual({ status: "busy" });

        entry.agent.status = "idle";
        const page = await branchSyncDelta(registry, "thread", null, { project: { title: "Thread" } });
        expect(page.status).toBe("ready");
        if (page.status === "ready") expect(page.messages).toHaveLength(1);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core coordinators receive thread turns as hidden context after first sight", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-context-"));
    const registry = new AgentRegistry({
        createAdapter: () => ({ stream: () => { throw new Error("no model turn expected"); } }),
        model: "faux/test",
        approvalMode: "auto",
    });
    const cursors = new ProjectContextCursorStore(join(root, "project-context"));

    try {
        await registry.create({
            id: "thread",
            workspace: root,
            sessionPath: join(root, "thread.jsonl"),
        });
        await registry.create({
            id: "coordinator",
            workspace: root,
            sessionPath: join(root, "coordinator.jsonl"),
        });
        const threadStore = registry.agents.get("thread")!.store;
        const coordinatorStore = registry.agents.get("coordinator")!.store;
        await threadStore.appendMessage(user("one"));
        const first = await threadStore.appendMessage(answer("first"));

        await feed(registry, membership(() => ["thread"]), cursors);
        expect(coordinatorStore.messages()).toEqual([]);
        expect((await cursors.read("coordinator")).projects["project-1"]?.["thread"]?.messageId)
            .toBe(first.id);

        await threadStore.appendMessage(user("two"));
        await threadStore.appendMessage(answer("second"));
        await feed(registry, membership(() => ["thread"]), cursors);
        expect(hiddenTexts(coordinatorStore)).toEqual([
            'Person in thread "one":\ntwo\n\nThread "one" replied:\nsecond',
        ]);
        await coordinatorStore.appendMessage(user("coordinator asks"));
        expect(coordinatorStore.projectedHarnessMessages().map((message) => message.text)).toEqual([
            'Caught up with 1 new turn from thread "one".',
        ]);

        await threadStore.recordDelivery({
            id: "delivery-1",
            sourceAgentId: "peer",
            kind: "peer",
            content: "notice",
        });
        await threadStore.appendDeliveryMessage("delivery-1", internalUser("peer words"), { turnStart: true });
        await threadStore.appendMessage(answer("reply to peer"));
        await feed(registry, membership(() => ["thread"]), cursors);
        expect(hiddenTexts(coordinatorStore).at(-1)).toBe('Thread "one" replied:\nreply to peer');
        expect(hiddenTexts(coordinatorStore).at(-1)).not.toContain("Person in thread");
        expect(hiddenTexts(coordinatorStore).join("\n")).not.toContain("peer words");
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core coordinator hidden text omits a marked thread prompt", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-context-marked-"));
    const registry = new AgentRegistry({
        createAdapter: () => ({ stream: () => { throw new Error("no model turn expected"); } }),
        model: "faux/test",
        approvalMode: "auto",
    });
    const cursors = new ProjectContextCursorStore(join(root, "project-context"));

    try {
        await registry.create({
            id: "thread",
            workspace: root,
            sessionPath: join(root, "thread.jsonl"),
        });
        await registry.create({
            id: "coordinator",
            workspace: root,
            sessionPath: join(root, "coordinator.jsonl"),
        });
        const threadStore = registry.agents.get("thread")!.store;
        const coordinatorStore = registry.agents.get("coordinator")!.store;
        await threadStore.appendMessage(user("one"));
        await threadStore.appendMessage(answer("first"));
        await feed(registry, membership(() => ["thread"]), cursors);

        await threadStore.appendMessage({
            ...user("coordinator brief"),
            sourceAgentId: "coordinator",
        }, { turnStart: true });
        await threadStore.appendMessage(answer("reply"));
        await feed(registry, membership(() => ["thread"]), cursors);
        const hidden = hiddenTexts(coordinatorStore).at(-1)!;
        expect(hidden).toBe('Thread "one" replied:\nreply');
        expect(hidden).not.toContain("Person in thread");
        expect(hidden).not.toContain("coordinator brief");

        await coordinatorStore.appendMessage(user("coordinator asks"));
        expect(coordinatorStore.projectedHarnessMessages().map((message) => message.text)).toEqual([
            'Caught up with 1 new turn from thread "one".',
        ]);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("a thread added later starts at its added time", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-context-added-"));
    const registry = new AgentRegistry({
        createAdapter: () => ({ stream: () => { throw new Error("no model turn expected"); } }),
        model: "faux/test",
        approvalMode: "auto",
    });
    const cursors = new ProjectContextCursorStore(join(root, "project-context"));
    let threads: readonly string[] = ["thread"];
    let threadAddedAt: Readonly<Record<string, number>> = {};

    try {
        await registry.create({
            id: "thread",
            workspace: root,
            sessionPath: join(root, "thread.jsonl"),
        });
        await registry.create({
            id: "coordinator",
            workspace: root,
            sessionPath: join(root, "coordinator.jsonl"),
        });
        const coordinatorStore = registry.agents.get("coordinator")!.store;
        const threadStore = registry.agents.get("thread")!.store;
        await threadStore.appendMessage(user("old ask"));
        await threadStore.appendMessage(answer("old answer"));
        await feed(registry, membership(() => threads, () => threadAddedAt), cursors);
        expect(coordinatorStore.messages()).toEqual([]);

        await registry.create({
            id: "thread-2",
            workspace: root,
            sessionPath: join(root, "thread-2.jsonl"),
        });
        const addedStore = registry.agents.get("thread-2")!.store;
        await addedStore.appendMessage(user("old added ask"));
        await addedStore.appendMessage(answer("old added answer"));
        await new Promise((resolve) => setTimeout(resolve, 2));
        threadAddedAt = { "thread-2": Date.now() };
        threads = ["thread", "thread-2"];
        await feed(registry, membership(() => threads, () => threadAddedAt), cursors);
        expect(hiddenTexts(coordinatorStore)).toEqual([]);
        const joined = (await cursors.read("coordinator")).projects["project-1"]?.["thread-2"];
        expect(joined?.messageId).toBeNull();
        expect(joined?.timestamp).toBe(new Date(threadAddedAt["thread-2"]! - 1).toISOString());

        await addedStore.appendMessage(user("new added ask"));
        await addedStore.appendMessage(answer("new added answer"));
        await feed(registry, membership(() => threads, () => threadAddedAt), cursors);
        const hidden = hiddenTexts(coordinatorStore);
        expect(hidden).toHaveLength(1);
        expect(hidden[0]).toContain("new added ask");
        expect(hidden[0]).toContain("new added answer");
        expect(hidden[0]).not.toContain("old added ask\n");
        expect(hidden[0]).not.toContain("old added answer");
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

function hiddenTexts(store: SessionStore): string[] {
    return store.messages().flatMap((message) =>
        message.role === "user" && message.internal === true
            ? message.content.flatMap((part) => part.type === "text" ? [part.text] : [])
            : []
    );
}

test("@core a thread added before its first turn is copied from that turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-context-joined-"));
    const registry = new AgentRegistry({
        createAdapter: () => ({ stream: () => { throw new Error("no model turn expected"); } }),
        model: "faux/test",
        approvalMode: "auto",
    });
    const cursors = new ProjectContextCursorStore(join(root, "project-context"));
    let threads: readonly string[] = [];
    let threadAddedAt: Readonly<Record<string, number>> = {};

    try {
        await registry.create({
            id: "coordinator",
            workspace: root,
            sessionPath: join(root, "coordinator.jsonl"),
        });
        await feed(registry, membership(() => threads, () => threadAddedAt), cursors);
        const addedAt = Date.now();
        await registry.create({
            id: "new-thread",
            workspace: root,
            sessionPath: join(root, "new-thread.jsonl"),
        });
        const threadStore = registry.agents.get("new-thread")!.store;
        const coordinatorStore = registry.agents.get("coordinator")!.store;
        await threadStore.appendMessage(user("first ask"));
        await threadStore.appendMessage(answer("first answer"));
        threads = ["new-thread"];
        threadAddedAt = { "new-thread": addedAt };

        await feed(registry, membership(() => threads, () => threadAddedAt), cursors);
        const hidden = hiddenTexts(coordinatorStore);
        expect(hidden).toHaveLength(1);
        expect(hidden[0]).toContain("first ask");
        expect(hidden[0]).toContain("first answer");
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a thread message over 8 KiB is cut before it reaches the coordinator", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-context-cut-"));
    const registry = new AgentRegistry({
        createAdapter: () => ({ stream: () => { throw new Error("no model turn expected"); } }),
        model: "faux/test",
        approvalMode: "auto",
    });
    const cursors = new ProjectContextCursorStore(join(root, "project-context"));

    try {
        await registry.create({
            id: "thread",
            workspace: root,
            sessionPath: join(root, "thread.jsonl"),
        });
        await registry.create({
            id: "coordinator",
            workspace: root,
            sessionPath: join(root, "coordinator.jsonl"),
        });
        const threadStore = registry.agents.get("thread")!.store;
        const coordinatorStore = registry.agents.get("coordinator")!.store;
        await feed(registry, membership(() => ["thread"]), cursors);
        await threadStore.appendMessage(user("x".repeat(20_000)));
        await threadStore.appendMessage(answer("done"));
        await feed(registry, membership(() => ["thread"]), cursors);
        const hidden = hiddenTexts(coordinatorStore).at(-1)!;
        expect(hidden).toContain(`[Cut 11808 bytes from the middle. The full message is in thread "${"x".repeat(80)}".]`);
        expect(hidden.startsWith(`Person in thread "${"x".repeat(80)}":\n${"x".repeat(4096)}`)).toBe(true);
        expect(hidden.endsWith(`Thread "${"x".repeat(80)}" replied:\ndone`)).toBe(true);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a multi-page catch-up appends one soft line with the total", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-context-pages-"));
    const registry = new AgentRegistry({
        createAdapter: () => ({ stream: () => { throw new Error("no model turn expected"); } }),
        model: "faux/test",
        approvalMode: "auto",
    });
    const cursors = new ProjectContextCursorStore(join(root, "project-context"));

    try {
        await registry.create({
            id: "thread",
            workspace: root,
            sessionPath: join(root, "thread.jsonl"),
        });
        await registry.create({
            id: "coordinator",
            workspace: root,
            sessionPath: join(root, "coordinator.jsonl"),
        });
        const threadStore = registry.agents.get("thread")!.store;
        const coordinatorStore = registry.agents.get("coordinator")!.store;
        await threadStore.appendMessage(user("one"));
        await threadStore.appendMessage(answer("first"));
        await feed(registry, membership(() => ["thread"]), cursors);
        for (let turn = 0; turn < 130; turn += 1) {
            await threadStore.appendMessage(user(`question ${turn}`));
            await threadStore.appendMessage(answer(`answer ${turn}`));
        }
        await feed(registry, membership(() => ["thread"]), cursors);
        expect(hiddenTexts(coordinatorStore)).toHaveLength(130);
        await coordinatorStore.appendMessage(user("coordinator asks"));
        expect(coordinatorStore.projectedHarnessMessages().map((message) => message.text)).toEqual([
            'Caught up with 130 new turns from thread "one".',
        ]);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core every coordinator in a project receives the same thread turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-context-two-"));
    const registry = new AgentRegistry({
        createAdapter: () => ({ stream: () => { throw new Error("no model turn expected"); } }),
        model: "faux/test",
        approvalMode: "auto",
    });
    const cursors = new ProjectContextCursorStore(join(root, "project-context"));
    const two = {
        forSession: async (id: string) => ["thread", "coordinator-a", "coordinator-b"].includes(id)
            ? { projectId: "project-1", title: "Project", role: id === "thread" ? "thread" : "coordinator" }
            : undefined,
        project: async () => ({
            status: "found" as const,
            project: {
                id: "project-1",
                title: "Project",
                coordinators: ["coordinator-a", "coordinator-b"],
                threads: ["thread"],
            },
        }),
    } as unknown as ProjectMembershipReader;

    try {
        await registry.create({ id: "thread", workspace: root, sessionPath: join(root, "thread.jsonl") });
        await registry.create({ id: "coordinator-a", workspace: root, sessionPath: join(root, "coordinator-a.jsonl") });
        await registry.create({ id: "coordinator-b", workspace: root, sessionPath: join(root, "coordinator-b.jsonl") });
        const threadStore = registry.agents.get("thread")!.store;
        await threadStore.appendMessage(user("first ask"));
        await threadStore.appendMessage(answer("first answer"));
        await feed(registry, two, cursors);
        await threadStore.appendMessage(user("second ask"));
        await threadStore.appendMessage(answer("second answer"));
        await feed(registry, two, cursors);
        const expected = ['Person in thread "first ask":\nsecond ask\n\nThread "first ask" replied:\nsecond answer'];
        expect(hiddenTexts(registry.agents.get("coordinator-a")!.store)).toEqual(expected);
        expect(hiddenTexts(registry.agents.get("coordinator-b")!.store)).toEqual(expected);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a failed cursor save does not append the report twice", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-context-report-retry-"));
    const registry = new AgentRegistry({
        createAdapter: () => ({ stream: () => { throw new Error("no model turn expected"); } }),
        model: "faux/test",
        approvalMode: "auto",
    });
    const stored = new ProjectContextCursorStore(join(root, "project-context"));
    let failUpdates = 1;
    const cursors = {
        read: (sessionId: string) => stored.read(sessionId),
        update: async (...args: Parameters<ProjectContextCursorStore["update"]>) => {
            if (failUpdates > 0) {
                failUpdates -= 1;
                throw new Error("cursor write failed");
            }
            return stored.update(...args);
        },
        seed: (...args: Parameters<ProjectContextCursorStore["seed"]>) => stored.seed(...args),
        remove: (sessionId: string) => stored.remove(sessionId),
    } as unknown as ProjectContextCursorStore;
    const reportedAt = Date.parse("2026-01-02T00:00:00.000Z");
    const reports = () => ({
        thread: { status: "needs_you", summary: "Pick a token.", reportedAt },
    });

    try {
        await registry.create({ id: "thread", workspace: root, sessionPath: join(root, "thread.jsonl") });
        await registry.create({
            id: "coordinator",
            workspace: root,
            sessionPath: join(root, "coordinator.jsonl"),
        });
        const coordinatorStore = registry.agents.get("coordinator")!.store;
        const threadStore = registry.agents.get("thread")!.store;
        await threadStore.appendMessage(user("one"));
        await threadStore.appendMessage(answer("first"));

        await feed(registry, membership(() => ["thread"], () => ({}), reports), cursors);
        const delivered = () => coordinatorStore.messages().filter((message) =>
            message.role === "user" && message.internal === true);
        expect(delivered()).toHaveLength(1);
        expect(delivered()[0]?.content).toEqual([{
            type: "text",
            text: 'Thread "one" reported needs_you:\nPick a token.',
        }]);
        expect((await stored.read("coordinator")).projects["project-1"]?.["thread"]?.reportAt).toBe(0);

        await feed(registry, membership(() => ["thread"], () => ({}), reports), cursors);
        expect(delivered()).toHaveLength(1);
        expect((await stored.read("coordinator")).projects["project-1"]?.["thread"]?.reportAt).toBe(reportedAt);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});
