import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importArcDatabase, openArcStore, runArcOperation, runIdempotentArcOperation } from "../src/index.ts";

const dirs: string[] = [];
const identity = { account: "crow", place: "ship" };
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-queue-"));
    dirs.push(dir);
    return join(dir, "arc.sqlite");
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("@core queue is explicit, persistent, cross-project and independent of task fields", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const voyage = store.createProject({ name: "Voyage" });
    const personal = store.createTask({ title: "Personal", priority: 1 });
    const first = store.createTask({ title: "Chart", project: voyage.key, priority: 5 });
    const last = store.createTask({ title: "Sail", project: voyage.key, priority: 2 });
    const todo = store.createTodo({ title: "Rope" });
    expect(store.listQueue().items).toEqual([]);
    expect(() => store.enqueueTask(todo.id)).toThrow("Only tasks");
    for (const task of [first, personal, last, first]) store.enqueueTask(task.id);
    expect(store.listQueue().items.map(task => task.id)).toEqual([first.id, personal.id, last.id]);
    store.moveQueuedTask(last.id, "up", voyage.key);
    expect(store.listQueue().items.map(task => task.id)).toEqual([last.id, personal.id, first.id]);
    expect(store.listQueue({ project: voyage.key }).items.map(task => task.id)).toEqual([last.id, first.id]);
    store.moveQueuedTask(last.id, "up", voyage.key);
    expect(() => store.moveQueuedTask(personal.id, "up", voyage.key)).toThrow();
    store.moveQueuedTask(personal.id, "up");
    expect(store.listQueue().items.map(task => task.id)).toEqual([personal.id, last.id, first.id]);
    expect(store.getTask(first.id)).toEqual(first);
    expect(store.getTask(personal.id)).toEqual(personal);
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.isQueued(first.id)).toBe(true);
    expect(store.listQueue().items.map(task => task.id)).toEqual([personal.id, last.id, first.id]);
    store.updateTask(first.id, { project: personal.project });
    expect(store.listQueue({ project: personal.project! }).items.map(task => task.id)).toEqual([personal.id, first.id]);
    store.dequeueTask(personal.id);
    store.dequeueTask(personal.id);
    store.enqueueTask(personal.id);
    expect(store.listQueue().items.map(task => task.id)).toEqual([last.id, first.id, personal.id]);
    store.close();
});

test("queue follows a task moved under a parent in another project", () => {
    const store = openArcStore({ path: path(), ...identity });
    const alpha = store.createProject({ name: "Alpha" });
    const beta = store.createProject({ name: "Beta" });
    const first = store.createTask({ title: "Alpha first", project: alpha.key });
    const betaTask = store.createTask({ title: "Beta task", project: beta.key });
    const moved = store.createTask({ title: "Moved", project: alpha.key });
    const parent = store.createTask({ title: "Beta parent", project: beta.key });
    for (const task of [first, betaTask, moved]) store.enqueueTask(task.id);
    const order = store.listQueue().items.map(task => task.id);
    store.updateTask(moved.id, { parent: parent.id });
    expect(store.listQueue().items.map(task => task.id)).toEqual(order);
    expect(store.listQueue({ project: alpha.key }).items.map(task => task.id)).toEqual([first.id]);
    expect(store.listQueue({ project: beta.key }).items.map(task => task.id)).toEqual([betaTask.id, moved.id]);
    store.updateTask(moved.id, { parent: null });
    expect(store.listQueue().items.map(task => task.id)).toEqual(order);
    expect(store.listQueue({ project: beta.key }).items.map(task => task.id)).toEqual([betaTask.id, moved.id]);
    store.close();
});

test("queue follows a task into and out of an epic", () => {
    const store = openArcStore({ path: path(), ...identity });
    const alpha = store.createProject({ name: "Alpha" });
    const beta = store.createProject({ name: "Beta" });
    const first = store.createTask({ title: "Alpha first", project: alpha.key });
    const betaTask = store.createTask({ title: "Beta task", project: beta.key });
    const moved = store.createTask({ title: "Moved", project: alpha.key });
    const epic = store.createEpic({ project: beta.key, name: "Beta epic" });
    for (const task of [first, betaTask, moved]) store.enqueueTask(task.id);
    const order = store.listQueue().items.map(task => task.id);
    store.updateTask(moved.id, { epic: epic.key });
    expect(store.listQueue().items.map(task => task.id)).toEqual(order);
    expect(store.listQueue({ project: alpha.key }).items.map(task => task.id)).toEqual([first.id]);
    expect(store.listQueue({ project: beta.key }).items.map(task => task.id)).toEqual([betaTask.id, moved.id]);
    store.updateTask(moved.id, { epic: null });
    expect(store.listQueue().items.map(task => task.id)).toEqual(order);
    expect(store.listQueue({ project: beta.key }).items.map(task => task.id)).toEqual([betaTask.id, moved.id]);
    store.updateTask(moved.id, { project: alpha.key });
    expect(store.listQueue().items.map(task => task.id)).toEqual(order);
    expect(store.listQueue({ project: alpha.key }).items.map(task => task.id)).toEqual([first.id, moved.id]);
    expect(store.listQueue({ project: beta.key }).items.map(task => task.id)).toEqual([betaTask.id]);
    store.close();
});

