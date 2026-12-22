import { expect, spyOn, test } from "bun:test";
import * as crypto from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostRouter, ROSTER_ENDPOINT_DEADLINE_MS, SessionTransferReservationsChanged, type RoutedSession, type SessionEndpoint, type SessionResumeOptions } from "../../src/host/pool/router.ts";
import { RoutedSnapshots } from "../../src/host/pool/snapshots.ts";
import { mergeRoster } from "../../src/host/pool/roster.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import { withSessionReservation, type RestoringSessions } from "../../src/host/session-host/storage.ts";
import { CRASH_CUT_MESSAGE, SessionStore, openSessionForRecovery, readSessionTurnState } from "../../src/store/session-store.ts";
import { sessionShardIndex } from "../../src/host/shard.ts";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { agentNameKey, mintAgentName, mintAgentNickname } from "../../src/core-extensions/session-identity/names.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { remoteSessionEndpoint, serveSessionEndpoint } from "../../src/host/pool/remote-endpoint.ts";
import { remoteRouter, serveRoutedMethod } from "../../src/host/pool/remote-routing.ts";
import type { ControlPeer } from "../../src/host/pool/control.ts";
import { createExtensionHostServices } from "../../src/host/extension-host-services.ts";
import { createSessionShowHub } from "../../src/host/session-show.ts";
import { InboxDeliveryCoordinator } from "../../src/host/inbox-delivery.ts";
import { InboxAdmissionPolicy } from "../../src/host/inbox-admission.ts";
import { ConsumerRegistry } from "../../src/host/consumers.ts";
import { Inbox } from "../../src/store/inbox.ts";

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
}

function endpoint(sessions: Map<string, RoutedSession>): SessionEndpoint {
    return {
        canonicalPath: async (path) => path,
        showInSession: async () => ({ window: 0, terminal: 0, terminalCannot: 0 }),
        setSessionTitle: async () => "not_found",
        sendToSession: async () => "not_found",
        stopSession: async () => "not_found",
        askSession: async () => { throw new Error("unused"); },
        investigate: async () => { throw new Error("unused"); },
        peerRoster: async () => [],
        peerSend: async () => { throw new Error("unused"); },
        peerLabel: async () => undefined,
        messageSubagent: async () => { throw new Error("unused"); },
        readSubagent: async () => { throw new Error("unused"); },
        answerSubagent: async () => { throw new Error("unused"); },
        listSubagents: async () => ({ children: [], nextCursor: null, total: 0 }),
        interruptSubagent: async () => { throw new Error("unused"); },
        closeSubagent: async () => ({ status: "not_found" }),
        notifyParent: async () => false,
        chargeParent: async () => undefined,
        deliverCompletion: async () => "unavailable",
        completionFailure: async () => {},
        childApproval: async () => ({ decision: "deny", timedOut: false }),
        settleChildToolApproval: async () => false,
        answerSubagentApproval: async () => { throw new Error("unused"); },
        parentClosing: async () => false,
        inspect: async (path) => ({ id: "one", sessionPath: path }),
        residentAt: async (path) => [...sessions.values()].find((session) => session.sessionPath === path),
        resident: async (id) => sessions.get(id),
        residents: async () => [...sessions.values()],
        tree: async (id) => sessions.has(id) ? [id] : [],
        find: async (id) => sessions.get(id),
        mintSessionId: async () => crypto.randomUUID(),
        create: async () => { throw new Error("unused"); },
        resume: async () => { throw new Error("unused"); },
        release: async () => [],
        list: async () => [],
        indexedWorkspace: async () => null,
        workRows: async () => ({}),
        rememberStored: async () => {},
        forgetStored: async () => {},
        rename: async () => ({ status: "not_found" }),
        setArchived: async () => "not_found",
        move: async () => ({ status: "not_found" }),
        trash: async () => "not_found",
        reserveTrash: async () => ({ status: "busy" }),
        quiesceClose: async () => [],
        waitClose: async () => {},
        finishCloseMember: async () => undefined,
        forgetClose: async () => {},
        canClose: async () => true,
        recordClosedMembers: async () => {},
        moveTrashArtifact: async () => false,
        restartTrashMember: async () => false,
        abandonTrashRestart: async () => {},
        recordTrashOutcome: async () => {},
        releaseTrash: async () => {},
        close: async () => ({ status: "not_found" }),
        block: async () => ({ status: "rejected", reason: "not_found" }),
        unblock: async () => ({ status: "rejected", reason: "not_found" }),
        sync: async () => ({ status: "not_found", turns: 0 }),
        branchSyncInfo: async () => undefined,
        branchSourceReady: async () => undefined,
        branchSyncDelta: async () => ({ status: "not_found" }),
        applyBranchSync: async () => ({ status: "not_found", turns: 0 }),
        facts: async (rows) => rows,
        appendFolderGrants: async () => {},
        revokeFolderGrant: async () => 0,
        search: async () => ({ results: [], truncated: false }),
        searchShard: async () => ({ results: [], truncated: false }),
        flush: async () => {},
        pumpInbox: async () => {},
        snapshot: async () => ({ residents: [...sessions.values()], summaries: [], work: [], unreadSources: [] }),
        workSchedules: async () => [],
        importSession: async () => { throw new Error("unused"); },
        listImportableSessions: async () => ({ sessions: [], truncated: false }),
        importedSourceHash: async () => undefined,
        suppressCompletion: async () => {},
        cut: async () => false,
        offerWrapUp: async () => false,
        interruptWrapUp: async () => false,
        stopWaitTargets: async () => [],
        runningSubagents: async () => 0,
        parkFacts: async () => [],
        blockHasSession: async () => false,
        blockTreeShard: async () => [],
        blockAbort: async () => {},
        blockConfirm: async () => {},
        blockWrite: async () => true,
        blockedIds: async () => [],
        blockRemove: async () => [],
        blockRelease: async () => [],
    };
}

test("an opening worker session survives an older roster snapshot until a fresh one settles", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-recovery-open-"));
    const path = join(root, "crow.jsonl");
    const store = await SessionStore.create(path, { sessionId: "crow", cwd: root });
    const session = { id: "crow", workspace: root, sessionPath: path };
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const entered = deferred();
    const release = deferred();
    worker.find = async () => { entered.resolve(); await release.promise; return session; };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test", keepResidentOwner: true,
    });
    const stale = router.snapshotRevision();
    let locating: ReturnType<HostRouter["locate"]> | undefined;
    try {
        locating = router.locate("crow", false, path);
        await entered.promise;
        router.observe("w0", [], stale);
        expect(router.workerSessions("w0")).toMatchObject([{ id: "crow", path, baseline: null }]);
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "Inspect the map." }] }, { turnStart: true });
        release.resolve();
        expect(await locating).toMatchObject({ type: "agent_location", worker_id: "w0" });
        router.observe("w0", [], stale);
        expect(router.workerSessions("w0")).toMatchObject([{ id: "crow", path, baseline: null }]);
        router.observe("w0", [session], router.snapshotRevision());
        expect(router.workerSessions("w0")).toEqual([{ id: "crow", path }]);
        router.observe("w0", [], router.snapshotRevision());
        expect(router.workerSessions("w0")).toEqual([]);
    } finally {
        release.resolve();
        await locating?.catch(() => {});
        await rm(root, { recursive: true, force: true });
    }
});

test("@core overlapping roster refreshes share a trailing snapshot without delaying earlier waiters", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const first = deferred();
    const second = deferred();
    let calls = 0;
    worker.snapshot = async () => {
        calls += 1;
        const current = calls;
        if (current === 1) await first.promise;
        if (current === 2) await second.promise;
        return { residents: [{ id: `crow-${current}`, workspace: "/work", sessionPath: `/sessions/${current}.jsonl` }],
            summaries: [], work: [], unreadSources: [] };
    };
    const observed: string[] = [];
    const snapshots = new RoutedSnapshots(host, [{
        id: "w0", endpoint: worker, socket: "/w0.sock", generation: () => 1, ready: () => true,
    }], () => 0, (owner, snapshot) => {
        if (owner === "w0") observed.push(...snapshot.residents.map((session) => session.id));
    });
    try {
        snapshots.refresh();
        const early = snapshots.wait();
        for (let index = 0; index < 20; index += 1) snapshots.refresh();
        const trailing = snapshots.wait();
        expect(calls).toBe(1);
        first.resolve();
        await early;
        expect(calls).toBe(2);
        let done = false;
        void trailing.then(() => { done = true; });
        await Bun.sleep(0);
        expect(done).toBe(false);
        second.resolve();
        await trailing;
        expect(calls).toBe(2);
        expect(observed).toEqual(["crow-1", "crow-2"]);
    } finally {
        first.resolve();
        second.resolve();
        await snapshots.wait();
    }
});

