import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COORDINATOR_AGENT, THREAD_AGENT } from "../../extensions/projects/agents.ts";
import { openProjects } from "../../extensions/projects/runtime.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { AgentRegistry as RealAgentRegistry } from "../../src/host/agent-registry.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry/support.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import {
    PROJECT_THREAD_WAKE_DEBOUNCE_MS,
    onProjectThreadTurnFinished,
    type ProjectReportCarried,
    projectThreadFinishedText,
    projectThreadStoppedText,
} from "../../src/host/agent-registry/project-thread-wake.ts";
import type { TurnFinishedUpdate } from "../../src/engine/protocol.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelMessage,
} from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const roots: string[] = [];

afterAll(async () => {
    for (const root of roots.splice(0)) {
        await rm(root, { recursive: true, force: true });
    }
});

function assistant(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: text === "" ? [] : [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function user(text: string, sourceAgentId?: string): ModelMessage {
    return {
        role: "user",
        content: [{ type: "text", text }],
        ...(sourceAgentId === undefined ? {} : { sourceAgentId }),
    };
}

function turnFinished(extra?: { outcome?: "error" | "aborted"; error?: string }): TurnFinishedUpdate {
    return { type: "turn_finished", seq: 1, ...extra };
}

interface FakeSession {
    id: string;
    role: "coordinator" | "thread";
    values: Record<string, { value: unknown; by: string; at: number }>;
}

interface FakeProject {
    id: string;
    sessions: FakeSession[];
}

interface Entry {
    store: SessionStore;
    agent: {
        closed: boolean;
        failed?: boolean;
        triggerDeliveryTurn: () => void;
    };
    events: { emit: (event: unknown) => void };
    peerHop: number;
    peerWakes: number[];
}

function harness(options: { readonly mark?: (input: ProjectReportCarried) => Promise<void> } = {}) {
    const projects = new Map<string, FakeProject>();
    const agents = new Map<string, Entry>();
    const triggers: string[] = [];
    const notifications: unknown[] = [];
    const logs: { type: string; message?: string }[] = [];
    const deliveries: Promise<void>[] = [];
    const stored = new Map<string, { session_path: string }>();
    const carried: ProjectReportCarried[] = [];

    const projectRequest = async (name: string, payload: unknown): Promise<unknown> => {
        const input = payload as Record<string, unknown>;
        if (name === "for-session") {
            const id = input.session_id as string;
            for (const project of projects.values()) {
                const session = project.sessions.find((candidate) => candidate.id === id);
                if (session !== undefined) {
                    return {
                        project: {
                            id: project.id,
                            role: session.role,
                        },
                    };
                }
            }
            return { project: null };
        }
        if (name === "get") {
            const project = projects.get(input.id as string);
            return { sessions: project?.sessions ?? [], values: {} };
        }
        if (name === "set-values") {
            const project = projects.get(input.project_id as string);
            const session = project?.sessions.find((candidate) => candidate.id === input.session_id);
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
        throw new Error(`unexpected project request ${name}`);
    };

    const entry = (id: string, store: SessionStore): Entry => ({
        store,
        agent: {
            closed: false,
            failed: false,
            triggerDeliveryTurn: () => {
                triggers.push(id);
            },
        },
        events: { emit: (event: unknown) => notifications.push(event) },
        peerHop: 0,
        peerWakes: [],
    });

    const registry = {
        agents,
        options: {
            projectRequest,
            hostLog: (line: { type: string; message?: string }) => logs.push(line),
        },
        storedPeers: {
            withTarget: async (
                id: string,
                run: (
                    summary: { session_path: string } | undefined,
                    resume: () => Promise<void>,
                ) => Promise<unknown>,
            ) => run(stored.get(id), async () => {
                const summary = stored.get(id);
                if (summary === undefined) return;
                agents.set(id, entry(id, await SessionStore.open(summary.session_path)));
            }),
        },
        trackDelivery: (work: Promise<void>) => {
            deliveries.push(work);
        },
        markProjectReportCarried: async (input: ProjectReportCarried) => {
            carried.push(input);
            await options.mark?.(input);
        },
    } as unknown as AgentRegistry;

    const drain = async (): Promise<void> => {
        while (deliveries.length > 0) await Promise.all(deliveries.splice(0));
    };
    // The debounce starts only once a report is stored.
    const settle = async (): Promise<void> => {
        await drain();
        await Bun.sleep(PROJECT_THREAD_WAKE_DEBOUNCE_MS + 100);
        await drain();
    };

    const addProject = (
        projectId: string,
        coordinatorId: string,
        threads: readonly { id: string; hop?: number }[],
    ): void => {
        projects.set(projectId, {
            id: projectId,
            sessions: [
                { id: coordinatorId, role: "coordinator", values: {} },
                ...threads.map((thread): FakeSession => ({
                    id: thread.id,
                    role: "thread",
                    values: thread.hop === undefined
                        ? {}
                        : {
                            wake_hop: {
                                value: { coordinator: coordinatorId, hop: thread.hop },
                                by: "coordinator",
                                at: Date.now(),
                            },
                        },
                })),
            ],
        });
    };

    return {
        agents,
        projects,
        triggers,
        notifications,
        logs,
        stored,
        carried,
        registry,
        entry,
        settle,
        addProject,
    };
}

async function threadStore(root: string, id: string, title = "Crow fix"): Promise<SessionStore> {
    const store = await SessionStore.create(join(root, `${id}.jsonl`), {
        sessionId: id,
        cwd: root,
    });
    await store.appendName(title);
    return store;
}

async function coordinatorStore(root: string, id: string): Promise<SessionStore> {
    return await SessionStore.create(join(root, `${id}.jsonl`), {
        sessionId: id,
        cwd: root,
    });
}

interface FinishedTurn {
    headId: string;
    turnStartId: string;
}

async function finishTurn(
    store: SessionStore,
    fromCoordinator: string | undefined,
    reply: string,
): Promise<FinishedTurn> {
    const start = await store.appendMessage(
        fromCoordinator === undefined ? user("Person typed this.") : user("Do the work.", fromCoordinator),
        { turnStart: true },
    );
    await store.appendMessage(assistant(reply));
    const headId = store.activeHeadId();
    if (headId === null) throw new Error("turn has no head");
    return { headId, turnStartId: start.id };
}

function endTurn(
    reg: AgentRegistry,
    store: SessionStore,
    turn: FinishedTurn,
    update = turnFinished(),
): void {
    onProjectThreadTurnFinished(reg, store, update, turn.headId);
}

function threadReports(store: SessionStore): readonly {
    id: string;
    sourceAgentId: string;
    sourceKind?: string;
    hop?: number;
    content: string;
}[] {
    return store.pendingDeliveries().filter((delivery) => delivery.sourceKind === "project_thread");
}

test("@core a thread turn that ends with a reply records the report and wakes the coordinator", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));

    const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    const pending = threadReports(coordinator);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.id).toBe(`project-thread:thread-1:${turn.headId}`);
    expect(pending[0]!.hop).toBe(1);
    expect(pending[0]!.sourceAgentId).toBe("thread-1");
    expect(pending[0]!.content).toBe([
        'Thread "Crow fix" finished its turn.',
        "Reply:",
        "Fixed the crow.",
        "",
        "Tell the person in a sentence or two what this thread did",
        "and what comes next, if anything.",
    ].join("\n"));
    expect(h.agents.get("coordinator-1")?.peerHop).toBe(1);
    expect(h.notifications).toHaveLength(1);
});

