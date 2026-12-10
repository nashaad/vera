import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ProjectRefusal } from "../../extensions/projects/store/refusal.ts";

import type {
    BranchSyncDelta,
    BranchSyncOutcome,
    BranchSyncPrepared,
    ProjectContextRequest,
} from "../../src/host/agent-registry/context-sync.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry/support.ts";
import { ProjectContextFeeder, type ProjectContextTransport } from "../../src/host/pool/project-context.ts";
import {
    PROJECT_CONTEXT_DELTA_BYTES,
    PROJECT_CONTEXT_DELTA_MESSAGES,
} from "../../src/host/agent-registry/project-context-text.ts";
import { ProjectMembershipReader } from "../../src/host/pool/project-membership.ts";
import type { JsonValue } from "../../src/sdk/json.ts";
import { ProjectContextCursorStore } from "../../src/store/project-context-cursors.ts";

test("@core first sight seeds idle, working and parked threads", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [
        row("coordinator", "idle", true),
        row("idle-thread", "idle", true),
        row("working-thread", "working", true),
        row("parked-thread", "idle", false),
    ];
    const calls: { id: string; cursor: string | null; request: ProjectContextRequest }[] = [];
    const transport: ProjectContextTransport = {
        async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
            calls.push({ id, cursor, request });
            if (request.project?.firstSight === true) {
                if (id === "idle-thread") {
                    return ready(cursor, "idle-head", "2026-01-01T00:00:01.000Z");
                }
                return id === "working-thread" ? { status: "busy" } : { status: "not_found" };
            }
            return { status: "unchanged" };
        },
        async applyProjectContext(): Promise<BranchSyncOutcome> {
            throw new Error("unexpected project context append");
        },
    };
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: rows.map((entry) => ({
                    id: entry.id,
                    role: entry.id === "coordinator" ? "coordinator" : "thread",
                })),
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport,
        cursors,
    });

    await feeder.syncOnce();
    const first = await cursors.read("coordinator");
    expect(first.seeded).toEqual(["project-1"]);
    expect(Object.keys(first.projects["project-1"] ?? {})).toEqual([
        "idle-thread",
        "working-thread",
        "parked-thread",
    ]);
    expect(first.projects["project-1"]?.["idle-thread"]?.messageId).toBe("idle-head");
    expect(first.projects["project-1"]?.["working-thread"]?.messageId).toBeNull();
    expect(first.projects["project-1"]?.["parked-thread"]?.messageId).toBeNull();
    const firstSightTime = first.projects["project-1"]?.["working-thread"]?.timestamp;
    expect(firstSightTime).toBeDefined();

    rows[2] = row("working-thread", "idle", true);
    calls.length = 0;
    await feeder.syncOnce();
    const workingRead = calls.find((call) => call.id === "working-thread");
    expect(workingRead?.cursor).toBeNull();
    expect(workingRead?.request.project?.afterTimestamp).toBe(firstSightTime);
    expect(calls.some((call) => call.id === "parked-thread")).toBe(false);
});

