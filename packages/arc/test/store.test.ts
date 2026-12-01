import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index";

const dirs: string[] = [];
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-store-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const identity = { account: "nash", place: "mbp" };

test("@core persists projects, tasks, todos and sessions across reopen", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const project = store.createProject({ name: "Ship", brief: "brief" });
    expect(project.status).toBe("planned");
    const task = store.createTask({ title: "One", body: "body", project: "Ship", createdSession: "s1" });
    const todo = store.createTodo({ title: "Two" });
    expect(task).toMatchObject({ id: "nash/mbp/1", shortId: "mbp-1", number: 1, kind: "task", status: "draft", priority: 0, project: project.key });
    expect(todo).toMatchObject({ id: "nash/mbp/2", kind: "todo", status: "ready", project: null, parent: null });
    store.recordSession(task.id, "s1");
    store.recordSession(task.shortId, "s1");
    store.updateTask(task.id, { title: "Changed", status: "ready" });
    store.updateTodo(todo.id, { status: "done" });
    store.updateProject(project.key, { brief: "changed" });
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.getTask(task.shortId)).toMatchObject({ title: "Changed", body: "body", status: "ready", createdSession: "s1" });
    expect(store.getTodo(todo.id)).toMatchObject({ status: "done" });
    expect(store.getProject("Ship")).toMatchObject({ key: project.key, brief: "changed" });
    expect(store.getTask("mbp-999")).toBeNull();
    expect(store.resolveTaskRef(task.id)).toBe(task.id);
    expect(store.resolveTaskRef(task.shortId)).toBe(task.id);
    expect(store.resolveTaskRef("else-1")).toBeNull();
    store.close();
    const db = new Database(file, { readonly: true });
    expect(db.query("SELECT COUNT(*) AS n FROM task_sessions").get()).toEqual({ n: 1 });
    db.close();
});

test("@core migration reopening is idempotent and store identity is fixed", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    store.createTask({ title: "kept" });
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.listTasks({}).items).toHaveLength(1);
    store.close();
    expect(() => openArcStore({ path: file, account: "other", place: "mbp" })).toThrow();
    expect(() => openArcStore({ path: file, account: "nash", place: "other" })).toThrow();
    expect(() => openArcStore({ path: path(), account: "bad-name", place: "mbp" })).toThrow();
    expect(() => openArcStore({ path: path(), account: "nash", place: "Bad" })).toThrow();
});

test("@core validates parent relationships, projects and todo writes", () => {
    const store = openArcStore({ path: path(), ...identity });
    const a = store.createProject({ name: "A" });
    const b = store.createProject({ name: "B" });
    const root = store.createTask({ title: "root", project: a.key });
    const child = store.createTask({ title: "child", parent: root.shortId });
    const todo = store.createTodo({ title: "todo" });
    expect(child.parent).toBe(root.id);
    expect(() => store.createTask({ title: "deep", parent: child.id })).toThrow();
    expect(() => store.createTask({ title: "wrong project", parent: root.id, project: b.key })).toThrow();
    expect(() => store.createTask({ title: "todo parent", parent: todo.id })).toThrow();
    expect(() => store.updateTask(root.id, { parent: child.id })).toThrow();
    expect(() => store.updateTask(child.id, { project: b.key })).toThrow();
    expect(() => store.createTodo({ title: "bad", status: "blocked" } as never)).toThrow();
    expect(() => store.createTodo({ title: "bad", project: a.key } as never)).toThrow();
    expect(() => store.updateTodo(todo.id, { parent: root.id } as never)).toThrow();
    expect(() => store.createTask({ title: "bad", priority: 6 })).toThrow();
    expect(() => store.updateTask("mbp-999", { title: "missing" })).toThrow();
    store.close();
});

test("@core pages filtered lists without duplicates and supports archive and order", () => {
    const store = openArcStore({ path: path(), ...identity });
    const project = store.createProject({ name: "A" });
    const parent = store.createTask({ title: "parent", project: project.key });
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
        ids.push(store.createTask({ title: `child ${i}`, parent: parent.id, status: "ready" }).id);
    }
    store.createTodo({ title: "todo" });
    store.archiveTask(ids[2]!);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
        const page = store.listTasks({ limit: 2, cursor, project: project.key, parent: parent.id, status: "ready", kind: "task", order: "oldest" });
        seen.push(...page.items.map(item => item.id));
        cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(ids.filter(id => id !== ids[2]));
    expect(store.listTasks({ project: "A", parent: parent.id, includeArchived: true, order: "oldest" }).items.map(item => item.id)).toEqual(ids);
    expect(store.listTasks({ project: "A", parent: parent.id, includeArchived: true, order: "newest" }).items.map(item => item.id)).toEqual([...ids].reverse());
    store.archiveProject(project.key);
    expect(store.listProjects({}).items.map(item => item.name)).toEqual(["Personal"]);
    expect(store.listProjects({ includeArchived: true }).items.map(item => item.key)).toEqual([project.key, store.getProject("Personal")!.key]);
    store.close();
});