test("@core a rejected worker snapshot keeps the answering worker list", async () => {
    const host = endpoint(new Map());
    const slowWorker = endpoint(new Map());
    const answeringWorker = endpoint(new Map());
    const row: RegisteredAgentSummary = {
        id: "answering", live: true, workspace: "/work", session_path: "/sessions/answering.jsonl",
        kind: "interactive", status: "idle",
    };
    slowWorker.snapshot = async () => { throw new Error("worker snapshot failed"); };
    answeringWorker.snapshot = async () => ({
        residents: [], summaries: [row], work: [], unreadSources: [],
    });
    const snapshots = new RoutedSnapshots(host, [
        { id: "w0", endpoint: slowWorker, socket: "/w0.sock", generation: () => 1, ready: () => true },
        { id: "w1", endpoint: answeringWorker, socket: "/w1.sock", generation: () => 1, ready: () => true },
    ], () => 0, () => {});
    expect(await snapshots.refreshAndList()).toEqual([row]);
    expect(await snapshots.refreshAndListWithAvailability()).toMatchObject({ unavailableWorkers: ["w0"] });
});

test("@core a stalled worker snapshot times out while answering workers remain listed", async () => {
    const host = endpoint(new Map());
    const stalledWorker = endpoint(new Map());
    const answeringWorker = endpoint(new Map());
    const row: RegisteredAgentSummary = {
        id: "answering", live: true, workspace: "/work", session_path: "/sessions/answering.jsonl",
        kind: "interactive", status: "idle",
    };
    stalledWorker.snapshot = () => new Promise(() => {});
    answeringWorker.snapshot = async () => ({
        residents: [], summaries: [row], work: [], unreadSources: [],
    });
    const snapshots = new RoutedSnapshots(host, [
        { id: "w0", endpoint: stalledWorker, socket: "/w0.sock", generation: () => 1, ready: () => true },
        { id: "w1", endpoint: answeringWorker, socket: "/w1.sock", generation: () => 1, ready: () => true },
    ], () => 0, () => {});
    const started = performance.now();
    const result = await snapshots.refreshAndListWithAvailability();
    expect(performance.now() - started).toBeLessThan(ROSTER_ENDPOINT_DEADLINE_MS + 300);
    expect(result.agents).toEqual([row]);
    expect(result.unavailableWorkers).toEqual(["w0"]);
});

test("@core a stalled snapshot refresh retains last-known rows and reports the worker unavailable", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const row: RegisteredAgentSummary = {
        id: "crow", live: true, workspace: "/work", session_path: "/sessions/crow.jsonl",
        kind: "interactive", status: "idle",
    };
    let stall = false;
    worker.snapshot = async () => {
        if (stall) return new Promise(() => {});
        return { residents: [], summaries: [row], work: [], unreadSources: [] };
    };
    const snapshots = new RoutedSnapshots(host, [{
        id: "w0", endpoint: worker, socket: "/w0.sock", generation: () => 1, ready: () => true,
    }], () => 0, () => {});

    expect(await snapshots.refreshAndList()).toEqual([row]);
    stall = true;
    const result = await snapshots.refreshAndListWithAvailability();
    expect(result.agents).toEqual([row]);
    expect(result.unavailableWorkers).toEqual(["w0"]);
});

test("@core a failed snapshot refresh returns the cached list and recovers", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const session = { id: "crow", workspace: "/work", sessionPath: "/sessions/crow.jsonl" };
    let failed = true;
    let count = 1;
    worker.snapshot = async () => {
        if (failed) throw new Error("worker snapshot unavailable");
        const summary: RegisteredAgentSummary = {
            id: session.id, live: true, workspace: session.workspace, session_path: session.sessionPath,
            kind: "interactive", status: "idle", background_commands: count,
        };
        return { residents: [session], summaries: [summary], work: [], unreadSources: [] };
    };
    const snapshots = new RoutedSnapshots(host, [{
        id: "w0", endpoint: worker, socket: "/w0.sock", generation: () => 1, ready: () => true,
    }], () => 0, () => {});

    expect(await snapshots.refreshAndList()).toEqual([]);
    failed = false;
    const cached = await snapshots.refreshAndList();
    expect(cached).toHaveLength(1);
    expect(cached[0]).toMatchObject({ id: "crow", background_commands: 1 });
    failed = true;
    const lists = await Promise.all([snapshots.refreshAndList(), snapshots.refreshAndList()]);
    expect(lists).toEqual([cached, cached]);
    failed = false;
    count = 2;
    expect((await snapshots.refreshAndList())[0]).toMatchObject({ id: "crow", background_commands: 2 });
});

test("a roster change during a trailing pass publishes the latest state", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const first = deferred();
    const second = deferred();
    let title = "initial";
    let calls = 0;
    worker.snapshot = async () => {
        calls += 1;
        const current = calls;
        const captured = title;
        if (current === 1) await first.promise;
        if (current === 2) await second.promise;
        const summary: RegisteredAgentSummary = {
            id: "crow", title: captured, live: true, workspace: "/work", session_path: "/sessions/crow.jsonl",
            kind: "interactive", status: "working",
        };
        return {
            residents: [{ id: "crow", workspace: "/work", sessionPath: "/sessions/crow.jsonl" }],
            summaries: [summary],
            work: [{ id: "crow", title: captured, workspace: "/work", session_path: "/sessions/crow.jsonl",
                kind: "interactive", status: "working", live: true, updated_at: "2026-11-09T00:00:00.000Z" }],
            unreadSources: [],
        };
    };
    const snapshots = new RoutedSnapshots(host, [{
        id: "w0", endpoint: worker, socket: "/w0.sock", generation: () => 1, ready: () => true,
    }], () => 0, () => {});
    const delivered: Array<{ roster?: string; work?: string }> = [];
    snapshots.onChanged(() => delivered.push({ roster: snapshots.list()[0]?.title, work: snapshots.workIndex().rows[0]?.title }));
    try {
        snapshots.refresh();
        const initial = snapshots.wait();
        for (let index = 0; index < 20; index += 1) {
            title = `burst-${index}`;
            snapshots.refresh();
        }
        first.resolve();
        await initial;
        expect(calls).toBe(2);
        title = "last";
        snapshots.refresh();
        const trailing = snapshots.wait();
        second.resolve();
        await trailing;
        expect(calls).toBe(3);
        expect(delivered.at(-1)).toEqual({ roster: "last", work: "last" });
        expect(snapshots.list()[0]?.title).toBe("last");
        expect(snapshots.workIndex().rows[0]?.title).toBe("last");
    } finally {
        first.resolve();
        second.resolve();
        await snapshots.wait();
    }
});

test("a delayed roster from a lost worker cannot replace its successor's snapshot", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const old = deferred();
    let generation = 1;
    let calls = 0;
    worker.snapshot = async () => {
        calls += 1;
        const current = calls;
        if (current === 1) await old.promise;
        const session = { id: current === 1 ? "old" : "new", workspace: "/work", sessionPath: `/sessions/${current}.jsonl` };
        return { residents: [session], summaries: [], work: [], unreadSources: [] };
    };
    const observed: string[] = [];
    const snapshots = new RoutedSnapshots(host, [{
        id: "w0", endpoint: worker, socket: "/w0.sock", generation: () => generation, ready: () => true,
    }], () => 0, (owner, snapshot) => {
        if (owner === "w0") observed.push(...snapshot.residents.map((session) => session.id));
    });
    snapshots.refresh();
    generation = 2;
    snapshots.refresh();
    old.resolve();
    await snapshots.wait();
    expect(observed).toEqual(["new"]);
});

