import { expect, test } from "bun:test";

import { workBuckets, finishedDetail, runningDetail, waitingDetail } from "../../clients/ui/src/pages/workBuckets.ts";
import { statusPhrase, workspaceStats } from "../../clients/ui/src/pages/WorkspacePage.tsx";
import {
    FINISHED_LIMIT,
    FINISHED_WINDOW_MS,
    FinishedSessions,
} from "../../clients/ui/src/state/finished.ts";
import type { SessionRow, SessionStatus } from "../../clients/ui/src/protocol/sessions.ts";

const MINUTE = 60_000;
const T0 = 1_000_000_000_000;

function row(id: string, status: SessionStatus, extra: Partial<SessionRow> = {}): SessionRow {
    return { id, name: `name ${id}`, workspace: "/p/crow", status, live: false, chat: false, ...extra };
}

test("@core a session that finishes while unseen lands in Finished", () => {
    const store = new FinishedSessions();
    store.observe([row("a", "working")], T0, undefined);
    expect(store.observe([row("a", "idle")], T0 + MINUTE, undefined)).toBe(true);
    expect(store.list(T0 + MINUTE)).toEqual([
        { agentId: "a", name: "name a", workspace: "/p/crow", chat: false, status: "idle", finishedAt: T0 + MINUTE },
    ]);
});

test("waiting and working sessions that settle are recorded with their settled status", () => {
    const store = new FinishedSessions();
    store.observe([row("a", "waiting"), row("b", "working")], T0, undefined);
    store.observe([row("a", "completed"), row("b", "other")], T0 + MINUTE, undefined);
    expect(store.list(T0 + MINUTE).map((entry) => [entry.agentId, entry.status])).toEqual([
        ["a", "completed"],
        ["b", "other"],
    ]);
});

test("a session already idle when first observed is not recorded", () => {
    const store = new FinishedSessions();
    store.observe([row("a", "idle")], T0, undefined);
    store.observe([row("a", "idle")], T0 + MINUTE, undefined);
    expect(store.list(T0 + MINUTE)).toEqual([]);
});

test("a session that moves between active states is not recorded as finished", () => {
    const store = new FinishedSessions();
    store.observe([row("a", "working")], T0, undefined);
    store.observe([row("a", "waiting")], T0 + MINUTE, undefined);
    expect(store.list(T0 + MINUTE)).toEqual([]);
});

test("the session on screen is not recorded when it finishes", () => {
    const store = new FinishedSessions();
    store.observe([row("a", "working")], T0, "a");
    expect(store.observe([row("a", "idle")], T0 + MINUTE, "a")).toBe(false);
    expect(store.list(T0 + MINUTE)).toEqual([]);
});

test("seen drops a finished session", () => {
    const store = new FinishedSessions();
    store.observe([row("a", "working"), row("b", "working")], T0, undefined);
    store.observe([row("a", "idle"), row("b", "idle")], T0 + MINUTE, undefined);
    expect(store.seen("a")).toBe(true);
    expect(store.seen("a")).toBe(false);
    expect(store.list(T0 + MINUTE).map((entry) => entry.agentId)).toEqual(["b"]);
});

test("an entry is listed for one hour and then forgotten", () => {
    const store = new FinishedSessions();
    store.observe([row("a", "working")], T0, undefined);
    store.observe([row("a", "idle")], T0, undefined);
    expect(store.list(T0 + FINISHED_WINDOW_MS - 1).map((entry) => entry.agentId)).toEqual(["a"]);
    expect(store.list(T0 + FINISHED_WINDOW_MS)).toEqual([]);
    expect(store.list(T0 + FINISHED_WINDOW_MS - 1)).toEqual([]);
});

test("a row that drops out of a later observe keeps its finished entry", () => {
    const store = new FinishedSessions();
    store.observe([row("a", "working")], T0, undefined);
    store.observe([row("a", "idle")], T0 + MINUTE, undefined);
    store.observe([], T0 + 2 * MINUTE, undefined);
    expect(store.list(T0 + 2 * MINUTE).map((entry) => entry.agentId)).toEqual(["a"]);
});

test("finished entries are listed newest first", () => {
    const store = new FinishedSessions();
    store.observe([row("a", "working"), row("b", "working")], T0, undefined);
    store.observe([row("a", "idle"), row("b", "working")], T0 + MINUTE, undefined);
    store.observe([row("a", "idle"), row("b", "idle")], T0 + 2 * MINUTE, undefined);
    expect(store.list(T0 + 2 * MINUTE).map((entry) => entry.agentId)).toEqual(["b", "a"]);
});