test("@core queue follows a parent and its subtasks when the parent changes project", () => {
    const store = openArcStore({ path: path(), ...identity });
    const alpha = store.createProject({ name: "Alpha" });
    const beta = store.createProject({ name: "Beta" });
    const first = store.createTask({ title: "Alpha first", project: alpha.key });
    const betaTask = store.createTask({ title: "Beta task", project: beta.key });
    const parent = store.createTask({ title: "Parent", project: alpha.key });
    const child = store.createTask({ title: "Child", parent: parent.id });
    for (const task of [first, betaTask, parent, child]) store.enqueueTask(task.id);
    const order = store.listQueue().items.map(task => task.id);
    store.updateTask(parent.id, { project: beta.key });
    expect(store.listQueue().items.map(task => task.id)).toEqual(order);
    expect(store.listQueue({ project: alpha.key }).items.map(task => task.id)).toEqual([first.id]);
    expect(store.listQueue({ project: beta.key }).items.map(task => task.id)).toEqual([betaTask.id, parent.id, child.id]);
    store.close();
});

test("@core queue migration, paging and rollback are safe", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "Existing" });
    store.close();
    let db = new Database(file);
    db.exec("DROP TRIGGER task_queue_project_update; DROP TABLE task_queue; PRAGMA user_version = 8");
    db.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.getTask(task.id)).toEqual(task);
    expect(store.listQueue().items).toEqual([]);
    const other = store.createProject({ name: "Other" });
    for (let i = 0; i < 5; i++) store.enqueueTask(store.createTask({ title: `Task ${i}`, project: other.key }).id);
    const first = store.listQueue({ limit: 2, project: other.key });
    const second = store.listQueue({ limit: 2, project: other.key, cursor: first.nextCursor });
    const third = store.listQueue({ limit: 2, project: other.key, cursor: second.nextCursor });
    expect([...first.items, ...second.items, ...third.items]).toHaveLength(5);
    expect(third.nextCursor).toBeNull();
    expect(() => store.listQueue({ cursor: first.nextCursor })).toThrow();
    expect(() => store.listQueue({ limit: 0 })).toThrow();
    const before = store.listQueue().items.map(item => item.id);
    db = new Database(file);
    db.exec("CREATE TRIGGER queue_failure BEFORE UPDATE ON task_queue WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'stop'); END");
    expect(() => store.moveQueuedTask(before[1]!, "up")).toThrow();
    expect(store.listQueue().items.map(item => item.id)).toEqual(before);
    db.exec("DROP TRIGGER queue_failure");
    db.close();
    store.close();
});

test("@core queue operations validate wire input and replay an idempotent move", () => {
    const store = openArcStore({ path: path(), ...identity });
    const a = store.createTask({ title: "A" });
    const b = store.createTask({ title: "B" });
    const c = store.createTask({ title: "C" });
    const ports = { store: () => store, identity: () => identity };
    for (const ref of [a.id, b.id, c.id]) expect(runArcOperation(ports, "enqueue_task", { ref })).toBeNull();
    expect(runArcOperation(ports, "is_queued", { ref: a.id })).toBe(true);
    expect(runArcOperation(ports, "move_queue_task", { ref: c.id, direction: "sideways" })).toMatchObject({ code: "invalid_request" });
    const params = { ref: c.id, direction: "up" as const };
    const options = { key: Bun.randomUUIDv7(), subject: "desktop" };
    expect(runIdempotentArcOperation(ports, "move_queue_task", params, options)).toBeNull();
    expect(runIdempotentArcOperation(ports, "move_queue_task", params, options)).toBeNull();
    expect(store.listQueue().items.map(item => item.id)).toEqual([a.id, c.id, b.id]);
    store.close();
});

test("@core invalid exported queue positions refuse import atomically", () => {
    const source = openArcStore({ path: path(), ...identity });
    const task = source.createTask({ title: "Chart" });
    source.enqueueTask(task.id);
    const exported = path();
    source.exportArc(exported);
    const lines = readFileSync(exported, "utf8").split("\n");
    const index = lines.findIndex(line => line.startsWith('["task_queue",'));
    expect(index).toBeGreaterThan(-1);
    for (const position of [1.5, 9_007_199_254_740_992]) {
        const row = JSON.parse(lines[index]!) as [string, { position: number }];
        row[1].position = position;
        const malformed = [...lines];
        malformed[index] = JSON.stringify(row);
        const file = path();
        writeFileSync(file, malformed.join("\n"));
        const target = openArcStore({ path: path(), account: "other", place: "port" });
        try {
            expect(() => importArcDatabase(target, file)).toThrow("Invalid queue");
            expect(target.listTasks().items).toEqual([]);
            expect(target.listQueue().items).toEqual([]);
            expect(target.identity()).toEqual({ account: "other", place: "port" });
        } finally {
            target.close();
        }
    }
    source.close();
});

test("@core exports restore and append the queue in its persisted order", () => {
    const source = openArcStore({ path: path(), ...identity });
    const a = source.createTask({ title: "A" });
    const b = source.createTask({ title: "B" });
    source.enqueueTask(b.id);
    source.enqueueTask(a.id);
    const destination = path();
    source.exportArc(destination);
    const empty = openArcStore({ path: path(), account: "other", place: "port" });
    importArcDatabase(empty, destination);
    expect(empty.listQueue().items.map(item => item.title)).toEqual(["B", "A"]);
    const populated = openArcStore({ path: path(), account: "other", place: "port" });
    const existing = populated.createTask({ title: "Existing" });
    populated.enqueueTask(existing.id);
    importArcDatabase(populated, destination);
    expect(populated.listQueue().items.map(item => item.title)).toEqual(["Existing", "B", "A"]);
    source.close();
    empty.close();
    populated.close();
});