test("@core worker snapshots give a process ID only to open residents", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const crow = { id: "crow", workspace: "/work", sessionPath: "/sessions/crow.jsonl" };
    const parrot = { id: "parrot", workspace: "/work", sessionPath: "/sessions/parrot.jsonl", closed: true };
    const crowSummary: RegisteredAgentSummary = {
        id: crow.id, live: true, workspace: crow.workspace, session_path: crow.sessionPath,
        kind: "interactive", status: "idle",
    };
    const parrotSummary: RegisteredAgentSummary = {
        id: parrot.id, live: false, workspace: parrot.workspace, session_path: parrot.sessionPath,
        kind: "interactive", status: "closed",
    };
    const factorySummary: RegisteredAgentSummary = {
        id: "factory", live: false, workspace: "/work", session_path: "/sessions/factory.jsonl",
        kind: "interactive", status: "completed",
    };
    let residents: RoutedSession[] = [crow, parrot];
    let summaries = [crowSummary, { ...parrotSummary, worker_pid: 222 }, factorySummary];
    let pid: number | undefined = 123;
    worker.snapshot = async () => ({ residents, summaries, work: [], unreadSources: [] });
    const snapshots = new RoutedSnapshots(host, [{
        id: "w0", endpoint: worker, socket: "/w0.sock", generation: () => 1,
        ready: () => true, pid: () => pid,
    }], () => 0, () => {});

    snapshots.refresh();
    await snapshots.wait();
    expect(snapshots.list()).toEqual([
        { ...crowSummary, worker_pid: 123 },
        factorySummary,
        parrotSummary,
    ]);
    expect(snapshots.list()[1]).not.toHaveProperty("worker_pid");
    expect(snapshots.list()[2]).not.toHaveProperty("worker_pid");
    expect(summaries[1]?.worker_pid).toBe(222);

    residents = [];
    summaries = [{ ...crowSummary, live: false, status: "completed" }, factorySummary];
    snapshots.refresh();
    await snapshots.wait();
    expect(snapshots.list().map((summary) => [summary.id, summary.worker_pid])).toEqual([
        ["crow", undefined],
        ["factory", undefined],
    ]);

    residents = [crow];
    summaries = [{ ...crowSummary, worker_pid: 456 }, { ...factorySummary, worker_pid: 789 }];
    pid = undefined;
    snapshots.refresh();
    await snapshots.wait();
    expect(snapshots.list()).toEqual([{ ...crowSummary, worker_pid: 456 }, factorySummary]);
    expect(snapshots.list()[1]).not.toHaveProperty("worker_pid");
});

test("a lost session process keeps its last roster without restoring its lease", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const session = { id: "crow", workspace: "/work", sessionPath: "/sessions/crow.jsonl" };
    const summary: RegisteredAgentSummary = {
        id: "crow", live: true, workspace: "/work", session_path: "/sessions/crow.jsonl",
        kind: "interactive", status: "working",
    };
    worker.snapshot = async () => ({ residents: [session], summaries: [summary], work: [], unreadSources: [] });
    let ready = true;
    const observed: string[] = [];
    const snapshots = new RoutedSnapshots(host, [{
        id: "w0", endpoint: worker, socket: "/w0.sock", generation: () => 1,
        ready: () => ready, pid: () => 123,
    }], () => 0, (owner) => observed.push(owner));

    snapshots.refresh();
    await snapshots.wait();
    ready = false;
    snapshots.refresh();
    await snapshots.wait();

    expect(snapshots.list()).toEqual([{ ...summary, worker_pid: 123 }]);
    expect(observed.filter((owner) => owner === "w0")).toHaveLength(1);
});

test("a lost create reply must not let another worker open the same session", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const path = `/sessions/${id}.jsonl`;
    const random = spyOn(crypto, "randomUUID").mockReturnValue(id);
    const hostSessions = new Map<string, RoutedSession>();
    const firstSessions = new Map<string, RoutedSession>();
    const secondSessions = new Map<string, RoutedSession>();
    const thirdSessions = new Map<string, RoutedSession>();
    const host = endpoint(hostSessions);
    const first = endpoint(firstSessions);
    const second = endpoint(secondSessions);
    const third = endpoint(thirdSessions);
    let firstReady = true;
    host.inspect = async (sessionPath) => ({ id, sessionPath });
    first.create = async (options) => {
        firstSessions.set(id, { id, workspace: options.workspace ?? "/work", sessionPath: path });
        firstReady = false;
        throw new Error("control connection closed before the create reply");
    };
    for (const [worker, sessions] of [[first, firstSessions], [second, secondSessions], [third, thirdSessions]] as const) {
        worker.resume = async (sessionPath) => {
            const session = { id, workspace: "/work", sessionPath };
            sessions.set(id, session);
            return session;
        };
    }
    const router = new HostRouter({
        host, worker: first, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
        workerReady: () => firstReady,
        extraWorkers: [
            { id: "w1", endpoint: second, socket: "/w1.sock", generation: () => 1, ready: () => true },
            { id: "w2", endpoint: third, socket: "/w2.sock", generation: () => 1, ready: () => true },
        ],
        keepResidentOwner: true,
    });
    try {
        expect(sessionShardIndex(id, 3)).toBe(2);
        const failure = await router.create({ workspace: "/work" }).then(() => undefined, (error: unknown) => error);
        expect(failure).toBeInstanceOf(Error);
        expect(firstSessions.has(id)).toBe(true);
        const unavailable = await router.resume(path).then(() => undefined, (error: unknown) => error);
        expect(unavailable).toMatchObject({ message: "The session process is unavailable." });
        expect([firstSessions, secondSessions, thirdSessions].filter((sessions) => sessions.has(id))).toHaveLength(1);
        firstSessions.clear();
        router.workerExited("w0");
        firstReady = true;
        await router.resume(path);
        expect([firstSessions, secondSessions, thirdSessions].filter((sessions) => sessions.has(id))).toHaveLength(1);
        expect(firstSessions.has(id)).toBe(true);
    } finally {
        random.mockRestore();
    }
});

for (const operation of ["resume", "locate", "import", "delivery"] as const) {
    test(`an uncertain ${operation} keeps the worker as owner`, async () => {
        const id = operation === "import"
            ? "00000000-0000-4000-8000-000000000001"
            : "00000000-0000-4000-8000-000000000002";
        const path = `/sessions/${id}.jsonl`;
        const random = operation === "import" ? spyOn(crypto, "randomUUID").mockReturnValue(id) : undefined;
        const host = endpoint(new Map());
        const sessions = [new Map<string, RoutedSession>(), new Map<string, RoutedSession>(), new Map<string, RoutedSession>()];
        const [first, second, third] = sessions.map(endpoint) as [SessionEndpoint, SessionEndpoint, SessionEndpoint];
        let firstReady = true;
        host.inspect = async (sessionPath) => ({ id, sessionPath });
        const loseReply = async (): Promise<never> => {
            sessions[0]!.set(id, { id, workspace: "/work", sessionPath: path });
            firstReady = false;
            throw new Error("control connection closed before the reply");
        };
        first.resume = loseReply;
        first.find = loseReply;
        first.importSession = loseReply;
        first.deliverCompletion = loseReply;
        for (const [worker, owned] of [[second, sessions[1]!], [third, sessions[2]!]] as const) {
            worker.resume = async (sessionPath) => {
                const session = { id, workspace: "/work", sessionPath };
                owned.set(id, session);
                return session;
            };
        }
        const router = new HostRouter({
            host, worker: first, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
            workerReady: () => firstReady,
            extraWorkers: [
                { id: "w1", endpoint: second, socket: "/w1.sock", generation: () => 1, ready: () => true },
                { id: "w2", endpoint: third, socket: "/w2.sock", generation: () => 1, ready: () => true },
            ],
            keepResidentOwner: true,
        });
        try {
            if (operation === "resume") await router.resume(path).catch(() => {});
            if (operation === "locate") await router.locate(id);
            if (operation === "import") await router.importSession("/source.jsonl").catch(() => {});
            if (operation === "delivery") {
                await router.deliverCompletion(id, { id: "delivery", sourceAgentId: "child", content: "The map" }).catch(() => {});
            }
            expect(sessions[0]!.has(id)).toBe(true);
            const unavailable = await router.resume(path).then(() => undefined, (error: unknown) => error);
            expect(unavailable).toMatchObject({ message: "The session process is unavailable." });
            expect(sessions.filter((owned) => owned.has(id))).toHaveLength(1);
        } finally {
            random?.mockRestore();
        }
    });
}

test("an uncertain subagent open keeps its worker as owner", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const path = `/sessions/${id}.jsonl`;
    const firstSessions = new Map<string, RoutedSession>();
    const host = endpoint(new Map());
    host.inspect = async (sessionPath) => ({ id, sessionPath });
    let firstReady = true;
    const router = new HostRouter({
        host, worker: endpoint(firstSessions), hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
        workerReady: () => firstReady,
        extraWorkers: [
            { id: "w1", endpoint: endpoint(new Map()), socket: "/w1.sock", generation: () => 1, ready: () => true },
            { id: "w2", endpoint: endpoint(new Map()), socket: "/w2.sock", generation: () => 1, ready: () => true },
        ],
        keepResidentOwner: true,
    });
    await router.beginWorkerCreate("w0", id, path, "parent");
    firstSessions.set(id, { id, workspace: "/work", sessionPath: path });
    firstReady = false;
    const unavailable = await router.resume(path).then(() => undefined, (error: unknown) => error);
    expect(unavailable).toMatchObject({ message: "The session process is unavailable." });
    expect(firstSessions.has(id)).toBe(true);
    firstSessions.clear();
    router.workerExited("w0");
});