test("the store keeps at most FINISHED_LIMIT entries and drops the oldest", () => {
    const store = new FinishedSessions();
    const total = FINISHED_LIMIT + 1;
    const working = Array.from({ length: total }, (_, index) => row(`s${index}`, "working"));
    const idle = working.map((item) => ({ ...item, status: "idle" as const }));
    store.observe(working, T0, undefined);
    for (let index = 0; index < total; index += 1) {
        store.observe(idle.slice(index, index + 1).map((item) => item), T0 + index * 1000, undefined);
        store.observe(working.slice(index + 1), T0 + index * 1000, undefined);
    }
    const listed = store.list(T0 + total * 1000).map((entry) => entry.agentId);
    expect(listed).toHaveLength(FINISHED_LIMIT);
    expect(listed).not.toContain("s0");
    expect(listed).toContain(`s${total - 1}`);
});

test("Work rows keep the chat flag of a running session and of a finished one", () => {
    const store = new FinishedSessions();
    store.observe([{ ...row("a", "working"), chat: true }], T0, undefined);
    store.observe([{ ...row("a", "idle"), chat: true }], T0 + MINUTE, undefined);
    const buckets = workBuckets([{ ...row("b", "working"), chat: true }], store.list(T0 + MINUTE), T0 + MINUTE);
    expect(buckets.flatMap((bucket) => bucket.rows.map((item) => [item.id, item.chat]))).toEqual([["b", true], ["a", true]]);
});

test("Work rows keep subagent identity after they finish", () => {
    const store = new FinishedSessions();
    store.observe([row("lookout", "working", { parentId: "captain" })], T0, undefined);
    store.observe([row("lookout", "idle", { parentId: "captain" })], T0 + MINUTE, undefined);
    const buckets = workBuckets([row("sailor", "working", { parentId: "captain" })], store.list(T0 + MINUTE), T0 + MINUTE);
    expect(buckets.flatMap((bucket) => bucket.rows.map((item) => [item.id, item.parentId]))).toEqual([
        ["sailor", "captain"],
        ["lookout", "captain"],
    ]);
});

test("Work buckets keep their order and show each session once", () => {
    const rows = [
        row("waiting", "waiting", { updatedAt: T0 }),
        row("running", "working", { updatedAt: T0 - 5 * MINUTE }),
        row("idle", "idle"),
    ];
    const finished = [
        { agentId: "running", name: "name running", workspace: "/p/crow", chat: false, status: "idle" as const, finishedAt: T0 - MINUTE },
        { agentId: "done", name: "name done", workspace: "/p/crow", chat: false, status: "completed" as const, finishedAt: T0 - 2 * MINUTE },
    ];
    const buckets = workBuckets(rows, finished, T0);
    expect(buckets.map((bucket) => [bucket.id, bucket.warn, bucket.rows.map((item) => item.id)])).toEqual([
        ["needs-you", true, ["waiting"]],
        ["running", false, ["running"]],
        ["finished", false, ["done"]],
    ]);
    expect(buckets[0]?.rows[0]?.detail).toBe("Waiting on you");
    expect(buckets[1]?.rows[0]?.detail).toBe("Running");
    expect(buckets[2]?.rows[0]?.detail).toBe("Finished 2m ago");
});

test("empty buckets are left out", () => {
    expect(workBuckets([row("a", "idle")], [], T0)).toEqual([]);
});

test("running and finished detail text", () => {
    expect(runningDetail(undefined, T0)).toBe("Running");
    expect(runningDetail(T0, T0)).toBe("Running · just now");
    expect(runningDetail(T0 - 5 * MINUTE, T0)).toBe("Running · 5m");
    expect(waitingDetail(undefined, T0)).toBe("Waiting on you");
    expect(waitingDetail(T0 - 5 * MINUTE, T0)).toBe("Waiting on you · 5m");
    expect(finishedDetail(T0, T0)).toBe("Finished just now");
    expect(finishedDetail(T0 - 5 * MINUTE, T0)).toBe("Finished 5m ago");
});