test("@core a failed membership read retries on the next snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("other", "working", true)];
    let membershipFails = true;
    const projectReads: string[] = [];
    const membership = new ProjectMembershipReader(async (name, payload) => {
        if (name === "get") {
            projectReads.push(String((payload as { id?: unknown }).id));
            return {
                id: "project-1",
                title: "Project",
                sessions: [{ id: "coordinator", role: "coordinator" }],
            } as JsonValue;
        }
        const sessionId = (payload as { session_id?: unknown }).session_id;
        if (sessionId === "coordinator" && membershipFails) throw new Error("transient");
        return (sessionId === "coordinator"
            ? { project: { id: "project-1", title: "Project", role: "coordinator" } }
            : { project: null }) as JsonValue;
    });
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership,
        transport: {
            async projectContextPage(): Promise<BranchSyncPrepared> {
                return { status: "unchanged" };
            },
            async applyProjectContext(): Promise<BranchSyncOutcome> {
                throw new Error("unexpected project context append");
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(projectReads).toEqual([]);

    rows[1] = row("other", "idle", true);
    membershipFails = false;
    await feeder.syncOnce();
    expect(projectReads).toEqual(["project-1"]);
    expect((await cursors.read("coordinator")).seeded).toEqual(["project-1"]);
});

test("@core an unreadable cursor skips its coordinator and stays due", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const directory = join(root, "cursors");
    const cursors = new ProjectContextCursorStore(directory);
    const rows = [row("coordinator", "idle", true)];
    let projectReads = 0;
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => {
            if (name === "get") {
                projectReads += 1;
                return {
                    id: "project-1",
                    title: "Project",
                    sessions: [{ id: "coordinator", role: "coordinator" }],
                } as JsonValue;
            }
            return { project: { id: "project-1", title: "Project", role: "coordinator" } } as JsonValue;
        }),
        transport: {
            async projectContextPage(): Promise<BranchSyncPrepared> {
                return { status: "unchanged" };
            },
            async applyProjectContext(): Promise<BranchSyncOutcome> {
                throw new Error("unexpected project context append");
            },
        },
        cursors,
    });
    await mkdir(join(directory, "coordinator.json"), { recursive: true });

    await feeder.syncOnce();
    expect(projectReads).toBe(1);

    await rm(join(directory, "coordinator.json"), { recursive: true, force: true });
    await feeder.syncOnce();
    expect(projectReads).toBe(2);
    expect((await cursors.read("coordinator")).seeded).toEqual(["project-1"]);
});

test("@core a corrupt cursor file warns once and seeds from the same read", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const directory = join(root, "cursors");
    const warnings: string[] = [];
    const cursors = new ProjectContextCursorStore(directory, (message) => warnings.push(message));
    const rows = [row("coordinator", "idle", true)];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [{ id: "coordinator", role: "coordinator" }],
            }
            : { project: { id: "project-1", title: "Project", role: "coordinator" } }) as JsonValue),
        transport: {
            async projectContextPage(): Promise<BranchSyncPrepared> {
                return { status: "unchanged" };
            },
            async applyProjectContext(): Promise<BranchSyncOutcome> {
                throw new Error("unexpected project context append");
            },
        },
        cursors,
    });
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "coordinator.json"), "{not json", "utf8");

    await feeder.syncOnce();

    expect(warnings).toHaveLength(1);
    expect((await cursors.read("coordinator")).seeded).toEqual(["project-1"]);
});

test("@core every due project survives an early exit", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator-1", "idle", true), row("coordinator-2", "idle", true)];
    let feeder!: ProjectContextFeeder;
    feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name, payload) => {
            if (name === "get") {
                const id = (payload as { id?: unknown }).id;
                if (id === "project-1") feeder.close();
                return {
                    id,
                    title: String(id),
                    sessions: [{ id: id === "project-1" ? "coordinator-1" : "coordinator-2", role: "coordinator" }],
                } as JsonValue;
            }
            const sessionId = (payload as { session_id?: unknown }).session_id;
            return {
                project: {
                    id: sessionId === "coordinator-1" ? "project-1" : "project-2",
                    title: "Project",
                    role: "coordinator",
                },
            } as JsonValue;
        }),
        transport: {
            async projectContextPage(): Promise<BranchSyncPrepared> {
                return { status: "unchanged" };
            },
            async applyProjectContext(): Promise<BranchSyncOutcome> {
                throw new Error("unexpected project context append");
            },
        },
        cursors,
    });

    await feeder.syncOnce();

    expect(dueProjects(feeder).has("project-2")).toBe(true);
});

test("@core a deleted project leaves the retry set", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    let projectExists = true;
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => {
            if (name === "get") {
                if (!projectExists) throw new ProjectRefusal("unknown project project-1", 404);
                return {
                    id: "project-1",
                    title: "Project",
                    sessions: [
                        { id: "coordinator", role: "coordinator" },
                        { id: "thread", role: "thread" },
                    ],
                } as JsonValue;
            }
            return { project: { id: "project-1", title: "Project", role: "thread" } } as JsonValue;
        }),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) return ready(cursor, "thread-head", "2026-01-01T00:00:00.000Z");
                return { status: "busy" };
            },
            async applyProjectContext(): Promise<BranchSyncOutcome> {
                throw new Error("unexpected project context append");
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(dueProjects(feeder).has("project-1")).toBe(true);

    projectExists = false;
    await feeder.syncOnce();
    expect(dueProjects(feeder).has("project-1")).toBe(false);
});