test("closing a cross-owner tree quiesces it before ordered lifecycle events", async () => {
    const parent = { id: "parent", workspace: "/work", sessionPath: "/sessions/parent.jsonl" };
    const child = { id: "child", workspace: "/work", sessionPath: "/sessions/child.jsonl", parentId: "parent" };
    const grandchild = { id: "grandchild", workspace: "/work", sessionPath: "/sessions/grandchild.jsonl", parentId: "child" };
    const hostSessions = new Map([[parent.id, parent], [grandchild.id, grandchild]]);
    const workerSessions = new Map([[child.id, child]]);
    const host = endpoint(hostSessions);
    const worker = endpoint(workerSessions);
    const events: string[] = [];
    for (const [label, target, sessions] of [["host", host, hostSessions], ["worker", worker, workerSessions]] as const) {
        target.quiesceClose = async (ids) => {
            events.push(`quiesce ${label}`);
            return ids.map((id) => ({ id, token: id }));
        };
        target.waitClose = async () => { events.push(`wait ${label}`); };
        target.finishCloseMember = async (ticket, reason) => {
            events.push(`${reason} ${ticket.id}`);
            const session = sessions.get(ticket.id);
            sessions.delete(ticket.id);
            return session === undefined ? undefined : { id: ticket.id, sessionPath: session.sessionPath };
        };
    }
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    expect(await router.close(parent.id, "idle")).toEqual({ status: "closed", sessionRetained: true });
    expect(events.slice(0, 2)).toEqual(["quiesce host", "quiesce worker"]);
    expect(events.slice(4)).toEqual(["idle parent", "idle grandchild", "idle child"]);
});

test("blocking aborts a session that becomes resident during the block", async () => {
    const root = { id: "root", workspace: "/work", sessionPath: "/sessions/root.jsonl" };
    const late = { id: "late", workspace: "/work", sessionPath: "/sessions/late.jsonl", parentId: root.id };
    const host = endpoint(new Map([[root.id, root]]));
    const workerSessions = new Map<string, RoutedSession>();
    const worker = endpoint(workerSessions);
    const writing = deferred();
    const resume = deferred();
    let aborted = false;
    host.blockHasSession = async () => true;
    host.blockWrite = async () => {
        writing.resolve();
        await resume.promise;
        return true;
    };
    worker.blockAbort = async (ids) => {
        if (ids.includes(late.id) && workerSessions.has(late.id)) aborted = true;
    };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    const blocking = router.block({ type: "block_session", target_agent_id: root.id, session_ids: [late.id], reason: null });
    try {
        await writing.promise;
        workerSessions.set(late.id, late);
        resume.resolve();
        expect(await blocking).toEqual({ status: "blocked", sessionIds: [root.id, late.id] });
        expect(aborted).toBe(true);
    } finally {
        resume.resolve();
        await blocking.catch(() => {});
    }
});

for (const childOwner of ["host", "worker"] as const) {
    test(`blocking includes late descendants on the ${childOwner}`, async () => {
        const root = { id: "root", workspace: "/work", sessionPath: "/sessions/root.jsonl" };
        const child = { id: "late", workspace: "/work", sessionPath: "/sessions/late.jsonl", parentId: root.id };
        const grandchild = { id: "later", workspace: "/work", sessionPath: "/sessions/later.jsonl", parentId: child.id };
        const hostSessions = new Map<string, RoutedSession>([[root.id, root]]);
        const workerSessions = new Map<string, RoutedSession>();
        const host = endpoint(hostSessions);
        const worker = endpoint(workerSessions);
        const rootWritten = deferred();
        const writes: string[][] = [];
        const aborted = new Set<string>();
        host.blockHasSession = async () => true;
        host.blockWrite = async (_request, ids) => {
            writes.push([...ids]);
            if (writes.length === 1) rootWritten.resolve();
            if (ids.includes(child.id)) {
                (childOwner === "host" ? workerSessions : hostSessions).set(grandchild.id, grandchild);
            }
            return true;
        };
        for (const [target, owned] of [[host, hostSessions], [worker, workerSessions]] as const) {
            target.blockAbort = async (ids) => {
                for (const id of ids) if (owned.has(id)) aborted.add(id);
            };
        }
        const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
        expect(await router.reserveSubagentStart(root.id, 1)).toBe(true);
        const blocking = router.block({ type: "block_session", target_agent_id: root.id, session_ids: [], reason: null });
        try {
            await rootWritten.promise;
            expect(await Promise.race([blocking.then(() => "finished"), Bun.sleep(20).then(() => "waiting")])).toBe("waiting");
            (childOwner === "host" ? hostSessions : workerSessions).set(child.id, child);
            await router.releaseSubagentStart(root.id);
            expect(await blocking).toEqual({ status: "blocked", sessionIds: [root.id, child.id, grandchild.id] });
            expect(writes).toEqual([[root.id], [child.id], [grandchild.id]]);
            expect([...aborted].sort()).toEqual([root.id, child.id, grandchild.id].sort());
        } finally {
            await router.releaseSubagentStart(root.id);
            await blocking.catch(() => {});
        }
    });
}

test("trash records closed members when another owner cannot quiesce", async () => {
    const root = { id: "root", workspace: "/work", sessionPath: "/sessions/root.jsonl" };
    const child = { id: "child", workspace: "/work", sessionPath: "/sessions/child.jsonl", parentId: root.id };
    const hostSessions = new Map([[root.id, root]]);
    const host = endpoint(hostSessions);
    const worker = endpoint(new Map([[child.id, child]]));
    const recorded: string[] = [];
    for (const target of [host, worker]) {
        target.reserveTrash = async () => ({ status: "reserved", plans: [] });
    }
    host.quiesceClose = async () => [{ id: root.id, token: "root-ticket" }];
    worker.quiesceClose = async () => { throw new Error("worker unavailable"); };
    host.finishCloseMember = async () => {
        hostSessions.delete(root.id);
        return { id: root.id, sessionPath: root.sessionPath };
    };
    host.recordTrashOutcome = async (_id, closed, trashed) => {
        expect(trashed).toBe(false);
        recorded.push(...closed.map((member) => member.id));
    };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    await expect(router.trash(root.id)).rejects.toThrow("worker unavailable");
    expect(recorded).toEqual([root.id]);
    expect(hostSessions.has(root.id)).toBe(false);
});

test("work rows route to their owners without restoring sessions", async () => {
    const local = { id: "local", workspace: "/work", sessionPath: "/sessions/local.jsonl" };
    const remote = { id: "remote", workspace: "/work", sessionPath: "/sessions/remote.jsonl" };
    const host = endpoint(new Map([[local.id, local]]));
    const worker = endpoint(new Map([[remote.id, remote]]));
    const calls: string[] = [];
    host.workRows = async (ids) => { calls.push(`host:${ids.join(",")}`); return { local: { turn_started_at: 1 } }; };
    worker.workRows = async (ids) => { calls.push(`worker:${ids.join(",")}`); return { remote: { last_tool: { name: "read", at: 2 } }, parked: {} }; };
    host.find = worker.find = async () => { throw new Error("must not restore"); };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    expect(await router.workRows(["local", "remote", "parked", "unknown"])).toEqual({
        local: { turn_started_at: 1 }, remote: { last_tool: { name: "read", at: 2 } }, parked: {},
    });
    expect(calls).toEqual(["host:local", "worker:remote,parked,unknown"]);
});

test("work row routing scans residents at most once per owner for a batch", async () => {
    const sessions = Array.from({ length: 100 }, (_, index) => ({
        id: `session-${index}`, workspace: "/work", sessionPath: `/sessions/${index}.jsonl`,
    }));
    const hostSessions = new Map(sessions.slice(0, 50).map((session) => [session.id, session]));
    const workerSessions = new Map(sessions.slice(50).map((session) => [session.id, session]));
    const host = endpoint(hostSessions);
    const worker = endpoint(workerSessions);
    const scans: string[] = [];
    host.residents = async () => { scans.push("host"); return [...hostSessions.values()]; };
    worker.residents = async () => { scans.push("worker"); return [...workerSessions.values()]; };
    host.list = async () => { throw new Error("resident rows must not scan stored sessions"); };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    await router.workRows(sessions.map((session) => session.id));
    expect(scans).toEqual(["host", "worker"]);
});

test("work row routing uses known owners without scanning residents", async () => {
    const session = { id: "remote", workspace: "/work", sessionPath: "/sessions/remote.jsonl" };
    const host = endpoint(new Map());
    const worker = endpoint(new Map([[session.id, session]]));
    host.residents = worker.residents = async () => { throw new Error("must not rescan residents"); };
    host.list = async () => { throw new Error("must not scan stored sessions"); };
    worker.workRows = async () => ({ remote: { branch: "main" } });
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test", keepResidentOwner: true });
    router.observe("w0", [session]);
    expect(await router.workRows([session.id])).toEqual({ remote: { branch: "main" } });
});

