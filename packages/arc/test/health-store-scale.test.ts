import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { openArcStore } from "../src/index.ts";
import { NEWEST_UNRATED_SQL, TASK_ROWS_SQL } from "../src/health-store.ts";
import type { HealthReport } from "../src/health/report-types.ts";
import { rankedChainsFor } from "../src/health/chains.ts";
import { buildGraph } from "../src/health/graph.ts";
import type { HealthTask } from "../src/health/types.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };
const LIMIT_MS = 50;
const TASKS = 10_000;
const MARKS = 2000;
const SCALE_TIMEOUT_MS = 600_000;

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function timed<T>(run: () => T): { value: T; ms: number } {
    const started = performance.now();
    const value = run();
    return { value, ms: performance.now() - started };
}

function report(summary: string): HealthReport {
    return {
        assessedAt: "2026-12-19T10:00:00.000Z", provider: "test", model: "fixed", status: "watch", summary,
        counts: { open: 2, byPriority: [0, 1, 0, 0, 1], inProgress: 0, blocked: 0, queued: 1 },
        warnings: [], chains: [], outside: [], possibleLinks: [], related: [], suggestions: [], proposedPriorities: [],
        sources: {
            openTasks: 2, finishedTasks: 0, bodiesRead: [],
            omitted: { openTasks: 0, finishedTasks: 0, bodies: 0, shortenedBodies: 0, shortenedNotes: [], omittedNotes: [] },
            notes: [], eventSequence: 3, dropped: 0,
        },
    };
}

function warningKey(index: number): string {
    return `warn_key:${index.toString(16).padStart(16, "0")}`;
}

test("health store operations stay under the host limit at 10x scale", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-health-scale-"));
    dirs.push(dir);
    const store = openArcStore({ path: join(dir, "store.sqlite"), ...identity });
    for (let index = 0; index < TASKS; index++) store.createTask({ title: `Task ${index}`, body: "body" });
    const bigSummary = "x".repeat(1024 * 1024 - 4096);
    const saved = timed(() => store.saveHealthReport(report(bigSummary)));
    expect(saved.ms).toBeLessThan(LIMIT_MS);
    const read = timed(() => store.getHealth());
    expect(read.value.report?.summary.length).toBe(bigSummary.length);
    expect(read.ms).toBeLessThan(LIMIT_MS);
    for (let index = 0; index < MARKS - 1; index++) {
        store.setHealthMark({ kind: "warning", key: warningKey(index), until: null });
    }
    const added = timed(() => store.setHealthMark({ kind: "warning", key: warningKey(MARKS - 1), until: null }));
    expect(added.ms).toBeLessThan(LIMIT_MS);
    const full = timed(() => store.getHealth());
    expect(full.value.marks).toHaveLength(MARKS);
    expect(full.ms).toBeLessThan(LIMIT_MS);
    const cleared = timed(() => store.clearHealthMark("warning", warningKey(0)));
    expect(cleared.ms).toBeLessThan(LIMIT_MS);
    expect(store.getHealth().marks).toHaveLength(MARKS - 1);
    store.close();
}, SCALE_TIMEOUT_MS);

function shortIdAt(index: number): string {
    return `mbp-${index + 1}`;
}

function laterScaleReport(proposals: number): HealthReport {
    const base = report("Scale");
    base.proposedPriorities = Array.from({ length: proposals }, (_, index) => ({
        taskId: shortIdAt(4000 + index), priority: 3 as const, reason: "Blocks the release",
    }));
    return base;
}

test("getHealth stays under the host limit with 2000 set-aside tasks and 2000 proposals at 10x scale", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-health-later-"));
    dirs.push(dir);
    const store = openArcStore({ path: join(dir, "store.sqlite"), ...identity });
    for (let index = 0; index < TASKS; index++) store.createTask({ title: `Task ${index}`, body: "body" });
    for (let index = MARKS; index < TASKS; index++) {
        const target = index < MARKS + 40 ? 0 : index % MARKS;
        store.addDependency(shortIdAt(index), shortIdAt(target));
    }
    for (let index = 0; index < MARKS; index++) {
        store.setHealthMark({ kind: "task", key: shortIdAt(index), until: null });
    }
    store.saveHealthReport(laterScaleReport(MARKS));
    const read = timed(() => store.getHealth());
    expect(read.value.later).toHaveLength(MARKS);
    expect(read.value.later[0]?.waiting).toHaveLength(20);
    expect(read.value.later[0]?.moreWaiting).toBeGreaterThanOrEqual(20);
    expect(read.value.unrated).toHaveLength(MARKS + 100);
    expect(read.ms).toBeLessThan(LIMIT_MS);
    store.close();
}, SCALE_TIMEOUT_MS);