test("@core a malformed project reply keeps the retry entry", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    let malformed = true;
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => {
            if (name === "get") {
                return (malformed
                    ? { id: "project-1" }
                    : {
                        id: "project-1",
                        title: "Project",
                        sessions: [
                            { id: "coordinator", role: "coordinator" },
                            { id: "thread", role: "thread" },
                        ],
                    }) as JsonValue;
            }
            return { project: { id: "project-1", title: "Project", role: "thread" } } as JsonValue;
        }),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) return ready(cursor, "thread-head", "2026-01-01T00:00:00.000Z");
                return { status: "unchanged" };
            },
            async applyProjectContext(): Promise<BranchSyncOutcome> {
                throw new Error("unexpected project context append");
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(dueProjects(feeder).has("project-1")).toBe(true);

    malformed = false;
    await feeder.syncOnce();
    expect(dueProjects(feeder).has("project-1")).toBe(false);
});

test("@core only a missing project drops the retry entry", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    let failure: Error | undefined;
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => {
            if (name === "get") {
                if (failure !== undefined) throw failure;
                return {
                    id: "project-1",
                    title: "Project",
                    sessions: [
                        { id: "coordinator", role: "coordinator" },
                        { id: "thread", role: "thread" },
                    ],
                } as JsonValue;
            }
            return { project: { id: "project-1", title: "Project", role: "thread" } } as JsonValue;
        }),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) return ready(cursor, "thread-head", "2026-01-01T00:00:00.000Z");
                return { status: "busy" };
            },
            async applyProjectContext(): Promise<BranchSyncOutcome> {
                throw new Error("unexpected project context append");
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(dueProjects(feeder).has("project-1")).toBe(true);

    for (const error of [
        new ProjectRefusal("project is not readable", 400),
        new ProjectRefusal("project is busy", 409),
        new Error("extension failed"),
        Object.assign(new Error("gateway said missing"), { status: 404 }),
    ]) {
        failure = error;
        await feeder.syncOnce();
        expect(dueProjects(feeder).has("project-1")).toBe(true);
    }

    failure = new ProjectRefusal("unknown project project-1", 404);
    await feeder.syncOnce();
    expect(dueProjects(feeder).has("project-1")).toBe(false);
});

test("@core a thread without an added time keeps its first sight time across retries", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    await cursors.write("coordinator", { version: 1, projects: {}, seeded: ["project-1"] });
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const times: Array<string | undefined> = [];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    { id: "thread", role: "thread" },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(_id, _cursor, request): Promise<BranchSyncPrepared> {
                times.push(request.project?.afterTimestamp);
                return { status: "busy" };
            },
            async applyProjectContext(): Promise<BranchSyncOutcome> {
                throw new Error("unexpected project context append");
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await feeder.syncOnce();

    expect(times).toHaveLength(2);
    expect(times[0]).toBeDefined();
    expect(times[1]).toBe(times[0]);
});

test("@core a multi-page catch-up applies once with the total", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const applied: BranchSyncDelta[] = [];
    const pages: Record<string, BranchSyncPrepared> = {
        "head-0": turnPage("head-0", "head-1", "one"),
        "head-1": turnPage("head-1", "head-2", "two"),
        "head-2": turnPage("head-2", "head-3", "three"),
        "head-3": { status: "unchanged" },
    };
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    { id: "thread", role: "thread" },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) return ready(cursor, "head-0", "2026-01-01T00:00:00.000Z");
                return pages[cursor ?? ""] ?? { status: "not_found" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(applied).toHaveLength(1);
    expect(applied[0]?.turns).toBe(3);
    expect(applied[0]?.messages).toHaveLength(3);
    expect(applied[0]?.project).toEqual({ title: "thread" });
    expect(applied[0]?.messages.every((message) =>
        message.role === "user" && message.internal === true)).toBe(true);
    const cursor = (await cursors.read("coordinator")).projects["project-1"]?.["thread"];
    expect(cursor?.messageId).toBe("head-3");
});