test("@core each coordinator prompt reports the hop stored for that prompt, and a person turn does not", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));

    const first = await finishTurn(thread, "coordinator-1", "First pass.");
    endTurn(h.registry, thread, first);
    await h.settle();
    expect(threadReports(coordinator)[0]?.hop).toBe(1);

    h.projects.get("proj-1")!.sessions.find((session) => session.id === "thread-1")!.values.wake_hop = {
        value: { coordinator: "coordinator-1", hop: 2 },
        by: "coordinator",
        at: Date.now(),
    };
    const second = await finishTurn(thread, "coordinator-1", "Second pass.");
    endTurn(h.registry, thread, second);
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1", "coordinator-1"]);
    expect(threadReports(coordinator).map((delivery) => delivery.id)).toEqual([
        `project-thread:thread-1:${first.headId}`,
        `project-thread:thread-1:${second.headId}`,
    ]);
    expect(threadReports(coordinator).map((delivery) => delivery.hop)).toEqual([1, 2]);

    const personTurn = await finishTurn(thread, undefined, "The person asked again.");
    endTurn(h.registry, thread, personTurn);
    await h.settle();
    expect(h.triggers).toEqual(["coordinator-1", "coordinator-1"]);
    expect(threadReports(coordinator)).toHaveLength(2);
});

