import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../packages/arc/src/index.ts";
import { contextOf } from "../packages/arc/src/internal.ts";
import type { ArcTask, Project } from "../packages/arc/src/types.ts";

const EXPECTED_QUEUE = 200;
const QUEUE_SIZE = EXPECTED_QUEUE * 10;
const directory = mkdtempSync(join(tmpdir(), "arc-queue-scale-"));
const store = openArcStore({ path: join(directory, "arc.sqlite"), account: "crow", place: "ship" });
const overLimit: string[] = [];

function measure<T>(label: string, operation: () => T, iterations = 100): T {
    let result: T | undefined;
    const samples: number[] = [];
    for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        result = operation();
        samples.push(performance.now() - start);
    }
    samples.sort((left, right) => left - right);
    const p50 = samples[Math.floor(samples.length * 0.5)]!;
    const p99 = samples[Math.floor(samples.length * 0.99)]!;
    const max = samples.at(-1)!;
    if (max > 50) overLimit.push(label);
    console.log(`${label}: p50=${p50.toFixed(3)} ms p99=${p99.toFixed(3)} ms max=${max.toFixed(3)} ms`);
    return result!;
}

function plan(label: string, sql: string, parameters: (string | number)[] = []): void {
    const rows = contextOf(store).db.query<{ detail: string }, (string | number)[]>(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters);
    console.log(`${label} plan: ${rows.map(row => row.detail).join(" | ")}`);
}

function fill(project: Project, count: number, tasks: ArcTask[]): void {
    for (let i = 0; i < count; i++) {
        const task = store.createTask({ title: `${project.name} ${i}`, project: project.key });
        store.enqueueTask(task.id);
        tasks.push(task);
    }
}

