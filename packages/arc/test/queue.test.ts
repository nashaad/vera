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
    db.exec("DROP TRIGGER task_queue_project_update; DROP TABLE task_queue; DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 8");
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
    expect(runArcOperation(ports, "move_queue_task_to", { ref: b.id, target: a.id, placement: "sideways" })).toMatchObject({ code: "invalid_request" });
    expect(runArcOperation(ports, "move_queue_task_to", { ref: b.id, placement: "before" })).toMatchObject({ code: "invalid_request" });
    expect(runArcOperation(ports, "move_queue_task_to", { ref: b.id, target: 1, placement: "before" })).toMatchObject({ code: "invalid_request" });
    const placeParams = { ref: b.id, target: a.id, placement: "before" as const };
    const placeOptions = { key: Bun.randomUUIDv7(), subject: "desktop" };
    expect(runIdempotentArcOperation(ports, "move_queue_task_to", placeParams, placeOptions)).toBeNull();
    expect(runIdempotentArcOperation(ports, "move_queue_task_to", placeParams, placeOptions)).toBeNull();
    expect(store.listQueue().items.map(item => item.id)).toEqual([b.id, a.id, c.id]);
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

function queuePositions(file: string): Map<number, number> {
    const db = new Database(file);
    try {
        return new Map(db.query<{ id: number; position: number }, []>(
            "SELECT tasks.id AS id, task_queue.position AS position FROM task_queue JOIN tasks ON tasks.id = task_queue.task_id",
        ).all().map(row => [row.id, row.position]));
    } finally {
        db.close();
    }
}

function errorCode(run: () => void): string {
    try {
        run();
        return "none";
    } catch (error) {
        return (error as { code?: string }).code ?? "unknown";
    }
}

test("@core queue placement moves a task before and after targets, including first and last", () => {
    const store = openArcStore({ path: path(), ...identity });
    const tasks = ["a", "b", "c", "d", "e"].map(title => store.createTask({ title }));
    const [a, b, c, d, e] = tasks as [typeof tasks[0], typeof tasks[0], typeof tasks[0], typeof tasks[0], typeof tasks[0]];
    for (const task of tasks) store.enqueueTask(task.id);
    const order = () => store.listQueue().items.map(task => task.title).join("");
    expect(order()).toBe("abcde");
    store.moveQueuedTaskTo(e.id, b.id, "before");
    expect(order()).toBe("aebcd");
    store.moveQueuedTaskTo(a.id, d.id, "after");
    expect(order()).toBe("ebcda");
    store.moveQueuedTaskTo(a.id, b.id, "before");
    expect(order()).toBe("eabcd");
    store.moveQueuedTaskTo(e.id, d.id, "after");
    expect(order()).toBe("abcde");
    store.moveQueuedTaskTo(b.id, a.id, "before");
    expect(order()).toBe("bacde");
    store.moveQueuedTaskTo(b.id, a.id, "after");
    expect(order()).toBe("abcde");
    store.moveQueuedTaskTo(a.id, c.id, "after");
    expect(order()).toBe("bcade");
    store.moveQueuedTaskTo(a.id, c.id, "before");
    expect(order()).toBe("bacde");
    store.close();
});

test("@core queue placement moves across a gap in both directions", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const tasks = ["a", "b", "c", "d", "e"].map(title => store.createTask({ title }));
    const [a, d] = [tasks[0]!, tasks[3]!];
    for (const task of tasks) store.enqueueTask(task.id);
    const order = () => store.listQueue().items.map(task => task.title).join("");
    const positions = queuePositions(file);
    store.moveQueuedTaskTo(a.id, d.id, "before");
    expect(order()).toBe("bcade");
    expect(new Set(queuePositions(file).values())).toEqual(new Set(positions.values()));
    store.moveQueuedTaskTo(a.id, tasks[1]!.id, "before");
    expect(order()).toBe("abcde");
    store.moveQueuedTaskTo(d.id, a.id, "after");
    expect(order()).toBe("adbce");
    expect(new Set(queuePositions(file).values())).toEqual(new Set(positions.values()));
    store.close();
});