test("@core a turn that ends without a text reply does not wake", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));

    const turn = await finishTurn(thread, "coordinator-1", "");
    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(h.triggers).toEqual([]);
    expect(threadReports(coordinator)).toEqual([]);
});

test("@core a failed thread turn wakes with the failure text", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));

    const turn = await finishTurn(thread, "coordinator-1", "Interrupted");
    endTurn(h.registry, thread, turn, turnFinished({ outcome: "error", error: "provider exploded" }));
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    expect(threadReports(coordinator)[0]?.content).toBe(
        'Thread "Crow fix" stopped with an error: provider exploded\n'
        + "Tell the person, and say whether you will retry.",
    );
});

test("@core a thread turn the person stops wakes with the stopped text, not the failure text", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));

    const turn = await finishTurn(thread, "coordinator-1", "Halfway");
    endTurn(h.registry, thread, turn, turnFinished({ outcome: "aborted" }));
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    expect(threadReports(coordinator)[0]?.content).toBe(
        'Thread "Crow fix" was stopped before it finished.\n'
        + "Tell the person in a sentence. Do not restart it\n"
        + "unless they ask.",
    );
});

test("@core threads finishing together share one wake", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [
        { id: "thread-1", hop: 1 },
        { id: "thread-2", hop: 1 },
    ]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));

    const heads = new Map<string, string>();
    for (const id of ["thread-1", "thread-2"]) {
        const thread = await threadStore(root, id, id);
        h.agents.set(id, h.entry(id, thread));
        const turn = await finishTurn(thread, "coordinator-1", `${id} done`);
        heads.set(id, turn.headId);
        endTurn(h.registry, thread, turn);
    }
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    expect(threadReports(coordinator).map((delivery) => delivery.id)).toEqual([
        `project-thread:thread-1:${heads.get("thread-1")}`,
        `project-thread:thread-2:${heads.get("thread-2")}`,
    ]);
});

test("@core a hop-4 report is stored without waking and does not hide a hop-1 report", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [
        { id: "thread-deep", hop: 4 },
        { id: "thread-shallow", hop: 1 },
    ]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));

    const deep = await threadStore(root, "thread-deep", "Deep");
    const shallow = await threadStore(root, "thread-shallow", "Shallow");
    h.agents.set("thread-deep", h.entry("thread-deep", deep));
    h.agents.set("thread-shallow", h.entry("thread-shallow", shallow));
    const deepTurn = await finishTurn(deep, "coordinator-1", "Round four.");
    const shallowTurn = await finishTurn(shallow, "coordinator-1", "Round one.");
    endTurn(h.registry, deep, deepTurn);
    endTurn(h.registry, shallow, shallowTurn);
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    expect(threadReports(coordinator).map((delivery) => delivery.hop).sort()).toEqual([1, 4]);
    expect(h.agents.get("coordinator-1")?.peerHop).toBe(1);
});