test("session facts for stored sessions go to the worker", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const seen: string[] = [];
    host.facts = async (rows) => { seen.push(...rows.map((row) => `host:${row.id}`)); return rows; };
    worker.facts = async (rows) => { seen.push(...rows.map((row) => `worker:${row.id}`)); return rows; };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    const stored: RegisteredAgentSummary = {
        id: "stored", live: false, workspace: "/work", session_path: "/sessions/stored.jsonl", kind: "interactive", status: "closed",
    };
    expect(await router.facts([stored], [])).toEqual([stored]);
    expect(seen).toEqual(["worker:stored"]);
});

test("a stored parent completion waits for crash repair", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-delivery-reservation-"));
    const path = join(root, "parent.jsonl");
    const reservations: RestoringSessions = new Map();
    const entered = deferred();
    const release = deferred();
    let scanning: Promise<void> | undefined;
    let sending: Promise<unknown> | undefined;
    try {
        const store = await SessionStore.create(path, { sessionId: "parent", cwd: root });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "Inspect the map" }] }, { turnStart: true });
        const stored: RegisteredAgentSummary = {
            id: "parent", live: false, workspace: root, session_path: path, kind: "interactive", status: "closed",
        };
        const host = endpoint(new Map());
        const worker = endpoint(new Map());
        worker.list = async () => [stored];
        let delivered = false;
        worker.deliverCompletion = async (_id, delivery, parentPath) => {
            delivered = true;
            expect(parentPath).toBe(path);
            return await (await SessionStore.open(path)).recordDelivery(delivery) ? "recorded" : "duplicate";
        };
        const router = new HostRouter({
            host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
            reserveDelivery: (_id, run) => withSessionReservation(path, reservations, run),
        });
        scanning = withSessionReservation(path, reservations, async () => {
            entered.resolve();
            await release.promise;
            await openSessionForRecovery(path);
        });
        await entered.promise;
        const delivery = { id: "completion:child", sourceAgentId: "child", content: "Found the map" };
        sending = router.deliverCompletion("parent", delivery);
        await Bun.sleep(20);
        expect(delivered).toBe(false);
        release.resolve();
        expect(await sending).toBe("recorded");
        await scanning;
        expect((await readSessionTurnState(path)).turnOpen).toBe(false);
        const repaired = await SessionStore.open(path);
        expect(repaired.projectedHarnessMessages()).toEqual([
            {
                afterMessage: 1,
                id: "harness:0",
                text: CRASH_CUT_MESSAGE,
                tone: "soft",
                stopCause: "host_stopped_unexpectedly",
            },
        ]);
        expect(repaired.pendingDeliveries()).toContainEqual(expect.objectContaining(delivery));
        expect(await router.deliverCompletion("parent", delivery)).toBe("duplicate");
    } finally {
        release.resolve();
        await Promise.allSettled([scanning, sending].filter((promise) => promise !== undefined));
        await rm(root, { recursive: true, force: true });
    }
}, 10_000);

test("a move waits for an ongoing write and for the old host to release", async () => {
    const session = { id: "one", workspace: "/work", sessionPath: "/sessions/one.jsonl" };
    const hostSessions = new Map([[session.id, session]]);
    const workerSessions = new Map<string, RoutedSession>();
    const write = deferred();
    const writeStarted = deferred();
    const release = deferred();
    const releaseStarted = deferred();
    const events: string[] = [];
    const host = endpoint(hostSessions);
    const worker = endpoint(workerSessions);
    host.rename = async () => {
        events.push("write started");
        writeStarted.resolve();
        await write.promise;
        events.push("write finished");
        return { status: "renamed", name: "map" };
    };
    host.release = async (id) => {
        events.push("release started");
        releaseStarted.resolve();
        await release.promise;
        hostSessions.delete(id);
        events.push("release finished");
        return [id];
    };
    worker.resume = async () => {
        expect(hostSessions.has(session.id)).toBe(false);
        events.push("worker opened");
        workerSessions.set(session.id, session);
        return session;
    };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
    });
    const rename = router.rename(session.id, "map");
    await writeStarted.promise;
    const move = router.resume(session.sessionPath);
    await Bun.sleep(0);
    expect(events).toEqual(["write started"]);
    write.resolve();
    await releaseStarted.promise;
    expect(events).toEqual(["write started", "write finished", "release started"]);
    release.resolve();
    expect(await rename).toEqual({ status: "renamed", name: "map" });
    expect(await move).toEqual(session);
    expect(events).toEqual(["write started", "write finished", "release started", "release finished", "worker opened"]);
});

test("a failed release leaves the old owner available for a retry", async () => {
    const session = { id: "one", workspace: "/work", sessionPath: "/sessions/one.jsonl" };
    const host = endpoint(new Map([[session.id, session]]));
    const worker = endpoint(new Map());
    host.release = async () => { throw new Error("busy"); };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
    });
    await expect(router.resume(session.sessionPath)).rejects.toThrow("busy");
    expect(await router.locate(session.id)).toMatchObject({ type: "agent_location", socket_path: "/host.sock" });
});

test("a tree move reserves every member and preserves transfer resumes", async () => {
    const parent = { id: "one", workspace: "/work", sessionPath: "/sessions/one.jsonl" };
    const child = { id: "child", workspace: "/work", sessionPath: "/sessions/child.jsonl" };
    const hostSessions = new Map([[parent.id, parent], [child.id, child]]);
    const workerSessions = new Map<string, RoutedSession>();
    const host = endpoint(hostSessions);
    const worker = endpoint(workerSessions);
    const inspect = async (path: string) => ({ id: path === child.sessionPath ? child.id : parent.id, sessionPath: path });
    host.inspect = inspect;
    worker.inspect = inspect;
    host.tree = async () => [parent.id, child.id];
    host.release = async () => {
        hostSessions.clear();
        return [parent.id, child.id];
    };
    const resumed: Array<{ path: string; options?: SessionResumeOptions }> = [];
    worker.resume = async (path, options) => {
        resumed.push({ path, options });
        const session = path === child.sessionPath ? child : parent;
        workerSessions.set(session.id, session);
        return session;
    };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
    });

    await expect(router.resume(parent.sessionPath, new Set([parent.sessionPath])))
        .rejects.toBeInstanceOf(SessionTransferReservationsChanged);
    expect([...hostSessions.keys()]).toEqual([parent.id, child.id]);
    expect(resumed).toEqual([]);
    expect(await router.resume(parent.sessionPath, new Set([parent.sessionPath, child.sessionPath]))).toEqual(parent);
    expect(resumed).toEqual([
        { path: parent.sessionPath, options: { reserved: true, ownershipTransfer: true } },
        { path: child.sessionPath, options: { reserved: true, ownershipTransfer: true } },
    ]);
});

test("a branch in progress keeps its source on the current host", async () => {
    const session = { id: "one", workspace: "/work", sessionPath: "/sessions/one.jsonl" };
    const hostSessions = new Map([[session.id, session]]);
    const workerSessions = new Map<string, RoutedSession>();
    const host = endpoint(hostSessions);
    const worker = endpoint(workerSessions);
    host.release = async (id) => { hostSessions.delete(id); return [id]; };
    worker.resume = async () => { workerSessions.set(session.id, session); return session; };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
    });
    expect(await router.beginBranch("host", session.id)).toBe(true);
    expect(await router.resume(session.sessionPath)).toEqual(session);
    expect(hostSessions.has(session.id)).toBe(true);
    expect(workerSessions.has(session.id)).toBe(false);
    router.endBranch(session.id);
    expect(await router.resume(session.sessionPath)).toEqual(session);
});

test("an in-flight extension request leaves other sessions available and prevents a move", async () => {
    const session = { id: "one", workspace: "/work", sessionPath: "/sessions/one.jsonl" };
    const other = { id: "two", workspace: "/work", sessionPath: "/sessions/two.jsonl" };
    const hostSessions = new Map([[session.id, session], [other.id, other]]);
    const workerSessions = new Map<string, RoutedSession>();
    const host = endpoint(hostSessions);
    const worker = endpoint(workerSessions);
    const started = deferred();
    let ownerSawAbort = false;
    host.askSession = async (_call, signal) => {
        started.resolve();
        await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => { ownerSawAbort = true; resolve(); }, { once: true });
        });
        signal.throwIfAborted();
        throw new Error("unreachable");
    };
    host.release = async (id) => { hostSessions.delete(id); return [id]; };
    worker.resume = async () => { workerSessions.set(session.id, session); return session; };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
    });
    const controller = new AbortController();
    const pending = router.askSession({ sessionId: session.id, question: "Where is the map?" }, controller.signal);
    await started.promise;
    try {
        const location = await Promise.race([
            router.locate(other.id),
            Bun.sleep(1_000).then(() => undefined),
        ]);
        expect(location).toMatchObject({ type: "agent_location", socket_path: "/host.sock" });
        expect(await router.resume(session.sessionPath)).toEqual(session);
        expect(hostSessions.has(session.id)).toBe(true);
        expect(workerSessions.has(session.id)).toBe(false);
    } finally {
        controller.abort();
    }
    await expect(pending).rejects.toThrow();
    expect(ownerSawAbort).toBe(true);
    expect(await router.resume(session.sessionPath)).toEqual(session);
});