test("@core catch-up keeps the newest 32 KiB and notes the rest", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const applied: BranchSyncDelta[] = [];
    const text = "x".repeat(10 * 1024);
    let page = 0;
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    { id: "thread", role: "thread" },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) return ready(cursor, "head-0", "2026-01-01T00:00:00.000Z");
                if (cursor === "head-5") return { status: "unchanged" };
                page += 1;
                return turnPage(`head-${page - 1}`, `head-${page}`, text);
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(applied).toHaveLength(1);
    expect(applied[0]?.turns).toBe(3);
    expect(applied[0]?.messages).toHaveLength(4);
    expect(applied[0]?.messages[0]?.content).toEqual([{
        type: "text",
        text: '[Left out 2 earlier turns from thread "thread". Read them with read_thread.]',
    }]);
    expect(applied[0]?.messages.slice(1).every((message) =>
        message.content[0]?.type === "text" && message.content[0].text === text)).toBe(true);
});

test("@core a single turn over the window is kept whole", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const applied: BranchSyncDelta[] = [];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    { id: "thread", role: "thread" },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) return ready(cursor, "head-0", "2026-01-01T00:00:00.000Z");
                if (cursor === "head-0") return turnPage("head-0", "head-1", "x".repeat(31 * 1024));
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(applied).toHaveLength(1);
    expect(applied[0]?.turns).toBe(1);
    expect(applied[0]?.messages).toHaveLength(1);
});

test("@core a page failure applies nothing and retries", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const applied: BranchSyncDelta[] = [];
    let failPageTwo = true;
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    { id: "thread", role: "thread" },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) return ready(cursor, "head-0", "2026-01-01T00:00:00.000Z");
                if (cursor === "head-0") return turnPage("head-0", "head-1", "one");
                if (cursor === "head-1" && failPageTwo) return { status: "busy" };
                if (cursor === "head-1") return turnPage("head-1", "head-2", "two");
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(applied).toHaveLength(0);
    expect((await cursors.read("coordinator")).projects["project-1"]?.["thread"]?.messageId).toBe("head-0");

    failPageTwo = false;
    await feeder.syncOnce();
    expect(applied).toHaveLength(1);
    expect(applied[0]?.turns).toBe(2);
    const cursor = (await cursors.read("coordinator")).projects["project-1"]?.["thread"];
    expect(cursor?.messageId).toBe("head-2");
});

test("@core a later thread starts at its added time", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread-a", "idle", true)];
    const sessions: { id: string; role: string; added_at?: number }[] = [
        { id: "coordinator", role: "coordinator" },
        { id: "thread-a", role: "thread", added_at: Date.UTC(2025, 11, 31) },
    ];
    const requests: { id: string; request: ProjectContextRequest }[] = [];
    const applied: BranchSyncDelta[] = [];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? { id: "project-1", title: "Project", sessions }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                requests.push({ id, request });
                if (request.project?.firstSight === true) return ready(cursor, "thread-a-head", "2026-01-01T00:00:00.000Z");
                if (id === "thread-b" && cursor === null) return turnPage("thread-b-head", "thread-b-next", "first turn");
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    sessions.push({ id: "thread-b", role: "thread", added_at: Date.UTC(2026, 0, 1) });
    rows.push(row("thread-b", "idle", true));
    requests.length = 0;
    await feeder.syncOnce();

    const first = requests.find((entry) => entry.id === "thread-b");
    expect(first?.request.project?.afterTimestamp).toBe("2025-12-31T23:59:59.999Z");
    expect(applied).toHaveLength(1);
    expect(applied[0]?.turns).toBe(1);
    expect((await cursors.read("coordinator")).projects["project-1"]?.["thread-b"]?.messageId)
        .toBe("thread-b-next");
});