test("@core the wake rate limit stops a loop over many threads", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    const threads = Array.from({ length: 7 }, (_, index) => ({ id: `thread-${index}`, hop: 1 }));
    h.addProject("proj-1", "coordinator-1", threads);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));

    for (const thread of threads) {
        const store = await threadStore(root, thread.id, thread.id);
        h.agents.set(thread.id, h.entry(thread.id, store));
        const turn = await finishTurn(store, "coordinator-1", `${thread.id} done`);
        endTurn(h.registry, store, turn);
        await h.settle();
    }

    expect(h.triggers).toHaveLength(6);
    expect(threadReports(coordinator)).toHaveLength(7);
});

test("@core a parked coordinator is resumed and runs the delivery turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    h.stored.set("coordinator-1", { session_path: coordinator.path });
    const thread = await threadStore(root, "thread-1");
    h.agents.set("thread-1", h.entry("thread-1", thread));

    const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    const resumed = h.agents.get("coordinator-1");
    expect(resumed).toBeDefined();
    expect(resumed?.store.pendingDeliveries().map((delivery) => delivery.id)).toEqual([
        `project-thread:thread-1:${turn.headId}`,
    ]);
});

test("@core a stored report from an earlier run is not delivered twice", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));

    const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
    await coordinator.recordDelivery({
        id: `project-thread:thread-1:${turn.headId}`,
        sourceAgentId: "thread-1",
        content: projectThreadFinishedText({ title: "Crow fix", reply: "Fixed the crow." }),
        kind: "completion",
        sourceKind: "project_thread",
        hop: 1,
    });

    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(h.triggers).toEqual([]);
    expect(threadReports(coordinator)).toHaveLength(1);
    expect(h.notifications).toEqual([]);
});

test("@core a rewound thread turn is reported again as a distinct delivery", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));

    const first = await finishTurn(thread, "coordinator-1", "First answer.");
    endTurn(h.registry, thread, first);
    await h.settle();

    await thread.rewindBefore(first.turnStartId);
    const rerun = await finishTurn(thread, "coordinator-1", "Second answer.");
    endTurn(h.registry, thread, rerun);
    await h.settle();

    const reports = threadReports(coordinator);
    expect(reports.map((delivery) => delivery.id)).toEqual([
        `project-thread:thread-1:${first.headId}`,
        `project-thread:thread-1:${rerun.headId}`,
    ]);
    expect(reports.map((delivery) => delivery.content)).toEqual([
        projectThreadFinishedText({ title: "Crow fix", reply: "First answer." }),
        projectThreadFinishedText({ title: "Crow fix", reply: "Second answer." }),
    ]);
    expect(h.logs.some((line) => line.type === "project_thread_delivery_failed")).toBe(false);
    expect(h.triggers).toEqual(["coordinator-1", "coordinator-1"]);
});

test("@core one failing report does not drop another thread's report", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [
        { id: "thread-broken", hop: 1 },
        { id: "thread-good", hop: 1 },
    ]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const wrapper = {
        recordDelivery: async (delivery: { sourceAgentId: string }) => {
            if (delivery.sourceAgentId === "thread-broken") throw new Error("coordinator store is offline");
            return await coordinator.recordDelivery(delivery as never);
        },
        pendingDeliveries: () => coordinator.pendingDeliveries(),
    } as unknown as SessionStore;
    h.agents.set("coordinator-1", h.entry("coordinator-1", wrapper));

    const heads = new Map<string, string>();
    for (const id of ["thread-broken", "thread-good"]) {
        const thread = await threadStore(root, id, id);
        h.agents.set(id, h.entry(id, thread));
        const turn = await finishTurn(thread, "coordinator-1", `${id} done`);
        heads.set(id, turn.headId);
        endTurn(h.registry, thread, turn);
    }
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    expect(threadReports(coordinator).map((delivery) => delivery.id)).toEqual([
        `project-thread:thread-good:${heads.get("thread-good")}`,
    ]);
    expect(h.logs.some((line) => line.type === "project_thread_delivery_failed")).toBe(true);
});

