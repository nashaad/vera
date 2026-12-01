import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runArcOperation } from "../src/index.ts";
import type { ArcOperationPorts } from "../src/index.ts";

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
    const dir = mkdtempSync(join(tmpdir(), "arc-task-session-filters-"));
    dirs.push(dir);
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    return { store, ports };
}

test("@core open-only filters terminal tasks and preserves paging and counts", () => {
    const { store } = setup();
    try {
        const ready = store.createTask({ title: "ready", status: "ready" });
        const blocked = store.createTask({ title: "blocked", status: "blocked" });
        store.createTask({ title: "done", status: "done" });
        store.createTask({ title: "failed", status: "failed" });
        const page = store.listTasks({ openOnly: true, order: "oldest", limit: 1 });
        expect(page.items.map(item => item.id)).toEqual([ready.id]);
        expect(store.listTasks({ openOnly: true, order: "oldest", limit: 1, cursor: page.nextCursor }).items.map(item => item.id)).toEqual([blocked.id]);
        expect(store.countTasks({ openOnly: true }, "status").groups).toEqual([{ key: "ready", count: 1 }, { key: "blocked", count: 1 }]);
        expect(store.listTasks({ openOnly: false }).items).toHaveLength(4);
        expect(() => store.listTasks({ order: "oldest", cursor: page.nextCursor })).toThrow("Invalid page cursor");
    } finally { store.close(); }
});

test("@core session filter matches recorded touches rather than creation metadata", () => {
    const { store, ports } = setup();
    try {
        const touched = store.createTask({ title: "touched" });
        store.createTask({ title: "created", createdSession: "crew" });
        store.recordSession(touched.id, "crew");
        store.recordSession(touched.id, "other");
        expect(store.listTasks({ session: "crew" }).items.map(item => item.id)).toEqual([touched.id]);
        expect(store.countTasks({ session: "crew" }, "status").groups).toEqual([{ key: "draft", count: 1 }]);
        expect(runArcOperation(ports, "list_tasks", { options: { session: "crew" } })).toMatchObject({ items: [{ id: touched.id }] });
        const firstTodo = store.createTodo({ title: "todo first" });
        const secondTodo = store.createTodo({ title: "todo second" });
        const doneTodo = store.createTodo({ title: "todo done", status: "done" });
        for (const todo of [firstTodo, secondTodo, doneTodo]) store.recordSession(todo.id, "crew");
        const todoOptions = { session: "crew", openOnly: true, status: "ready" as const, order: "oldest" as const, limit: 1 };
        const todoPage = store.listTodos(todoOptions);
        expect(todoPage.items.map(item => item.id)).toEqual([firstTodo.id]);
        expect(store.listTodos({ ...todoOptions, cursor: todoPage.nextCursor }).items.map(item => item.id)).toEqual([secondTodo.id]);
        expect(store.countTodos(todoOptions, "status").groups).toEqual([{ key: "ready", count: 2 }]);
        expect(store.countTodos({ ...todoOptions, status: "done" }, "status").groups).toEqual([]);
        expect(store.listTasks({ session: "🦜".repeat(200) }).items).toEqual([]);
        expect(() => store.listTasks({ session: "🦜".repeat(201) })).toThrow("session exceeds 200 characters");
        expect(runArcOperation(ports, "list_tasks", { options: { session: "🦜".repeat(201) } })).toMatchObject({ code: "too_large" });
        for (const options of [{ session: 1 }, { openOnly: "yes" }]) {
            expect(runArcOperation(ports, "list_tasks", { options })).toMatchObject({ code: "invalid_request" });
        }
        expect(() => store.listTasks({ session: 1 as never })).toThrow();
        expect(() => store.countTasks({ openOnly: 1 as never }, "status")).toThrow();
    } finally { store.close(); }
});

test("@core combined session, open and status filters bind list and count cursors", () => {
    const { store } = setup();
    try {
        const first = store.createTask({ title: "first", status: "ready", topic: "deck" });
        const second = store.createTask({ title: "second", status: "ready", topic: "deck" });
        const other = store.createTask({ title: "other", status: "blocked", topic: "deck" });
        for (const task of [first, second, other]) store.recordSession(task.id, "crew");
        const options = { session: "crew", openOnly: true, status: "ready" as const, topic: "deck", order: "oldest" as const, limit: 1 };
        const page = store.listTasks(options);
        expect(page.items.map(item => item.id)).toEqual([first.id]);
        expect(store.listTasks({ ...options, cursor: page.nextCursor }).items.map(item => item.id)).toEqual([second.id]);
        expect(store.countTasks(options, "status").groups).toEqual([{ key: "ready", count: 2 }]);
        expect(store.listTasks({ ...options, status: "done" }).items).toEqual([]);
        expect(() => store.listTasks({ ...options, session: "other", cursor: page.nextCursor })).toThrow("Invalid page cursor");
        const countPage = store.countTasks({ session: "crew", openOnly: true, limit: 1 }, "status");
        expect(countPage.groups).toEqual([{ key: "ready", count: 2 }]);
        expect(store.countTasks({ session: "crew", openOnly: true, limit: 1, cursor: countPage.nextCursor }, "status").groups).toEqual([{ key: "blocked", count: 1 }]);
        expect(() => store.countTasks({ session: "other", openOnly: true, cursor: countPage.nextCursor }, "status")).toThrow("Invalid page cursor");
    } finally { store.close(); }
});

test("@core task lists and counts default to tasks while explicit kinds and todos remain distinct", () => {
    const { store } = setup();
    try {
        const task = store.createTask({ title: "task", status: "ready" });
        const todo = store.createTodo({ title: "todo" });
        expect(store.listTasks().items.map(item => item.id)).toEqual([task.id]);
        expect(store.countTasks({}, "status").groups).toEqual([{ key: "ready", count: 1 }]);
        expect(store.listTasks({ kind: "todo" }).items.map(item => item.id)).toEqual([todo.id]);
        expect(store.countTasks({ kind: "todo" }, "status").groups).toEqual([{ key: "ready", count: 1 }]);
        expect(store.listTodos().items.map(item => item.id)).toEqual([todo.id]);
        expect(store.countTodos({}, "status").groups).toEqual([{ key: "ready", count: 1 }]);
        store.createTask({ title: "another", status: "blocked" });
        const page = store.listTasks({ limit: 1 });
        expect(store.listTasks({ kind: "task", limit: 1, cursor: page.nextCursor }).items).toHaveLength(1);
        expect(() => store.listTasks({ kind: "todo", cursor: page.nextCursor })).toThrow("Invalid page cursor");
        const counts = store.countTasks({ limit: 1 }, "status");
        expect(store.countTasks({ kind: "task", limit: 1, cursor: counts.nextCursor }, "status").groups).toHaveLength(1);
        expect(() => store.countTasks({ kind: "todo", cursor: counts.nextCursor }, "status")).toThrow("Invalid page cursor");
    } finally { store.close(); }
});