test("Work nests a family in the section of its most urgent member", () => {
    const rows = [
        row("root", "working"),
        row("child", "working", { parentId: "root" }),
        row("grandchild", "waiting", { parentId: "child" }),
        row("other", "working"),
    ];
    const buckets = workBuckets(rows, [], T0);
    expect(buckets.map((bucket) => [bucket.id, bucket.rows.map((item) => [item.id, item.depth, item.state])])).toEqual([
        ["needs-you", [["root", 0, "running"], ["child", 1, "running"], ["grandchild", 2, "needs-you"]]],
        ["running", [["other", 0, "running"]]],
    ]);
});

test("Work folder grouping keeps a family under its root and orders families by urgency", () => {
    const rows = [
        row("root", "working", { workspace: "/p/harbor" }),
        row("child", "waiting", { parentId: "root", workspace: "/p/reef" }),
        row("other", "working", { workspace: "/p/harbor" }),
        row("orphan", "waiting", { parentId: "missing", workspace: "/p/reef" }),
    ];
    const buckets = workBuckets(rows, [], T0, "folder");
    expect(buckets.map((bucket) => [bucket.title, bucket.rows.map((item) => [item.id, item.depth])])).toEqual([
        ["harbor", [["root", 0], ["child", 1], ["other", 0]]],
        ["reef", [["orphan", 0]]],
    ]);
});

test("Work keeps finished family relationships after a row leaves the session list", () => {
    const store = new FinishedSessions();
    store.observe([row("child", "working", { parentId: "root" })], T0, undefined);
    store.observe([row("child", "idle", { parentId: "root" })], T0 + MINUTE, undefined);
    const buckets = workBuckets([row("root", "working")], store.list(T0 + MINUTE), T0 + MINUTE);
    expect(buckets[0]?.rows.map((item) => [item.id, item.depth, item.state])).toEqual([
        ["root", 0, "running"], ["child", 1, "finished"],
    ]);
});

test("Work carries connector lines through nested sibling branches", () => {
    const rows = [
        row("root", "working"),
        row("a", "working", { parentId: "root" }),
        row("a1", "working", { parentId: "a" }),
        row("a1x", "working", { parentId: "a1" }),
        row("a2", "working", { parentId: "a" }),
        row("b", "working", { parentId: "root" }),
    ];
    const nested = workBuckets(rows, [], T0)[0]?.rows;
    expect(nested?.map((item) => [item.id, item.depth, item.continuationDepths, item.hasNextSibling])).toEqual([
        ["root", 0, [], false],
        ["a", 1, [], true],
        ["a1", 2, [1], true],
        ["a1x", 3, [1, 2], false],
        ["a2", 2, [1], false],
        ["b", 1, [], false],
    ]);
});

test("Work retains every level of a deep subagent family", () => {
    const rows = Array.from({ length: 30 }, (_, index) => row(`node-${index}`, index === 29 ? "waiting" : "working", {
        ...(index === 0 ? {} : { parentId: `node-${index - 1}` }),
    }));
    const buckets = workBuckets(rows, [], T0);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]?.id).toBe("needs-you");
    expect(buckets[0]?.rows.map((item) => item.depth)).toEqual(rows.map((_, index) => index));
});

test("Work leaves cyclic ancestry as separate rows", () => {
    const rows = [row("a", "working", { parentId: "b" }), row("b", "working", { parentId: "a" })];
    expect(workBuckets(rows, [], T0)[0]?.rows.map((item) => [item.id, item.depth])).toEqual([["a", 0], ["b", 0]]);
});

test("workspace stats count the folder and mark a partial load", () => {
    const folder = [
        row("a", "working", { updatedAt: T0 - 3 * MINUTE }),
        row("b", "waiting", { updatedAt: T0 - MINUTE }),
        row("c", "idle"),
    ];
    expect(workspaceStats(folder, true, T0)).toEqual({
        sessions: "3+",
        running: "1",
        needsYou: "1",
        lastActive: "1m ago",
    });
    expect(workspaceStats([], false, T0)).toEqual({ sessions: "0", running: "0", needsYou: "0", lastActive: "Never" });
    expect(workspaceStats([row("a", "idle", { updatedAt: T0 })], false, T0).lastActive).toBe("Now");
});

test("workspace row phrases", () => {
    expect(statusPhrase("waiting")).toBe("Waiting on you");
    expect(statusPhrase("working")).toBe("Running");
    expect(statusPhrase("completed")).toBe("Idle");
});