test("@core a thread report reaches the coordinator once and advances its cursor", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const reportAt = Date.parse("2026-01-02T00:00:00.000Z");
    let reportedAt = reportAt;
    let laterPage = false;
    const applied: BranchSyncDelta[] = [];
    const makeFeeder = () => new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    {
                        id: "thread",
                        role: "thread",
                        status: "needs_you",
                        summary: "Pick a token.",
                        reported_at: reportedAt,
                    },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) {
                    return ready(cursor, "thread-head", "2026-01-01T00:00:00.000Z");
                }
                if (laterPage) return ready(cursor, "thread-next", "2026-01-03T00:00:00.000Z");
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await makeFeeder().syncOnce();
    expect(applied).toHaveLength(1);
    expect(applied[0]?.turns).toBe(0);
    expect(applied[0]?.reports).toBe(1);
    expect(applied[0]?.messages).toEqual([{
        role: "user",
        internal: true,
        content: [{ type: "text", text: 'Thread "thread" reported needs_you:\nPick a token.' }],
    }]);
    let cursor = (await cursors.read("coordinator")).projects["project-1"]?.["thread"];
    expect(cursor?.messageId).toBe("thread-head");
    expect(cursor?.reportAt).toBe(reportAt);

    laterPage = true;
    reportedAt = reportAt + 500;
    await makeFeeder().syncOnce();
    expect(applied).toHaveLength(2);
    expect(applied[1]?.nextTimestamp).toBe("2026-01-03T00:00:00.000Z");
    cursor = (await cursors.read("coordinator")).projects["project-1"]?.["thread"];
    expect(cursor?.reportAt).toBe(reportedAt);

    await makeFeeder().syncOnce();
    expect(applied).toHaveLength(2);

    reportedAt += 1_000;
    await makeFeeder().syncOnce();
    expect(applied).toHaveLength(3);
    cursor = (await cursors.read("coordinator")).projects["project-1"]?.["thread"];
    expect(cursor?.reportAt).toBe(reportedAt);
});

test("@core a failed report append keeps the report due", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const reportAt = Date.parse("2026-01-02T00:00:00.000Z");
    let outcome: BranchSyncOutcome = { status: "busy", turns: 0 };
    const applied: BranchSyncDelta[] = [];
    const makeFeeder = () => new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    {
                        id: "thread",
                        role: "thread",
                        status: "done",
                        summary: "Finished.",
                        reported_at: reportAt,
                    },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) {
                    return ready(cursor, "thread-head", "2026-01-01T00:00:00.000Z");
                }
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return outcome;
            },
        },
        cursors,
    });

    await makeFeeder().syncOnce();
    expect(applied).toHaveLength(1);
    expect((await cursors.read("coordinator")).projects["project-1"]?.["thread"]?.reportAt).toBe(0);

    outcome = { status: "synced", turns: 0 };
    await makeFeeder().syncOnce();
    expect(applied).toHaveLength(2);
    expect((await cursors.read("coordinator")).projects["project-1"]?.["thread"]?.reportAt).toBe(reportAt);
});

test("@core a report older than the thread head is delivered at first sight", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const reportAt = Date.parse("2025-12-31T00:00:00.000Z");
    const applied: BranchSyncDelta[] = [];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    {
                        id: "thread",
                        role: "thread",
                        status: "working",
                        summary: "Still going.",
                        reported_at: reportAt,
                    },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) {
                    return ready(cursor, "thread-head", "2026-01-01T00:00:01.000Z");
                }
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(applied).toHaveLength(1);
    expect(applied[0]?.reports).toBe(1);
    expect(applied[0]?.messages).toEqual([{
        role: "user",
        internal: true,
        content: [{ type: "text", text: 'Thread "thread" reported working:\nStill going.' }],
    }]);
    expect((await cursors.read("coordinator")).projects["project-1"]?.["thread"]?.reportAt).toBe(reportAt);

    await feeder.syncOnce();
    expect(applied).toHaveLength(1);
});

test("@core a working thread's report at first sight is delivered when it goes idle", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "working", true)];
    const reportAt = Date.parse("2026-01-01T00:00:00.500Z");
    const applied: BranchSyncDelta[] = [];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    {
                        id: "thread",
                        role: "thread",
                        status: "needs_you",
                        summary: "Pick a token.",
                        reported_at: reportAt,
                    },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) return { status: "busy" };
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(applied).toHaveLength(0);

    rows[1] = row("thread", "idle", true);
    await feeder.syncOnce();
    expect(applied).toHaveLength(1);
    expect(applied[0]?.reports).toBe(1);
    expect(applied[0]?.messages).toEqual([{
        role: "user",
        internal: true,
        content: [{ type: "text", text: 'Thread "thread" reported needs_you:\nPick a token.' }],
    }]);
    expect((await cursors.read("coordinator")).projects["project-1"]?.["thread"]?.reportAt).toBe(reportAt);
});