try {
    const few = store.createProject({ name: "Few" });
    const many = store.createProject({ name: "Many" });
    const medium = store.createProject({ name: "Medium" });
    const queued: ArcTask[] = [];
    fill(few, 5, queued);
    fill(medium, QUEUE_SIZE - 1900 - 5, queued);
    fill(many, 1900, queued);
    assert.equal(store.listQueue().items.length, 50);
    const allQueued: string[] = [];
    let cursor: string | null = null;
    do {
        const page = store.listQueue({ limit: 200, cursor });
        allQueued.push(...page.items.map(task => task.id));
        cursor = page.nextCursor;
        assert.ok(allQueued.length <= QUEUE_SIZE, "Queue paging repeated a page");
    } while (cursor);
    assert.equal(allQueued.length, QUEUE_SIZE);

    measure("list queue, no filter", () => store.listQueue({ limit: 25 }));
    measure("list queue, few matches", () => store.listQueue({ project: few.key, limit: 25 }));
    measure("list queue, many matches", () => store.listQueue({ project: many.key, limit: 25 }));
    const deep = (() => {
        let page = store.listQueue({ project: many.key, limit: 25 });
        while (page.nextCursor !== null) page = store.listQueue({ project: many.key, limit: 25, cursor: page.nextCursor });
        return page;
    })();
    assert.equal(deep.items.length, 25);

    const context = contextOf(store);
    const countAll = context.db.query<{ total: number }, []>("SELECT COUNT(*) AS total FROM task_queue");
    const countProject = context.db.query<{ total: number }, [number]>("SELECT COUNT(*) AS total FROM task_queue WHERE project_id = ?");
    assert.equal(measure("count queue, no filter", () => countAll.get()!.total), QUEUE_SIZE);
    assert.equal(measure("count queue, project", () => countProject.get(many.key)!.total), 1900);

    const addPool: ArcTask[] = [];
    const removePool: ArcTask[] = [];
    for (let i = 0; i < 200; i++) (i < 100 ? addPool : removePool).push(store.createTask({ title: `Extra ${i}`, project: many.key }));
    for (const task of removePool) store.enqueueTask(task.id);
    measure("add queue task", () => store.enqueueTask(addPool.pop()!.id), 100);
    assert.equal(store.listQueue({ project: many.key, limit: 1 }).items.length, 1);
    measure("remove queue task", () => store.dequeueTask(removePool.pop()!.id), 100);

    const middle = queued[1000]!;
    let up = true;
    measure("move queue task, no filter", () => {
        store.moveQueuedTask(middle.id, up ? "up" : "down");
        up = !up;
    }, 100);
    let filteredUp = true;
    measure("move queue task, project filter", () => {
        store.moveQueuedTask(middle.id, filteredUp ? "up" : "down", many.key);
        filteredUp = !filteredUp;
    }, 100);

    const first = queued[1000]!;
    const second = queued[1001]!;
    let secondBefore = false;
    measure("move queue task to, near target, no filter", () => {
        store.moveQueuedTaskTo(second.id, first.id, secondBefore ? "after" : "before");
        secondBefore = !secondBefore;
    }, 100);
    let nearManyBefore = false;
    measure("move queue task to, near target, many project matches", () => {
        store.moveQueuedTaskTo(second.id, first.id, nearManyBefore ? "after" : "before", many.key);
        nearManyBefore = !nearManyBefore;
    }, 100);
    const fewFirst = queued[0]!;
    const fewSecond = queued[1]!;
    let nearFewBefore = false;
    measure("move queue task to, near target, few project matches", () => {
        store.moveQueuedTaskTo(fewSecond.id, fewFirst.id, nearFewBefore ? "after" : "before", few.key);
        nearFewBefore = !nearFewBefore;
    }, 100);

    const spanFirst = queued[1200]!;
    const spanLast = queued[1224]!;
    const spanSecond = queued[1201]!;
    let spanForward = true;
    measure("move queue task to, 25-task span, no filter", () => {
        store.moveQueuedTaskTo(spanFirst.id, spanForward ? spanLast.id : spanSecond.id, spanForward ? "after" : "before");
        spanForward = !spanForward;
    }, 100);
    const manySpanFirst = queued[1300]!;
    const manySpanLast = queued[1324]!;
    const manySpanSecond = queued[1301]!;
    let manySpanForward = true;
    measure("move queue task to, 25-task span, many project matches", () => {
        store.moveQueuedTaskTo(manySpanFirst.id, manySpanForward ? manySpanLast.id : manySpanSecond.id, manySpanForward ? "after" : "before", many.key);
        manySpanForward = !manySpanForward;
    }, 100);
    const fewSpanLast = queued[4]!;
    let fewSpanForward = true;
    measure("move queue task to, full 5-task span, few project matches", () => {
        store.moveQueuedTaskTo(fewFirst.id, fewSpanForward ? fewSpanLast.id : fewSecond.id, fewSpanForward ? "after" : "before", few.key);
        fewSpanForward = !fewSpanForward;
    }, 100);

    const beyond = measure("move queue task to, over the limit", () => {
        try {
            store.moveQueuedTaskTo(spanLast.id, fewFirst.id, "before");
            return "moved";
        } catch (error) {
            return (error as { code?: string }).code ?? "unknown";
        }
    }, 20);
    assert.equal(beyond, "invalid_request");

    plan("list queue, no filter", "SELECT task_id, project_id, position FROM task_queue WHERE position > ? ORDER BY position LIMIT ?", [0, 26]);
    plan("list queue, project", "SELECT task_id, project_id, position FROM task_queue WHERE project_id = ? AND position > ? ORDER BY position LIMIT ?", [many.key, 0, 26]);
    plan("list queue summaries", "SELECT id FROM tasks WHERE id IN (SELECT value FROM json_each(?))", [JSON.stringify(queued.slice(0, 25).map(task => task.id))]);
    plan("count queue", "SELECT COUNT(*) FROM task_queue");
    plan("count queue, project", "SELECT COUNT(*) FROM task_queue WHERE project_id = ?", [many.key]);
    plan("add queue, last position", "SELECT position FROM task_queue ORDER BY position DESC LIMIT 1");
    plan("remove queue task", "DELETE FROM task_queue WHERE task_id = ?", [queued[0]!.id]);
    plan("move queue, neighbor", "SELECT task_id, project_id, position FROM task_queue WHERE position < ? ORDER BY position DESC LIMIT 1", [1000]);
    plan("move queue, neighbor in project", "SELECT task_id, project_id, position FROM task_queue WHERE project_id = ? AND position < ? ORDER BY position DESC LIMIT 1", [many.key, 1000]);
    plan("move queue, update", "UPDATE task_queue SET position = ? WHERE task_id = ?", [1, queued[1000]!.id]);
    plan("move queue to, span", "SELECT task_id, project_id, position FROM task_queue WHERE position >= ? AND position < ? ORDER BY position LIMIT 25", [1200, 1225]);
    plan("move queue to, span in project", "SELECT task_id, project_id, position FROM task_queue WHERE project_id = ? AND position >= ? AND position < ? ORDER BY position LIMIT 25", [many.key, 1200, 1225]);
    if (overLimit.length > 0) {
        console.log(`Over 50 ms: ${overLimit.join(", ")}`);
        process.exitCode = 1;
    }
} finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
}