test("@core queue placement keeps every position outside the rotation", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const tasks = ["a", "b", "c", "d", "e", "f"].map(title => store.createTask({ title }));
    for (const task of tasks) store.enqueueTask(task.id);
    const before = queuePositions(file);
    const [a, b, d, f] = [tasks[0]!, tasks[1]!, tasks[3]!, tasks[5]!];
    store.moveQueuedTaskTo(f.id, b.id, "before");
    const after = queuePositions(file);
    expect(store.listQueue().items.map(task => task.title).join("")).toBe("afbcde");
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    expect(new Set(after.values())).toEqual(new Set(before.values()));
    expect(after.get(f.number)).toBe(before.get(b.number));
    expect(after.get(b.number)).toBe(before.get(tasks[2]!.number));
    expect(after.get(d.number)).toBe(before.get(tasks[4]!.number));
    expect(after.get(a.number)).toBe(before.get(a.number));
    store.close();
});

test("@core filtered queue placement reorders only that project's tasks", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const alpha = store.createProject({ name: "Alpha" });
    const beta = store.createProject({ name: "Beta" });
    const names = ["a1", "b1", "a2", "b2", "a3", "b3"];
    const pairs = names.map((title, index) => store.createTask({ title, project: index % 2 === 0 ? alpha.key : beta.key }));
    for (const task of pairs) store.enqueueTask(task.id);
    const [a1, b1, a2, b2, a3, b3] = pairs as [typeof pairs[0], typeof pairs[0], typeof pairs[0], typeof pairs[0], typeof pairs[0], typeof pairs[0]];
    const order = () => store.listQueue().items.map(task => task.title).join(" ");
    expect(order()).toBe("a1 b1 a2 b2 a3 b3");
    const before = queuePositions(file);
    store.moveQueuedTaskTo(a3.id, a1.id, "before", alpha.key);
    expect(order()).toBe("a3 b1 a1 b2 a2 b3");
    expect(store.listQueue({ project: alpha.key }).items.map(task => task.title)).toEqual(["a3", "a1", "a2"]);
    const after = queuePositions(file);
    for (const task of [b1, b2, b3]) expect(after.get(task.number)).toBe(before.get(task.number));
    expect(after.get(a3.number)).toBe(before.get(a1.number));
    expect(after.get(a1.number)).toBe(before.get(a2.number));
    expect(after.get(a2.number)).toBe(before.get(a3.number));
    store.moveQueuedTaskTo(a2.id, a3.id, "after", alpha.key);
    expect(order()).toBe("a3 b1 a2 b2 a1 b3");
    store.moveQueuedTaskTo(a3.id, a2.id, "before", alpha.key);
    expect(order()).toBe("a3 b1 a2 b2 a1 b3");
    expect(store.listQueue({ project: alpha.key }).items.map(task => task.title)).toEqual(["a3", "a2", "a1"]);
    store.moveQueuedTaskTo(a3.id, a1.id, "after", alpha.key);
    expect(order()).toBe("a2 b1 a1 b2 a3 b3");
    expect(store.listQueue({ project: alpha.key }).items.map(task => task.title)).toEqual(["a2", "a1", "a3"]);
    store.close();
});

test("@core queue placement succeeds without moving when the task already holds the place", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const alpha = store.createProject({ name: "Alpha" });
    const beta = store.createProject({ name: "Beta" });
    const first = store.createTask({ title: "First", project: alpha.key });
    const before = store.createTask({ title: "Before", project: beta.key });
    const second = store.createTask({ title: "Second", project: alpha.key });
    for (const task of [first, before, second]) store.enqueueTask(task.id);
    const positions = queuePositions(file);
    store.moveQueuedTaskTo(first.id, second.id, "before");
    store.moveQueuedTaskTo(first.id, second.id, "before", alpha.key);
    store.moveQueuedTaskTo(first.id, before.id, "before");
    expect(store.listQueue().items.map(task => task.title)).toEqual(["First", "Before", "Second"]);
    expect(queuePositions(file)).toEqual(positions);
    store.close();
});