test("@core a missing cursor file delivers the latest report on first sight", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    let reportAt: number | undefined;
    const applied: BranchSyncDelta[] = [];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    {
                        id: "thread",
                        role: "thread",
                        ...(reportAt === undefined
                            ? {}
                            : { status: "done", summary: "Finished.", reported_at: reportAt }),
                    },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) {
                    return ready(cursor, "thread-head", "2026-01-01T00:00:01.000Z");
                }
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(applied).toHaveLength(0);
    await cursors.remove("coordinator");

    reportAt = Date.parse("2025-12-31T00:00:00.000Z");
    rows[1] = row("thread", "working", true);
    await feeder.syncOnce();
    rows[1] = row("thread", "idle", true);
    await feeder.syncOnce();
    expect(applied).toHaveLength(1);
    expect(applied[0]?.reports).toBe(1);
    expect(applied[0]?.messages.at(-1)?.content).toEqual([{
        type: "text",
        text: 'Thread "thread" reported done:\nFinished.',
    }]);
});

test("@core a report carried by a wake is not injected by the catch-up feeder", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const reportAt = Date.parse("2026-01-02T00:00:00.000Z");
    let report: { status: string; summary: string; reported_at: number } | undefined;
    const applied: BranchSyncDelta[] = [];
    const makeFeeder = () => new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    { id: "thread", role: "thread", ...(report === undefined ? {} : report) },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) {
                    return ready(cursor, "thread-head", "2026-01-01T00:00:00.000Z");
                }
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await makeFeeder().syncOnce();
    expect(applied).toHaveLength(0);

    report = { status: "done", summary: "Finished.", reported_at: reportAt };
    await cursors.markReportCarried("coordinator", "project-1", "thread", reportAt);
    await makeFeeder().syncOnce();

    expect(applied).toHaveLength(0);
    expect((await cursors.read("coordinator")).projects["project-1"]?.["thread"]?.reportAt).toBe(reportAt);
});

test("@core a report marked before the first catch-up is not injected by that catch-up", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const reportAt = Date.parse("2026-01-02T00:00:00.000Z");
    const addedAt = Date.parse("2026-01-01T00:00:00.000Z");
    const report = { status: "done", summary: "Finished.", reported_at: reportAt };
    const applied: BranchSyncDelta[] = [];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    { id: "thread", role: "thread", added_at: addedAt, ...report },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) {
                    return ready(cursor, "thread-head", "2026-01-01T00:00:00.000Z");
                }
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await cursors.markReportCarried("coordinator", "project-1", "thread", reportAt, addedAt);
    await feeder.syncOnce();

    expect(applied).toHaveLength(0);
    expect((await cursors.read("coordinator")).projects["project-1"]?.["thread"]?.reportAt).toBe(reportAt);
});

test("@core a report no wake carried is still injected by the catch-up feeder", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const reportAt = Date.parse("2026-01-02T00:00:00.000Z");
    let report: { status: string; summary: string; reported_at: number } | undefined;
    const applied: BranchSyncDelta[] = [];
    const makeFeeder = () => new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    { id: "thread", role: "thread", ...(report === undefined ? {} : report) },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) {
                    return ready(cursor, "thread-head", "2026-01-01T00:00:00.000Z");
                }
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await makeFeeder().syncOnce();
    report = { status: "done", summary: "Finished.", reported_at: reportAt };
    await makeFeeder().syncOnce();

    expect(applied).toHaveLength(1);
    expect(applied[0]?.reports).toBe(1);
    expect(applied[0]?.messages).toEqual([{
        role: "user",
        internal: true,
        content: [{ type: "text", text: 'Thread "thread" reported done:\nFinished.' }],
    }]);
    expect((await cursors.read("coordinator")).projects["project-1"]?.["thread"]?.reportAt).toBe(reportAt);
});

