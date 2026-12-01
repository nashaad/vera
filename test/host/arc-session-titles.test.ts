import { describe, expect, test } from "bun:test";
import type { AgentRegistry, RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import { decorateTaskSessionResult } from "../../src/host/arc-session-titles.ts";
import { RoutedSnapshots } from "../../src/host/pool/snapshots.ts";
import type { SessionEndpoint, SessionSnapshot } from "../../src/host/pool/session-endpoint.ts";
import type { RouterWorker } from "../../src/host/pool/router.ts";
import { titlesFromSessionIndex, titlesFromSortedSummaries } from "../../src/host/session-titles.ts";

const summary = (id: string, title?: string): RegisteredAgentSummary => ({ id, title } as RegisteredAgentSummary);

describe("session title lookup", () => {
    test("searches exact IDs including collation ties and reads current snapshot", () => {
        const rows = [summary("é", "accent"), summary("e\u0301", "combined"), summary("a"), summary("z", "last")]
            .sort((a, b) => a.id.localeCompare(b.id));
        expect(titlesFromSortedSummaries(["é", "e\u0301", "a", "missing", "z"], rows))
            .toEqual(["accent", "combined", null, null, "last"]);
        rows[0] = summary(rows[0]!.id, "changed");
        expect(titlesFromSortedSummaries([rows[0]!.id], rows)).toEqual(["changed"]);
        expect(() => titlesFromSortedSummaries(Array(201).fill("a"), rows)).toThrow();
    });

    test("waits for startup and prefers live resident projections over stored rows", async () => {
        let release!: () => void;
        const ready = new Promise<void>((resolve) => { release = resolve; });
        let name: string | undefined = "resident";
        const registry = { agents: new Map([["live", { store: { name: () => name, firstUserFacts: () => ({ title: "prompt" }) } }]]) } as unknown as AgentRegistry;
        const stored = new Map([["live", summary("live", "old")], ["parked", summary("parked", "stored")]]);
        let finished = false;
        const pending = titlesFromSessionIndex(["live", "parked", "missing"], registry, stored, ready).then((value) => { finished = true; return value; });
        await Promise.resolve();
        expect(finished).toBe(false);
        release();
        expect(await pending).toEqual(["resident", "stored", null]);
        name = undefined;
        stored.set("parked", summary("parked", "renamed"));
        expect(await titlesFromSessionIndex(["live", "parked"], registry, stored, ready)).toEqual(["prompt", "renamed"]);
        await expect(titlesFromSessionIndex(Array(201).fill("live"), registry, stored, ready)).rejects.toThrow();
    });

    test("waits for snapshot refresh and keeps the last worker snapshot on disconnect", async () => {
        let workerReady = true;
        let workerTitle = "first";
        const snapshot = (rows: RegisteredAgentSummary[]): SessionSnapshot => ({ residents: [], summaries: rows, work: [], unreadSources: [] });
        const host = { snapshot: async () => snapshot([summary("host", "host title")]), workSchedules: async () => [] } as unknown as SessionEndpoint;
        const endpoint = { snapshot: async () => snapshot([summary("worker", workerTitle)]) } as unknown as SessionEndpoint;
        const worker: RouterWorker = { id: "w0", endpoint, socket: "worker.sock", ready: () => workerReady, generation: () => 1 };
        const snapshots = new RoutedSnapshots(host, [worker], () => 0, () => {});
        snapshots.refresh();
        await snapshots.wait();
        expect(titlesFromSortedSummaries(["host", "worker", "missing"], snapshots.list())).toEqual(["host title", "first", null]);
        workerTitle = "renamed";
        snapshots.refresh();
        await snapshots.wait();
        expect(titlesFromSortedSummaries(["worker"], snapshots.list())).toEqual(["renamed"]);
        workerReady = false;
        snapshots.refresh();
        await snapshots.wait();
        expect(titlesFromSortedSummaries(["worker", "missing"], snapshots.list())).toEqual(["renamed", null]);
        const fresh = new RoutedSnapshots(host, [worker], () => 0, () => {});
        fresh.refresh();
        await fresh.wait();
        expect(titlesFromSortedSummaries(["worker"], fresh.list())).toEqual([null]);
    });

    test("decorates only task session pages and abandons disconnected results", async () => {
        const page = { items: [{ sessionId: "a", firstAt: "1" }, { sessionId: "b", firstAt: "2" }], nextCursor: "cursor" };
        const lookup = async () => ["title", null];
        expect(await decorateTaskSessionResult("arc_list_task_sessions", page, lookup, () => false)).toEqual({
            items: [{ sessionId: "a", firstAt: "1", title: "title" }, { sessionId: "b", firstAt: "2", title: null }], nextCursor: "cursor",
        });
        expect(await decorateTaskSessionResult("arc_list_tasks", page, lookup, () => false)).toBe(page);
        const empty = { items: [], nextCursor: null };
        expect(await decorateTaskSessionResult("arc_list_task_sessions", empty, async () => { throw new Error("Unexpected lookup"); }, () => false)).toBe(empty);
        expect(await decorateTaskSessionResult("arc_list_task_sessions", empty, lookup, () => true)).toBeUndefined();
        const failure = { code: "unavailable", message: "unavailable" };
        expect(await decorateTaskSessionResult("arc_list_task_sessions", failure, lookup, () => false)).toBe(failure);
        expect(await decorateTaskSessionResult("arc_list_task_sessions", page, lookup, () => true)).toBeUndefined();
        await expect(decorateTaskSessionResult("arc_list_task_sessions", { items: Array(201).fill({ sessionId: "a" }) }, lookup, () => false)).rejects.toThrow();
    });
});