test("saved health tasks and available lists stay under the host limit with 2000 named tasks at 10x scale", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-health-tasks-"));
    dirs.push(dir);
    const file = join(dir, "store.sqlite");
    const store = openArcStore({ path: file, ...identity });
    for (let index = 0; index < TASKS; index++) store.createTask({ title: `Task ${index}`, body: "body" });
    const named = Array.from({ length: MARKS }, (_, index) => shortIdAt(index + 4000));
    for (let index = 0; index < MARKS; index += 2) store.enqueueTask(shortIdAt(index + 4000));
    const base = report("Named");
    base.chains = [{ tasks: named, others: [], waiting: named.length }];
    base.suggestions = named.map(taskId => ({ taskId, title: taskId, reason: "Needed" }));
    store.saveHealthReport(base);
    const read = timed(() => store.getHealth());
    expect(read.value.tasks).toHaveLength(MARKS);
    expect(read.value.available).toHaveLength(MARKS / 2);
    expect(read.ms).toBeLessThan(LIMIT_MS);
    store.close();

    const db = new Database(file, { readonly: true });
    const plan = db.query<{ detail: string }, [string, string]>(`EXPLAIN QUERY PLAN ${TASK_ROWS_SQL}`).all("mbp", "[]");
    db.close();
    expect(plan[0]?.detail).toContain("SEARCH t USING INDEX");
}, SCALE_TIMEOUT_MS);

test("the unrated list walks past 10000 finished unrated tasks under the host limit", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-health-unrated-"));
    dirs.push(dir);
    const file = join(dir, "store.sqlite");
    const store = openArcStore({ path: file, ...identity });
    const open = store.createTask({ title: "Open", body: "body" });
    for (let index = 0; index < TASKS; index++) store.createTask({ title: `Task ${index}`, body: "body", status: "done" });
    const read = timed(() => store.getHealth());
    expect(read.value.unrated).toEqual([{ taskId: open.shortId, title: "Open" }]);
    expect(read.ms).toBeLessThan(LIMIT_MS);
    store.close();

    const db = new Database(file, { readonly: true });
    const plan = db.query<{ detail: string }, [string]>(`EXPLAIN QUERY PLAN ${NEWEST_UNRATED_SQL}`).all("mbp");
    db.close();
    expect(plan.map(step => step.detail)).toEqual([expect.stringContaining("USING INDEX tasks_priority_order")]);
}, SCALE_TIMEOUT_MS);

function waitingTask(id: string, waitsOnIds: string[]): HealthTask {
    return {
        id, title: id, body: "", status: "ready", priority: 3, project: null, epic: null,
        createdAt: "2026-12-19T10:00:00.000Z", updatedAt: "2026-12-19T10:00:00.000Z",
        statusChangedAt: "2026-12-19T10:00:00.000Z", queuePosition: null,
        waitsOn: waitsOnIds.map(target => ({ id: target, status: "ready", archived: false })),
    };
}

function timedRanking(tasks: HealthTask[]): { count: number; ms: number } {
    const graph = buildGraph(tasks);
    const read = timed(() => rankedChainsFor(graph, new Set()));
    return { count: read.value.length, ms: read.ms };
}

test("ranked chains for 10000 open tasks in 2000 chains of five finish under the host limit", () => {
    const tasks: HealthTask[] = [];
    for (let index = 0; index < TASKS; index++) {
        const position = index % 5;
        tasks.push(waitingTask(`mbp-${String(index).padStart(5, "0")}`, position === 0 ? [] : [`mbp-${String(index - 1).padStart(5, "0")}`]));
    }
    const result = timedRanking(tasks);
    console.log(`rankedChainsFor, 10000 tasks in 2000 chains of five: ${result.count} entries in ${result.ms.toFixed(1)} ms`);
    expect(result.count).toBe(50);
    expect(result.ms).toBeLessThan(LIMIT_MS);
}, SCALE_TIMEOUT_MS);

test("ranked chains for 1000 starts that each reach one shared 8000 task chain are timed", () => {
    const starts = 1000;
    const chainLength = TASKS - 2 * starts;
    const chainId = (index: number): string => `mbp-${String(index).padStart(5, "0")}`;
    const waiterId = (start: number): string => `mbp-w${String(start).padStart(4, "0")}`;
    const startId = (start: number): string => `mbp-s${String(start).padStart(4, "0")}`;
    const tasks: HealthTask[] = [];
    const head = Array.from({ length: starts }, (_, start) => waiterId(start));
    tasks.push(waitingTask(chainId(0), head));
    for (let index = 1; index < chainLength; index++) tasks.push(waitingTask(chainId(index), [chainId(index - 1)]));
    for (let start = 0; start < starts; start++) {
        tasks.push(waitingTask(startId(start), []));
        tasks.push(waitingTask(waiterId(start), [startId(start)]));
    }
    const result = timedRanking(tasks);
    console.log(`rankedChainsFor, 1000 starts over a shared ${chainLength} chain: ${result.count} entries in ${result.ms.toFixed(1)} ms`);
    expect(result.count).toBe(50);
}, SCALE_TIMEOUT_MS);