test("@core queue placement refuses more than 25 touched tasks without changing the queue", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const tasks = Array.from({ length: 26 }, (_, index) => store.createTask({ title: `T${index}` }));
    for (const task of tasks) store.enqueueTask(task.id);
    const before = queuePositions(file);
    expect(errorCode(() => store.moveQueuedTaskTo(tasks[0]!.id, tasks[25]!.id, "after"))).toBe("invalid_request");
    expect(store.listQueue().items.map(task => task.title)).toEqual(tasks.map(task => task.title));
    expect(queuePositions(file)).toEqual(before);
    expect(errorCode(() => store.moveQueuedTaskTo(tasks[25]!.id, tasks[0]!.id, "before"))).toBe("invalid_request");
    expect(store.listQueue().items.map(task => task.title)).toEqual(tasks.map(task => task.title));
    expect(queuePositions(file)).toEqual(before);
    store.moveQueuedTaskTo(tasks[24]!.id, tasks[0]!.id, "before");
    expect(store.listQueue().items[0]!.title).toBe("T24");
    expect(store.listQueue().items).toHaveLength(26);
    store.close();

    const filteredFile = path();
    const filtered = openArcStore({ path: filteredFile, ...identity });
    const alpha = filtered.createProject({ name: "Alpha" });
    const beta = filtered.createProject({ name: "Beta" });
    const alphaTasks = Array.from({ length: 26 }, (_, index) => filtered.createTask({ title: `A${index}`, project: alpha.key }));
    const betaTasks = Array.from({ length: 26 }, (_, index) => filtered.createTask({ title: `B${index}`, project: beta.key }));
    alphaTasks.forEach((task, index) => {
        filtered.enqueueTask(task.id);
        filtered.enqueueTask(betaTasks[index]!.id);
    });
    const filteredBefore = queuePositions(filteredFile);
    expect(errorCode(() => filtered.moveQueuedTaskTo(alphaTasks[25]!.id, alphaTasks[0]!.id, "before", alpha.key))).toBe("invalid_request");
    expect(queuePositions(filteredFile)).toEqual(filteredBefore);
    expect(filtered.listQueue({ project: alpha.key }).items.map(task => task.title)).toEqual(alphaTasks.map(task => task.title));
    filtered.moveQueuedTaskTo(alphaTasks[0]!.id, alphaTasks[24]!.id, "after", alpha.key);
    expect(filtered.listQueue({ project: alpha.key }).items.map(task => task.title)).toEqual([
        ...alphaTasks.slice(1, 25).map(task => task.title), alphaTasks[0]!.title, alphaTasks[25]!.title,
    ]);
    expect(filtered.listQueue({ project: beta.key }).items.map(task => task.title)).toEqual(betaTasks.map(task => task.title));
    filtered.close();
});

test("@core queue placement reports the move error classes for invalid targets", () => {
    const store = openArcStore({ path: path(), ...identity });
    const alpha = store.createProject({ name: "Alpha" });
    const beta = store.createProject({ name: "Beta" });
    const first = store.createTask({ title: "First", project: alpha.key });
    const second = store.createTask({ title: "Second", project: alpha.key });
    const other = store.createTask({ title: "Other", project: beta.key });
    const loose = store.createTask({ title: "Loose" });
    const todo = store.createTodo({ title: "Todo" });
    for (const task of [first, second, other]) store.enqueueTask(task.id);
    expect(errorCode(() => store.moveQueuedTaskTo(loose.id, first.id, "before"))).toBe("not_found");
    expect(errorCode(() => store.moveQueuedTaskTo(first.id, loose.id, "before"))).toBe("not_found");
    expect(errorCode(() => store.moveQueuedTaskTo(first.id, todo.id, "before"))).toBe("invalid_request");
    expect(errorCode(() => store.moveQueuedTaskTo(first.id, first.id, "before"))).toBe("invalid_request");
    expect(errorCode(() => store.moveQueuedTaskTo(first.id, other.id, "before", alpha.key))).toBe("invalid_request");
    expect(errorCode(() => store.moveQueuedTaskTo(other.id, first.id, "before", alpha.key))).toBe("invalid_request");
    expect(errorCode(() => store.moveQueuedTaskTo(first.id, second.id, "before", "Missing"))).toBe("not_found");
    expect(errorCode(() => store.moveQueuedTaskTo(first.id, second.id, "sideways" as "before"))).toBe("invalid_request");
    expect(store.listQueue().items.map(task => task.title)).toEqual(["First", "Second", "Other"]);
    store.close();
});

test("@core queue placement persists through close and reopen", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const tasks = ["a", "b", "c", "d"].map(title => store.createTask({ title }));
    for (const task of tasks) store.enqueueTask(task.id);
    store.moveQueuedTaskTo(tasks[3]!.id, tasks[0]!.id, "before");
    store.moveQueuedTaskTo(tasks[1]!.id, tasks[2]!.id, "after");
    const order = store.listQueue().items.map(task => task.title);
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.listQueue().items.map(task => task.title)).toEqual(order);
    expect(order).toEqual(["d", "a", "c", "b"]);
    store.close();
});