test("@core the wake text keeps the report line for a thread that filed one", () => {
    expect(projectThreadFinishedText({
        title: "Crow fix",
        reply: "Fixed the crow.",
        report: { status: "done", summary: "Three checks pass" },
    })).toBe([
        'Thread "Crow fix" finished its turn.',
        "Report: done, Three checks pass",
        "Reply:",
        "Fixed the crow.",
        "",
        "Tell the person in a sentence or two what this thread did",
        "and what comes next, if anything.",
    ].join("\n"));
});

test("@core a wake carries the report the thread filed this turn and not an older one", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));
    const session = h.projects.get("proj-1")!.sessions.find((candidate) => candidate.id === "thread-1")!;
    Object.assign(session, { status: "working", summary: "Started on the crow", reported_at: 0 });

    const stale = await finishTurn(thread, "coordinator-1", "Looked around.");
    endTurn(h.registry, thread, stale);
    await h.settle();

    const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
    const reportedAt = Date.now();
    Object.assign(session, { status: "done", summary: "Crow fixed", reported_at: reportedAt });
    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(threadReports(coordinator).map((delivery) => delivery.content)).toEqual([
        projectThreadFinishedText({ title: "Crow fix", reply: "Looked around." }),
        projectThreadFinishedText({
            title: "Crow fix",
            reply: "Fixed the crow.",
            report: { status: "done", summary: "Crow fixed" },
        }),
    ]);
    expect(h.carried).toEqual([{
        projectId: "proj-1",
        coordinatorId: "coordinator-1",
        threadId: "thread-1",
        reportedAt,
    }]);
});

test("@core a rejecting report mark still delivers the wake", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness({ mark: async () => { throw new Error("the host refused the mark"); } });
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));
    const session = h.projects.get("proj-1")!.sessions.find((candidate) => candidate.id === "thread-1")!;

    const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
    Object.assign(session, { status: "done", summary: "Crow fixed", reported_at: Date.now() });
    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    expect(threadReports(coordinator)[0]?.content).toContain("Report: done, Crow fixed");
    await until(() => h.logs.some((line) => line.type === "project_thread_report_carried_failed"));
    expect(h.logs.some((line) => line.type === "project_thread_wake_failed")).toBe(false);
});

test("@core a report mark that never answers does not hold the wake", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness({ mark: () => new Promise<void>(() => {}) });
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));
    const session = h.projects.get("proj-1")!.sessions.find((candidate) => candidate.id === "thread-1")!;

    const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
    Object.assign(session, { status: "done", summary: "Crow fixed", reported_at: Date.now() });
    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    expect(threadReports(coordinator)).toHaveLength(1);
});

test("@core an older host without the mark request still delivers the wake", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness({ mark: async () => { throw new Error("Unknown host control request"); } });
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));
    const session = h.projects.get("proj-1")!.sessions.find((candidate) => candidate.id === "thread-1")!;

    const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
    Object.assign(session, { status: "done", summary: "Crow fixed", reported_at: Date.now() });
    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(h.triggers).toEqual(["coordinator-1"]);
    expect(threadReports(coordinator)).toHaveLength(1);
    await until(() => h.logs.some((line) => line.type === "project_thread_report_carried_failed"
        && line.message?.includes("Unknown host control request") === true));
});

test("@core a wake that was already stored sends no report mark", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));
    const session = h.projects.get("proj-1")!.sessions.find((candidate) => candidate.id === "thread-1")!;

    const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
    Object.assign(session, { status: "done", summary: "Crow fixed", reported_at: Date.now() });
    await coordinator.recordDelivery({
        id: `project-thread:thread-1:${turn.headId}`,
        sourceAgentId: "thread-1",
        content: projectThreadFinishedText({
            title: "Crow fix",
            reply: "Fixed the crow.",
            report: { status: "done", summary: "Crow fixed" },
        }),
        kind: "completion",
        sourceKind: "project_thread",
        hop: 1,
    });

    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(h.triggers).toEqual([]);
    expect(h.carried).toEqual([]);
});