test("@core a show request runs on the process that owns the session", async () => {
    const onHost = { id: "deck", workspace: "/work", sessionPath: "/sessions/deck.jsonl" };
    const onWorker = { id: "hold", workspace: "/work", sessionPath: "/sessions/hold.jsonl" };
    const host = endpoint(new Map([[onHost.id, onHost]]));
    const worker = endpoint(new Map([[onWorker.id, onWorker]]));
    const calls: string[] = [];
    host.showInSession = async (id, target) => {
        calls.push(`host:${id}:${target}`);
        return { window: 1, terminal: 0, terminalCannot: 0 };
    };
    worker.showInSession = async (id, target) => {
        calls.push(`worker:${id}:${target}`);
        return { window: 0, terminal: 1, terminalCannot: 0 };
    };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    expect(await router.showInSession(onHost.id, "dialog.themes")).toEqual({ window: 1, terminal: 0, terminalCannot: 0 });
    expect(await router.showInSession(onWorker.id, "settings.providers")).toEqual({ window: 0, terminal: 1, terminalCannot: 0 });
    expect(calls).toEqual(["host:deck:dialog.themes", "worker:hold:settings.providers"]);
});

test("a closed session is not reopened on another owner until its write completes", async () => {
    const session = { id: "one", workspace: "/work", sessionPath: "/sessions/one.jsonl" };
    const other = { id: "two", workspace: "/work", sessionPath: "/sessions/two.jsonl" };
    const hostSessions = new Map([[session.id, session], [other.id, other]]);
    const workerSessions = new Map<string, RoutedSession>();
    const host = endpoint(hostSessions);
    const worker = endpoint(workerSessions);
    const started = deferred();
    const release = deferred();
    let reopened = false;
    host.setSessionTitle = async () => {
        started.resolve();
        await release.promise;
        return "set";
    };
    worker.find = async (id) => {
        reopened = true;
        workerSessions.set(id, session);
        return session;
    };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    const write = router.setSessionTitle(session.id, "Crow map");
    await started.promise;
    hostSessions.delete(session.id);
    const location = router.locate(session.id);
    try {
        expect(await Promise.race([location.then(() => "finished"), Bun.sleep(30).then(() => "waiting")])).toBe("waiting");
        expect(reopened).toBe(false);
        expect(await router.locate(other.id)).toMatchObject({ type: "agent_location", worker_id: "host" });
    } finally {
        release.resolve();
    }
    expect(await write).toBe("set");
    expect(await location).toMatchObject({ type: "agent_location", worker_id: "w0" });
    expect(reopened).toBe(true);
});

test("peer delivery can finish if its sender closes during delivery", async () => {
    const sender = { id: "sender", workspace: "/work", sessionPath: "/sessions/sender.jsonl" };
    const recipient = { id: "recipient", workspace: "/work", sessionPath: "/sessions/recipient.jsonl" };
    const hostSessions = new Map([[sender.id, sender]]);
    const host = endpoint(hostSessions);
    const worker = endpoint(new Map([[recipient.id, recipient]]));
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    worker.peerSend = async () => {
        hostSessions.delete(sender.id);
        expect(await router.peerLabel(sender.id)).toBeUndefined();
        return { kind: "output", output: "delivered", isError: false };
    };
    const delivery = router.peerSend(
        { id: sender.id, workspace: sender.workspace, label: "Crow", hop: 0, readThrough: 0 },
        { type: "agent_send", to: recipient.id, text: "Map found." },
    );
    expect(await Promise.race([delivery, Bun.sleep(1_000).then(() => undefined)]))
        .toMatchObject({ output: "delivered", isError: false });
});

test("@core pool peer roster merges bounded worker rows without exposing details", async () => {
    const resident = { id: "resident", workspace: "/work", sessionPath: "/sessions/resident.jsonl" };
    const host = endpoint(new Map());
    const worker = endpoint(new Map([[resident.id, resident]]));
    const parked = (id: string, day: number) => ({
        participant_id: id, status: "parked", live: false, name: id,
        last_activity: `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`, session_path: "/private",
    });
    host.peerRoster = async (_id, _workspace, details) => {
        expect(details).toBe(true);
        return [parked("resident", 23), parked("duplicate", 1), ...Array.from({ length: 19 }, (_, i) => parked(`old-${i}`, 2))];
    };
    worker.peerRoster = async () => [
        { participant_id: "resident", status: "idle", live: true, last_activity: "2026-11-01", session_path: "/private" },
        parked("duplicate", 22), ...Array.from({ length: 19 }, (_, i) => parked(`new-${i}`, 20)),
    ];
    host.list = worker.list = async () => { throw new Error("whole-index list"); };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    const rows = await router.peerRoster("caller", "/work", false);
    expect(rows).toHaveLength(21);
    expect(rows[0]).toEqual({ participant_id: "resident", status: "idle", live: true });
    expect(rows[1]).toEqual({ participant_id: "duplicate", name: "duplicate", status: "parked", live: false });
    expect(rows.slice(2).every((row) => String(row.participant_id).startsWith("new-"))).toBe(true);
    expect(rows.every((row) => !("last_activity" in row) && !("session_path" in row))).toBe(true);
});

test("@core resident peer delivery does not scan stored indexes", async () => {
    const recipient = { id: "recipient", workspace: "/work", sessionPath: "/sessions/recipient.jsonl" };
    const host = endpoint(new Map());
    const worker = endpoint(new Map([[recipient.id, recipient]]));
    host.list = worker.list = async () => { throw new Error("whole-index list"); };
    worker.peerSend = async () => ({ kind: "output", output: "delivered", isError: false });
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    expect(await router.peerSend(
        { id: "sender", workspace: "/work", label: "Crow", hop: 0, readThrough: 0 },
        { type: "agent_send", to: recipient.id, text: "Map found." },
    )).toMatchObject({ output: "delivered" });
});

test("@core child reads route their complete bounded request to the owning worker", async () => {
    const parent = { id: "parent", workspace: "/work", sessionPath: "/sessions/parent.jsonl" };
    const child = { id: "child", workspace: "/work", sessionPath: "/sessions/child.jsonl", parentId: parent.id };
    const host = endpoint(new Map([[parent.id, parent]]));
    const worker = endpoint(new Map([[child.id, child]]));
    host.readSubagent = async () => { throw new Error("wrong owner"); };
    const effect = {
        type: "read_subagent" as const, subagentId: child.id,
        requestId: "request-1", requestOffset: 16384, requestsOffset: 40, limit: 7,
    };
    worker.readSubagent = async (callerId, received) => {
        expect(callerId).toBe(parent.id);
        expect(received).toEqual(effect);
        return { kind: "output", isError: false, output: JSON.stringify({ text: "next", nextOffset: null }) };
    };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    expect(await router.readSubagent(parent.id, effect)).toEqual({
        kind: "output", isError: false, output: JSON.stringify({ text: "next", nextOffset: null }),
    });
});

test("child interrupts route to the resident owner", async () => {
    const parent = { id: "parent", workspace: "/work", sessionPath: "/sessions/parent.jsonl" };
    const child = { id: "child", workspace: "/work", sessionPath: "/sessions/child.jsonl", parentId: parent.id };
    const host = endpoint(new Map([[parent.id, parent]]));
    const worker = endpoint(new Map([[child.id, child]]));
    const effect = { type: "interrupt_subagent" as const, subagentId: child.id };
    worker.interruptSubagent = async (caller, received) => {
        expect(caller).toBe(parent.id);
        expect(received).toEqual(effect);
        return { kind: "output", isError: false, output: JSON.stringify({ status: "interrupted" }) };
    };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    expect(await router.interruptSubagent(parent.id, effect)).toMatchObject({ output: JSON.stringify({ status: "interrupted" }) });
});

test("closing a child that disappears during the request returns not found", async () => {
    const parent = { id: "parent", workspace: "/work", sessionPath: "/sessions/parent.jsonl" };
    const child = { id: "child", workspace: "/work", sessionPath: "/sessions/child.jsonl", parentId: parent.id };
    const host = endpoint(new Map([[parent.id, parent]]));
    const workerSessions = new Map([[child.id, child]]);
    const worker = endpoint(workerSessions);
    worker.suppressCompletion = async (_id, suppress) => { if (suppress) workerSessions.delete(child.id); };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    expect(await Promise.race([router.closeSubagent(parent.id, child.id), Bun.sleep(1_000).then(() => undefined)]))
        .toEqual({ status: "not_found" });
});