test("@core a carried report marked before a new thread is seen keeps that thread's turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true)];
    const addedAt = Date.parse("2026-01-01T00:00:00.000Z");
    const reportAt = addedAt + 1_000;
    const applied: BranchSyncDelta[] = [];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    ...(rows.some((entry) => entry.id === "thread")
                        ? [{
                            id: "thread",
                            role: "thread",
                            added_at: addedAt,
                            status: "done",
                            summary: "Finished.",
                            reported_at: reportAt,
                        }]
                        : []),
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) {
                    return ready(cursor, "thread-head", "2026-01-01T00:00:00.000Z");
                }
                if (id !== "thread" || cursor === "thread-next") return { status: "unchanged" };
                return {
                    status: "ready",
                    cursor,
                    nextCursor: "thread-next",
                    nextTimestamp: "2026-01-01T00:00:02.000Z",
                    turns: 1,
                    messages: [{
                        role: "user",
                        internal: true,
                        content: [{ type: "text", text: 'Person in thread "thread":\nDo it.' }],
                    }],
                    attachments: [],
                };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(applied).toHaveLength(0);

    rows.push(row("thread", "idle", true));
    await cursors.markReportCarried("coordinator", "project-1", "thread", reportAt, addedAt);
    await feeder.syncOnce();

    expect(applied).toHaveLength(1);
    expect(applied[0]?.turns).toBe(1);
    expect(applied[0]?.reports).toBeUndefined();
    expect(applied[0]?.messages).toEqual([{
        role: "user",
        internal: true,
        content: [{ type: "text", text: 'Person in thread "thread":\nDo it.' }],
    }]);
});

test("@core a delta at the message cap keeps room for the report", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    const rows = [row("coordinator", "idle", true), row("thread", "idle", true)];
    const reportAt = Date.parse("2026-01-02T00:00:00.000Z");
    const turns = Array.from({ length: PROJECT_CONTEXT_DELTA_MESSAGES }, (_, index) => ({
        role: "user" as const,
        internal: true as const,
        content: [{ type: "text" as const, text: `turn ${index}` }],
    }));
    const applied: BranchSyncDelta[] = [];
    const feeder = new ProjectContextFeeder({
        list: () => rows,
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async (name) => (name === "get"
            ? {
                id: "project-1",
                title: "Project",
                sessions: [
                    { id: "coordinator", role: "coordinator" },
                    {
                        id: "thread",
                        role: "thread",
                        status: "ready_for_review",
                        summary: "Please look.",
                        reported_at: reportAt,
                    },
                ],
            }
            : { project: { id: "project-1", title: "Project", role: "thread" } }) as JsonValue),
        transport: {
            async projectContextPage(id, cursor, request): Promise<BranchSyncPrepared> {
                if (request.project?.firstSight === true) {
                    return ready(cursor, "head-0", "2026-01-01T00:00:00.000Z");
                }
                if (cursor === "head-0") {
                    return {
                        status: "ready",
                        cursor,
                        nextCursor: "head-1",
                        nextTimestamp: "2026-01-01T00:00:01.000Z",
                        turns: turns.length,
                        messages: turns,
                        attachments: [],
                    };
                }
                return { status: "unchanged" };
            },
            async applyProjectContext(_id, delta): Promise<BranchSyncOutcome> {
                applied.push(delta);
                return { status: "synced", turns: delta.turns };
            },
        },
        cursors,
    });

    await feeder.syncOnce();
    expect(applied).toHaveLength(1);
    const delta = applied[0]!;
    expect(delta.messages).toHaveLength(PROJECT_CONTEXT_DELTA_MESSAGES);
    expect(delta.messages[0]?.content[0]?.type).toBe("text");
    expect((delta.messages[0]?.content[0] as { text: string }).text)
        .toContain("Left out 2 earlier turns");
    expect((delta.messages.at(-1)?.content[0] as { text: string }).text)
        .toBe('Thread "thread" reported ready_for_review:\nPlease look.');
    const bytes = delta.messages.reduce((total, message) => total
        + message.content.reduce((sum, part) => sum + (part.type === "text" ? Buffer.byteLength(part.text, "utf8") : 0), 0), 0);
    expect(bytes).toBeLessThanOrEqual(PROJECT_CONTEXT_DELTA_BYTES);
});

const unusedTransport: ProjectContextTransport = {
    async projectContextPage(): Promise<BranchSyncPrepared> {
        throw new Error("unexpected project context page");
    },
    async applyProjectContext(): Promise<BranchSyncOutcome> {
        throw new Error("unexpected project context append");
    },
};