test("@core a report filed exactly at the turn start is carried", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    const thread = await threadStore(root, "thread-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
    h.agents.set("thread-1", h.entry("thread-1", thread));
    const session = h.projects.get("proj-1")!.sessions.find((candidate) => candidate.id === "thread-1")!;

    const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
    const start = await thread.turnStartAncestor(turn.headId);
    const reportedAt = Date.parse(start!.timestamp);
    const addedAt = reportedAt - 1_000;
    Object.assign(session, {
        added_at: addedAt,
        status: "done",
        summary: "Crow fixed",
        reported_at: reportedAt,
    });
    endTurn(h.registry, thread, turn);
    await h.settle();

    expect(threadReports(coordinator)[0]?.content).toBe(projectThreadFinishedText({
        title: "Crow fix",
        reply: "Fixed the crow.",
        report: { status: "done", summary: "Crow fixed" },
    }));
    expect(h.carried).toEqual([{
        projectId: "proj-1",
        coordinatorId: "coordinator-1",
        threadId: "thread-1",
        reportedAt,
        addedAt,
    }]);
});

test("@core a stopped or failed turn does not carry a report filed this turn", async () => {
    for (const outcome of ["error", "aborted"] as const) {
        const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
        roots.push(root);
        const h = harness();
        h.addProject("proj-1", "coordinator-1", [{ id: "thread-1", hop: 1 }]);
        const coordinator = await coordinatorStore(root, "coordinator-1");
        const thread = await threadStore(root, "thread-1");
        h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));
        h.agents.set("thread-1", h.entry("thread-1", thread));
        const session = h.projects.get("proj-1")!.sessions.find((candidate) => candidate.id === "thread-1")!;

        const turn = await finishTurn(thread, "coordinator-1", "Fixed the crow.");
        Object.assign(session, { status: "done", summary: "Crow fixed", reported_at: Date.now() });
        endTurn(h.registry, thread, turn, turnFinished({ outcome, error: "provider exploded" }));
        await h.settle();

        expect(threadReports(coordinator)[0]?.content).not.toContain("Report:");
        expect(h.carried).toEqual([]);
    }
});

test("@core two reporting threads finishing together each carry their own report", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-"));
    roots.push(root);
    const h = harness();
    h.addProject("proj-1", "coordinator-1", [
        { id: "thread-1", hop: 1 },
        { id: "thread-2", hop: 1 },
    ]);
    const coordinator = await coordinatorStore(root, "coordinator-1");
    h.agents.set("coordinator-1", h.entry("coordinator-1", coordinator));

    const reported: number[] = [];
    for (const id of ["thread-1", "thread-2"]) {
        const thread = await threadStore(root, id, id);
        h.agents.set(id, h.entry(id, thread));
        const session = h.projects.get("proj-1")!.sessions.find((candidate) => candidate.id === id)!;
        const turn = await finishTurn(thread, "coordinator-1", `${id} done`);
        const reportedAt = Date.now();
        reported.push(reportedAt);
        Object.assign(session, { status: "done", summary: `${id} fixed`, reported_at: reportedAt });
        endTurn(h.registry, thread, turn);
    }
    await h.settle();

    expect(threadReports(coordinator).map((delivery) => delivery.content.split("\n")[1])).toEqual([
        "Report: done, thread-1 fixed",
        "Report: done, thread-2 fixed",
    ]);
    expect(h.carried.map((entry) => entry.threadId)).toEqual(["thread-1", "thread-2"]);
    expect(h.carried.map((entry) => entry.reportedAt)).toEqual(reported);
});

test("@core the stopped text names the error or says the turn did not finish", () => {
    expect(projectThreadStoppedText("Crow fix", "provider exploded")).toBe(
        'Thread "Crow fix" stopped with an error: provider exploded\n'
        + "Tell the person, and say whether you will retry.",
    );
    expect(projectThreadStoppedText("Crow fix", undefined)).toBe(
        'Thread "Crow fix" stopped with an error: the turn did not finish\n'
        + "Tell the person, and say whether you will retry.",
    );
});