test("a duplicate resident session is rejected", async () => {
    const session = { id: "one", workspace: "/work", sessionPath: "/sessions/one.jsonl" };
    const host = endpoint(new Map([[session.id, session]]));
    const worker = endpoint(new Map([[session.id, session]]));
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
    });
    await expect(router.resume(session.sessionPath)).rejects.toThrow("both hosts");
    expect(await router.locate(session.id)).toMatchObject({
        type: "agent_location_failed", reason: "worker_unavailable",
    });
});

test("@core an attach to an open session does not wait for another session to open", async () => {
    const opened = deferred();
    const started = deferred();
    const sessions = new Map<string, RoutedSession>([["open", { id: "open", workspace: "/work", sessionPath: "/open" }]]);
    const worker = endpoint(sessions);
    worker.resume = async (path) => {
        started.resolve();
        await opened.promise;
        const session = { id: "one", workspace: "/work", sessionPath: path };
        sessions.set("one", session);
        return session;
    };
    const router = new HostRouter({
        host: endpoint(new Map()), worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test", keepResidentOwner: true,
    });
    router.observe("w0", [...sessions.values()]);
    const opening = router.resume("/one");
    await started.promise;

    const waiting = Symbol("waiting");
    const soon = <T>(route: Promise<T>) => Promise.race([route, Bun.sleep(20).then(() => waiting)]);
    const own = router.socketFor("host", "one");
    expect(await soon(router.socketFor("host", "open"))).toBe("/w0.sock");
    expect(await soon(router.socketFor("w0", "open"))).toBeUndefined();
    expect(await soon(own)).toBe(waiting);

    opened.resolve();
    expect((await opening).id).toBe("one");
    expect(await own).toBe("/w0.sock");
});

test("an attach to a session being moved is refused, not sent to its process", async () => {
    const moved = deferred();
    const started = deferred();
    const sessions = new Map<string, RoutedSession>([["open", { id: "open", workspace: "/work", sessionPath: "/open" }]]);
    const worker = endpoint(sessions);
    worker.move = async () => {
        started.resolve();
        await moved.promise;
        return { status: "not_found" };
    };
    const router = new HostRouter({
        host: endpoint(new Map()), worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test", keepResidentOwner: true,
    });
    router.observe("w0", [...sessions.values()]);
    const moving = router.move("open", { workspace: "/next" });
    await started.promise;
    expect(router.isSettledOn("w0", "open")).toBe(false);
    await expect(router.socketFor("host", "open")).rejects.toThrow("being moved");

    moved.resolve();
    await moving;
    expect(router.isSettledOn("w0", "open")).toBe(true);
    expect(await router.socketFor("host", "open")).toBe("/w0.sock");
});

test("a slow search does not block session location", async () => {
    const session = { id: "one", workspace: "/work", sessionPath: "/sessions/one.jsonl" };
    const host = endpoint(new Map([[session.id, session]]));
    const worker = endpoint(new Map());
    const started = deferred();
    const release = deferred();
    worker.searchShard = async () => {
        started.resolve();
        await release.promise;
        return { results: [], truncated: false };
    };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
    });
    const search = router.search({ query: "map" });
    await started.promise;
    try {
        const location = await Promise.race([
            router.locate(session.id),
            Bun.sleep(1_000).then(() => undefined),
        ]);
        expect(location).toMatchObject({ type: "agent_location", socket_path: "/host.sock" });
    } finally {
        release.resolve();
        await search;
    }
});

test("a search fails when either owner cannot answer", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    worker.searchShard = async () => { throw new Error("worker unavailable"); };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
    });
    const error = await router.search({ query: "map" }).then(() => undefined, (failure: Error) => failure.message);
    expect(error).toBe("worker unavailable");
});

test("@core a slow worker times out without hiding the host roster", async () => {
    const host = endpoint(new Map());
    const worker = endpoint(new Map());
    const row: RegisteredAgentSummary = {
        id: "responsive", live: true, workspace: "/work", session_path: "/sessions/responsive.jsonl",
        kind: "interactive", status: "idle",
    };
    host.list = async () => [row];
    worker.list = () => new Promise<RegisteredAgentSummary[]>(() => {});
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test",
    });
    const started = performance.now();
    const result = await router.listWithAvailability();
    expect(performance.now() - started).toBeLessThan(ROSTER_ENDPOINT_DEADLINE_MS + 300);
    expect(result.agents.map((agent) => agent.id)).toEqual(["responsive"]);
    expect(result.unavailableWorkers).toEqual(["w0"]);
});

test("@core an idle session route propagates turn-message rejection without starting a turn", async () => {
    const session = { id: "idle-session", workspace: "/work", sessionPath: "/sessions/idle.jsonl" };
    const host = endpoint(new Map([[session.id, session]]));
    let offers = 0;
    host.offerWrapUp = async () => { offers += 1; return false; };
    const router = new HostRouter({ host, worker: endpoint(new Map()), hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });

    expect(await router.offerWrapUp(session.id, "Finish", "Asked to wrap up.")).toBe(false);
    expect(offers).toBe(1);
});

test("wrap-up messages route to the owning host or worker endpoint", async () => {
    const hostSession = { id: "host-session", workspace: "/work", sessionPath: "/sessions/host.jsonl" };
    const workerSession = { id: "worker-session", workspace: "/work", sessionPath: "/sessions/worker.jsonl" };
    const host = endpoint(new Map([[hostSession.id, hostSession]]));
    const worker = endpoint(new Map([[workerSession.id, workerSession]]));
    const delivered: Array<[string, string, string, string]> = [];
    host.offerWrapUp = async (id, text, transcript) => { delivered.push(["host", id, text, transcript]); return true; };
    worker.offerWrapUp = async (id, text, transcript) => { delivered.push(["worker", id, text, transcript]); return true; };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });

    expect(await router.offerWrapUp(hostSession.id, "Finish", "Asked to wrap up.")).toBe(true);
    expect(await router.offerWrapUp(workerSession.id, "Finish", "Asked to wrap up.")).toBe(true);
    expect(delivered).toEqual([
        ["host", hostSession.id, "Finish", "Asked to wrap up."],
        ["worker", workerSession.id, "Finish", "Asked to wrap up."],
    ]);
});

test("@core interrupting messages route to each owner without falling back to ordinary offers", async () => {
    const local = { id: "local", workspace: "/work", sessionPath: "/sessions/local.jsonl" };
    const remote = { id: "remote", workspace: "/work", sessionPath: "/sessions/remote.jsonl" };
    const host = endpoint(new Map([[local.id, local]]));
    const worker = endpoint(new Map([[remote.id, remote]]));
    const deliveries: Array<[string, string, number]> = [];
    let ordinaryOffers = 0;
    host.offerWrapUp = async () => { ordinaryOffers += 1; return true; };
    worker.offerWrapUp = async () => { ordinaryOffers += 1; return true; };
    host.interruptWrapUp = async (id, _text, _transcript, deadline) => { deliveries.push(["host", id, deadline]); return true; };
    worker.interruptWrapUp = async (id, _text, _transcript, deadline) => { deliveries.push(["worker", id, deadline]); return false; };
    const router = new HostRouter({ host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    expect(await router.interruptWrapUp(local.id, "Close", "Interrupted", 123)).toBe(true);
    expect(await router.interruptWrapUp(remote.id, "Close", "Interrupted", 123)).toBe(false);
    expect(deliveries).toEqual([["host", local.id, 123], ["worker", remote.id, 123]]);
    expect(ordinaryOffers).toBe(0);
});

test("the roster prefers each owner and omits stale copies", () => {
    const row = (id: string, live: boolean): RegisteredAgentSummary => ({
        id, live, workspace: "/work", session_path: `/sessions/${id}.jsonl`, kind: "interactive", status: "idle",
    });
    const merged = mergeRoster(
        [row("host", true), row("worker", false), row("trashed", false)],
        [row("host", false), row("worker", true)],
        (id) => id === "host" ? "host" : "w0",
    );
    expect(merged.map((item) => [item.id, item.live])).toEqual([["host", true], ["worker", true]]);
});

test("@core folder grant requests route each session to its owner", async () => {
    const hostSessions = new Map([["coordinator", {
        id: "coordinator", workspace: "/work", sessionPath: "/sessions/coordinator.jsonl",
    }]]);
    const workerSessions = new Map([["thread", {
        id: "thread", workspace: "/work", sessionPath: "/sessions/thread.jsonl",
    }]]);
    const host = endpoint(hostSessions);
    const worker = endpoint(workerSessions);
    const calls: string[] = [];
    host.appendFolderGrants = async (id, folders) => { calls.push(`host:grant:${id}:${folders.join(",")}`); };
    worker.appendFolderGrants = async (id, folders) => { calls.push(`worker:grant:${id}:${folders.join(",")}`); };
    host.revokeFolderGrant = async (id, folder) => { calls.push(`host:revoke:${id}:${folder}`); return 2; };
    worker.revokeFolderGrant = async (id, folder) => { calls.push(`worker:revoke:${id}:${folder}`); return 3; };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test", keepResidentOwner: true,
    });
    router.observe("host", [...hostSessions.values()]);
    router.observe("w0", [...workerSessions.values()]);

    await router.appendFolderGrants("thread", ["/work/one", "/work/two"]);
    await router.appendFolderGrants("coordinator", ["/work"]);
    expect(await router.revokeFolderGrant("thread", "/work/one")).toBe(3);
    expect(await router.revokeFolderGrant("coordinator", "/work")).toBe(2);
    expect(calls).toEqual([
        "worker:grant:thread:/work/one,/work/two",
        "host:grant:coordinator:/work",
        "worker:revoke:thread:/work/one",
        "host:revoke:coordinator:/work",
    ]);
});

