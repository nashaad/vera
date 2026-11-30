import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";

function withStore(run: (store: ReturnType<typeof openArcStore>) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "arc-spec-list-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        run(store);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
        setSystemTime();
    }
}

test("@core list separates draft and ready tasks", () => withStore(store => {
    const draft = store.createTask({ title: "draft" });
    const ready = store.createTask({ title: "ready", status: "ready" });
    expect(store.listTasks().items).toHaveLength(2);
    expect(store.listTasks({ status: "draft" }).items.map(item => item.id)).toEqual([draft.id]);
    expect(store.listTasks({ status: "ready" }).items.map(item => item.id)).toEqual([ready.id]);
}));

test("@core clearing a body preserves omitted title and topic", () => withStore(store => {
    const task = store.createTask({ title: "Raise anchor", body: "At dawn", topic: "sailing" });
    expect(store.updateTask(task.id, { body: "" }, { baseVersion: task.bodyVersion }))
        .toMatchObject({ title: "Raise anchor", body: "", topic: "sailing" });
}));

test("@core priority updates affect explicit priority order and thresholds", () => withStore(store => {
    const zero = store.createTask({ title: "untriaged" });
    const low = store.createTask({ title: "low", priority: 3 });
    const high = store.createTask({ title: "high", priority: 5 });
    expect(store.updateTask(high.id, { priority: 1 }).priority).toBe(1);
    expect(store.listTasks({ order: "priority" }).items.map(item => item.id)).toEqual([high.id, low.id, zero.id]);
    expect(store.listTasks({ maxPriority: 1 }).items.map(item => item.id)).toEqual([high.id]);
    expect(store.listTasks({ maxPriority: 0 }).items).toHaveLength(3);
}));

test("@core search matches topic, full ID and comment body", () => withStore(store => {
    const topic = store.createTask({ title: "Chart the coast", topic: "navigation" });
    const comment = store.createTask({ title: "Watch the horizon" });
    store.addComment(comment.id, { body: "Lantern spotted" });
    expect(store.listTasks({ q: "NAVIGATION" }).items.map(item => item.id)).toEqual([topic.id]);
    expect(store.listTasks({ q: topic.id }).items.map(item => item.id)).toEqual([topic.id]);
    expect(store.listTasks({ q: "Lantern" }).items.map(item => item.id)).toEqual([comment.id]);
}));

test("@core due dates set, sort, filter and clear on todos", () => withStore(store => {
    setSystemTime(new Date("2030-04-12T12:00:00.000Z"));
    const late = store.createTodo({ title: "Mend sails", dueAt: "2030-04-10T12:00:00Z" });
    const future = store.createTodo({ title: "Polish compass", dueAt: "2030-04-15T12:00:00Z" });
    const undated = store.createTodo({ title: "Count doubloons" });
    expect(late.dueAt).toBe("2030-04-10T12:00:00.000Z");
    expect(store.listTodos({ order: "due" }).items.map(item => item.id)).toEqual([late.id, future.id, undated.id]);
    expect(store.listTodos({ overdue: true }).items.map(item => item.id)).toEqual([late.id]);
    expect(store.updateTodo(late.id, { dueAt: null }).dueAt).toBeNull();
    expect(store.listTodos({ overdue: true }).items).toEqual([]);
}));