function textResponse(text: string): AssistantMessage {
    return assistant(text);
}

function startThreadResponse(): AssistantMessage {
    return {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: "start-thread",
            name: "start_thread",
            input: { title: "Crow fix", brief: "Do the work." },
        }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

function messagesInclude(store: SessionStore, needle: string): boolean {
    return store.messages().some((message) =>
        message.content.some((part) => part.type === "text" && part.text.includes(needle)));
}

async function until(check: () => boolean | Promise<boolean>, timeout = 8_000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (await check()) return;
        await Bun.sleep(20);
    }
    throw new Error("condition was not reached in time");
}

interface HostSetup {
    root: string;
    profile: string;
    projectId: string;
    projects: ReturnType<typeof openProjects>;
    coordinatorPath: string;
    threadPath: string;
    registry: RealAgentRegistry;
}

async function openHost(options: {
    adapters: ModelAdapterScript;
    seedThreadHop?: boolean;
}): Promise<HostSetup> {
    const root = await mkdtemp(join(tmpdir(), "vera-project-wake-host-"));
    roots.push(root);
    const profile = join(root, "profile");
    await mkdir(profile);
    const projects = openProjects(profile);
    const projectId = (projects.handle("create", { title: "Crow chart" }) as { id: string }).id;
    for (const [id, role] of [
        ["coordinator-e2e", "coordinator"],
        ["thread-e2e", "thread"],
    ] as const) {
        projects.handle("add-session", { project_id: projectId, session_id: id, role });
    }
    if (options.seedThreadHop === true) {
        projects.handle("set-values", {
            project_id: projectId,
            session_id: "thread-e2e",
            set: {
                wake_hop: {
                    value: { coordinator: "coordinator-e2e", hop: 1 },
                    by: "coordinator",
                },
            },
        });
    }
    const registry = new RealAgentRegistry({
        createAdapter: () => ({
            stream(request) {
                return request.tools?.some((tool) => tool.name === "start_thread") === true
                    ? options.adapters.coordinator.stream(request)
                    : options.adapters.thread.stream(request);
            },
        }),
        model: "faux/test",
        approvalMode: "auto",
        registeredAgents: [COORDINATOR_AGENT, THREAD_AGENT],
        projectRequest: async (name, payload) => projects.handle(name as never, payload as never),
    });
    return {
        root,
        profile,
        projectId,
        projects,
        coordinatorPath: join(root, "coordinator.jsonl"),
        threadPath: join(root, "thread.jsonl"),
        registry,
    };
}

interface ModelAdapterScript {
    coordinator: FauxAdapter;
    thread: FauxAdapter;
}

async function createSessions(host: HostSetup, withThread: boolean): Promise<void> {
    await host.registry.create({
        id: "coordinator-e2e",
        title: "Crow",
        workspace: host.root,
        sessionPath: host.coordinatorPath,
        agentName: "coordinator",
    });
    if (withThread) {
        await host.registry.create({
            id: "thread-e2e",
            title: "Crow",
            workspace: host.root,
            sessionPath: host.threadPath,
            agentName: "thread",
        });
    }
}

async function receiveUntil(
    attachment: AgentAttachment,
    type: string,
): Promise<void> {
    while ((await attachment.receive()).type !== type) {
        // Consume the ordered update stream to the boundary this test waits for.
    }
}

test("@core a real registry wakes its coordinator when a thread turn ends", async () => {
    const host = await openHost({
        adapters: {
            coordinator: new FauxAdapter([
                startThreadResponse(),
                textResponse("Started."),
                textResponse("Reported the thread."),
            ]),
            thread: new FauxAdapter([textResponse("Fixed the crow.")]),
        },
    });
    try {
        await createSessions(host, false);
        const attachment = host.registry.agents.get("coordinator-e2e")!.agent.attach();
        await receiveUntil(attachment, "history");
        attachment.send({ type: "prompt", content: "start the thread" });
        await receiveUntil(attachment, "turn_finished");

        await until(() => {
            const live = host.registry.agents.get("coordinator-e2e")?.store;
            return live !== undefined
                && messagesInclude(live, "finished its turn.")
                && messagesInclude(live, "Reported the thread.");
        });
        expect(host.registry.agents.get("coordinator-e2e")!.store.pendingDeliveries()).toEqual([]);
    } finally {
        await host.registry.close();
        host.projects.dispose();
    }
}, 20_000);