test("project context requests route each session to its owner", async () => {
    const hostSessions = new Map([["coordinator", {
        id: "coordinator", workspace: "/work", sessionPath: "/sessions/coordinator.jsonl",
    }]]);
    const workerSessions = new Map([["thread", {
        id: "thread", workspace: "/work", sessionPath: "/sessions/thread.jsonl",
    }]]);
    const host = endpoint(hostSessions);
    const worker = endpoint(workerSessions);
    const calls: string[] = [];
    host.branchSyncDelta = async (id, cursor, request) => {
        calls.push(`host:page:${id}:${cursor}:${request?.project.title}`);
        return { status: "unchanged" };
    };
    worker.branchSyncDelta = async (id, cursor, request) => {
        calls.push(`worker:page:${id}:${cursor}:${request?.project.title}`);
        return { status: "unchanged" };
    };
    host.applyBranchSync = async (id) => {
        calls.push(`host:apply:${id}`);
        return { status: "synced", turns: 1 };
    };
    worker.applyBranchSync = async (id) => {
        calls.push(`worker:apply:${id}`);
        return { status: "synced", turns: 1 };
    };
    const router = new HostRouter({
        host, worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test", keepResidentOwner: true,
    });
    router.observe("host", [...hostSessions.values()]);
    router.observe("w0", [...workerSessions.values()]);

    const request = { project: { title: "Project" } };
    expect(await router.projectContextPage("thread", null, request)).toEqual({ status: "unchanged" });
    expect(await router.projectContextPage("coordinator", null, request)).toEqual({ status: "unchanged" });
    expect(await router.applyProjectContext("coordinator", {
        status: "ready", cursor: null, nextCursor: "next", turns: 1, messages: [], attachments: [],
        project: { title: "Project" },
    }, request)).toEqual({ status: "synced", turns: 1 });
    expect(calls).toEqual([
        "worker:page:thread:null:Project",
        "host:page:coordinator:null:Project",
        "host:apply:coordinator",
    ]);
});

function registryWorker(root: string, mints: string[] = []): { endpoint: SessionEndpoint; registry: AgentRegistry } {
    const registry = new AgentRegistry({
        createAdapter: () => new FauxAdapter([]),
        model: "faux/test",
        approvalMode: "auto",
        sessionPathForId: (id) => join(root, `${id}.jsonl`),
        sessionIdentity: {
            mint: ({ taken }) => {
                const name = mintAgentName(taken);
                return { name, key: agentNameKey(name)! };
            },
            nickname: () => mintAgentNickname(),
            keyOf: agentNameKey,
        },
    });
    const worker = endpoint(new Map());
    worker.mintSessionId = async () => mints.shift() ?? registry.mintSessionId();
    worker.residents = async () => [];
    worker.create = async (options) => {
        const agent = await registry.create(options);
        return { id: agent.id, workspace: options.workspace ?? root, sessionPath: join(root, `${agent.id}.jsonl`) };
    };
    return { endpoint: worker, registry };
}

test("a routed create gets a host-minted id that is also the session name", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-routed-id-"));
    const { endpoint: worker, registry } = registryWorker(root);
    const router = new HostRouter({ host: endpoint(new Map()), worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    try {
        const session = await router.create({ workspace: root });
        expect(session.id).toMatch(/^[a-z]+-[a-z]+-[0-9a-f]{16}$/);
        expect(registry.arcNameOf(session.id)).toBe(session.id);
        expect(registry.hostMintedIds.size).toBe(0);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("an id the router rejects leaves no reservation and the next minted id is used", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-routed-id-"));
    const taken = "sable-delta-0123456789abcdef";
    const hostSessions = new Map<string, RoutedSession>([[taken, { id: taken, workspace: root, sessionPath: join(root, "x.jsonl") }]]);
    const { endpoint: worker, registry } = registryWorker(root, [taken]);
    const router = new HostRouter({ host: endpoint(hostSessions), worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    try {
        const first = await router.create({ workspace: root });
        expect(first.id).not.toBe(taken);
        expect(registry.hostMintedIds.size).toBe(0);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("a create that fails leaves no reservation in the worker", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-routed-id-"));
    const { endpoint: worker, registry } = registryWorker(root);
    const router = new HostRouter({ host: endpoint(new Map()), worker, hostSocket: "/host.sock", workerSocket: "/w0.sock", buildId: "test" });
    try {
        const failure = await router.create({ workspace: join(root, "missing") }).then(() => undefined, (error: unknown) => error);
        expect(failure).toBeInstanceOf(Error);
        expect(registry.hostMintedIds.size).toBe(0);
        expect(registry.startingIds.size).toBe(0);
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core supervisor calls reach the owning host through the pool, and it refuses anyone else", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-pool-supervisor-"));
    const directory = await realpath(root);
    const inbox = Inbox.open(join(root, "inbox.db"));
    const registry = new AgentRegistry({
        createAdapter: () => new FauxAdapter([]),
        model: "faux/test",
        approvalMode: "auto",
        inboxDelivery: new InboxDeliveryCoordinator(new ConsumerRegistry(inbox, "node-a"), {
            admission: new InboxAdmissionPolicy({ user: [], userConfigPath: join(root, "user-config.json") }),
        }),
        includedExtensions: () => [{ id: "vera.activmem", path: directory, core: false }],
    });
    try {
        await registry.create({ id: "owned", workspace: root, sessionPath: join(root, "owned.jsonl") });
        const session = { id: "owned", workspace: root, sessionPath: join(root, "owned.jsonl") };
        const owner = endpoint(new Map([[session.id, session]]));
        const services = createExtensionHostServices({ registry, showHub: createSessionShowHub() });
        owner.sendToSession = services.sendToSession;
        owner.stopSession = services.stopSession;
        const signal = new AbortController().signal;
        const wire = (value: unknown): unknown[] => JSON.parse(JSON.stringify(value)) as unknown[];
        const router = new HostRouter({
            host: endpoint(new Map()),
            worker: remoteSessionEndpoint({
                request: (method: string, args: unknown[]) =>
                    serveSessionEndpoint(owner, method.slice("session.".length), wire(args), signal),
            } as unknown as ControlPeer),
            hostSocket: "/host.sock",
            workerSocket: "/w0.sock",
            buildId: "test",
        });
        const caller = remoteRouter({
            request: (method: string, args: unknown[]) =>
                serveRoutedMethod(router, "router", method.slice("router.".length), wire(args), signal),
        } as unknown as Parameters<typeof remoteRouter>[0]);
        const supervisor = { extensionId: "vera.activmem", directory };
        const impostor = { extensionId: "vera.activmem", directory: join(directory, "elsewhere") };

        expect(await caller.stopSession(supervisor, "owned", "enough")).toBe("idle");
        await expect(caller.stopSession(impostor, "owned", "enough")).rejects.toThrow("may not stop a session");
        await expect(caller.sendToSession(impostor.extensionId, "owned", "now", { directory: impostor.directory, atNextStep: true }))
            .rejects.toThrow("may not send at the next step");
        expect(await caller.sendToSession(impostor.extensionId, "owned", "later", { atNextStep: false })).toBe("queued");
        expect(await caller.sendToSession(supervisor.extensionId, "owned", "now", { directory, atNextStep: true })).toBe("queued");
    } finally {
        await registry.close();
        inbox.close();
        await rm(root, { recursive: true, force: true });
    }
});