async function settle(): Promise<void> {
    for (let turn = 0; turn < 10; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

test("@core start registers one listener and schedules one run", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    let subscriptions = 0;
    const scheduled: (() => void)[] = [];
    const feeder = new ProjectContextFeeder({
        list: () => [],
        onChanged: () => {
            subscriptions += 1;
            return () => {};
        },
        membership: new ProjectMembershipReader(async () => null),
        transport: unusedTransport,
        cursors: new ProjectContextCursorStore(join(root, "cursors")),
        schedule: (run) => scheduled.push(run),
    });

    feeder.start();
    feeder.start();
    expect(subscriptions).toBe(1);
    expect(scheduled).toHaveLength(1);
});

test("@core notifications during a run coalesce into exactly one rerun", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const scheduled: (() => void)[] = [];
    let listener: (() => void) | undefined;
    let listCalls = 0;
    const feeder = new ProjectContextFeeder({
        list: () => {
            listCalls += 1;
            if (listCalls === 1) {
                listener?.();
                listener?.();
            }
            return [];
        },
        onChanged: (next) => {
            listener = next;
            return () => {};
        },
        membership: new ProjectMembershipReader(async () => null),
        transport: unusedTransport,
        cursors: new ProjectContextCursorStore(join(root, "cursors")),
        schedule: (run) => scheduled.push(run),
    });

    feeder.start();
    scheduled[0]?.();
    await settle();
    expect(listCalls).toBe(2);
});

test("@core close unsubscribes and a later notification schedules nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const scheduled: (() => void)[] = [];
    let listener: (() => void) | undefined;
    let unsubscribed = 0;
    const feeder = new ProjectContextFeeder({
        list: () => [],
        onChanged: (next) => {
            listener = next;
            return () => {
                unsubscribed += 1;
            };
        },
        membership: new ProjectMembershipReader(async () => null),
        transport: unusedTransport,
        cursors: new ProjectContextCursorStore(join(root, "cursors")),
        schedule: (run) => scheduled.push(run),
    });

    feeder.start();
    const before = scheduled.length;
    feeder.close();
    expect(unsubscribed).toBe(1);
    listener?.();
    expect(scheduled).toHaveLength(before);
});

test("@core removeCursor deletes the stored cursor and swallows a failing store", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-feeder-"));
    const cursors = new ProjectContextCursorStore(join(root, "cursors"));
    await cursors.update("coordinator", "project-1", "thread-1", {
        messageId: "message-1",
        timestamp: "2026-01-01T00:00:01.000Z",
    });
    const feeder = new ProjectContextFeeder({
        list: () => [],
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async () => null),
        transport: unusedTransport,
        cursors,
    });

    await feeder.removeCursor("coordinator");
    expect(await cursors.read("coordinator")).toEqual({ version: 1, projects: {} });

    const failing = new ProjectContextFeeder({
        list: () => [],
        onChanged: () => () => {},
        membership: new ProjectMembershipReader(async () => null),
        transport: unusedTransport,
        cursors: {
            remove: async () => {
                throw new Error("store unavailable");
            },
        } as unknown as ProjectContextCursorStore,
    });
    await expect(failing.removeCursor("coordinator")).resolves.toBeUndefined();
});

function turnPage(cursor: string, nextCursor: string, text: string): Extract<BranchSyncPrepared, { status: "ready" }> {
    return {
        status: "ready",
        cursor,
        nextCursor,
        nextTimestamp: "2026-01-01T00:00:01.000Z",
        turns: 1,
        messages: [{ role: "user", internal: true, content: [{ type: "text", text }] }],
        attachments: [],
    };
}

function ready(cursor: string | null, nextCursor: string, nextTimestamp: string): BranchSyncPrepared {
    return {
        status: "ready",
        cursor,
        nextCursor,
        nextTimestamp,
        turns: 0,
        messages: [],
        attachments: [],
    };
}

function dueProjects(feeder: ProjectContextFeeder): Map<string, unknown> {
    return (feeder as unknown as { dueProjects: Map<string, unknown> }).dueProjects;
}

function row(id: string, status: RegisteredAgentSummary["status"], live: boolean): RegisteredAgentSummary {
    return {
        id,
        workspace: "/workspace",
        session_path: `/workspace/${id}.jsonl`,
        kind: "interactive",
        status,
        live,
        title: id,
    };
}