test("@core a thread turn after a host restart still wakes the coordinator", async () => {
    const first = await openHost({
        adapters: {
            coordinator: new FauxAdapter([textResponse("Unused.")]),
            thread: new FauxAdapter([textResponse("Unused.")]),
        },
        seedThreadHop: true,
    });
    await createSessions(first, true);
    await first.registry.close();
    first.projects.dispose();

    const restartedAdapters = {
        coordinator: new FauxAdapter([textResponse("Reported after restart.")]),
        thread: new FauxAdapter([textResponse("Fixed the crow after restart.")]),
    };
    const restarted = new RealAgentRegistry({
        createAdapter: () => ({
            stream(request) {
                return request.tools?.some((tool) => tool.name === "start_thread") === true
                    ? restartedAdapters.coordinator.stream(request)
                    : restartedAdapters.thread.stream(request);
            },
        }),
        model: "faux/test",
        approvalMode: "auto",
        registeredAgents: [COORDINATOR_AGENT, THREAD_AGENT],
        projectRequest: async (name, payload) => firstProjects.handle(name as never, payload as never),
    });
    const firstProjects = openProjects(first.profile);
    try {
        await restarted.resume({ sessionPath: first.coordinatorPath });
        const thread = await restarted.resume({ sessionPath: first.threadPath });
        const attachment = thread.attach();
        await receiveUntil(attachment, "history");
        attachment.send({
            type: "prompt",
            content: "Do the work.",
            sourceAgentId: "coordinator-e2e",
        });
        await receiveUntil(attachment, "turn_finished");

        await until(() => {
            const live = restarted.agents.get("coordinator-e2e")?.store;
            return live !== undefined
                && messagesInclude(live, "finished its turn.")
                && messagesInclude(live, "Reported after restart.");
        });
    } finally {
        await restarted.close();
        firstProjects.dispose();
    }
});

test("@core a parked coordinator is resumed over the same home by the wake", async () => {
    const host = await openHost({
        adapters: {
            coordinator: new FauxAdapter([textResponse("Reported after resuming.")]),
            thread: new FauxAdapter([textResponse("Fixed the crow.")]),
        },
        seedThreadHop: true,
    });
    host.registry.storedPeers = {
        list: async () => [],
        withTarget: async (id, run) => {
            if (id !== "coordinator-e2e") {
                return await run(undefined, async () => {
                    throw new Error("Session is not indexed");
                });
            }
            const summary = { session_path: host.coordinatorPath } as unknown as RegisteredAgentSummary;
            return await run(summary, async () =>
                await host.registry.resume({ sessionPath: host.coordinatorPath }));
        },
    };
    try {
        await createSessions(host, true);
        await host.registry.closeAgentTree("coordinator-e2e", "idle");
        expect(host.registry.agents.has("coordinator-e2e")).toBe(false);

        const attachment = host.registry.agents.get("thread-e2e")!.agent.attach();
        await receiveUntil(attachment, "history");
        attachment.send({
            type: "prompt",
            content: "Do the work.",
            sourceAgentId: "coordinator-e2e",
        });
        await receiveUntil(attachment, "turn_finished");

        await until(() => {
            const live = host.registry.agents.get("coordinator-e2e")?.store;
            return live !== undefined
                && messagesInclude(live, "finished its turn.")
                && messagesInclude(live, "Reported after resuming.");
        });
        expect(host.registry.agents.has("coordinator-e2e")).toBe(true);
    } finally {
        await host.registry.close();
        host.projects.dispose();
    }
});
