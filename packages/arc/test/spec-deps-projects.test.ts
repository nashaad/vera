import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";

const dirs: string[] = [];
function openStore() {
    const dir = mkdtempSync(join(tmpdir(), "arc-spec-projects-"));
    dirs.push(dir);
    return openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core adding a dependency preserves task fields", () => {
    const store = openStore();
    try {
        const base = store.createTask({ title: "Secure the mast" });
        const task = store.createTask({ title: "Hoist the sails", body: "Before sunset", topic: "rigging", priority: 2 });
        store.addDependency(task.id, base.id);
        expect(store.getTask(task.id)).toMatchObject({ title: "Hoist the sails", body: "Before sunset", topic: "rigging", priority: 2 });
        expect(store.listDependencies(task.id).items.map(item => item.id)).toEqual([base.id]);
    } finally {
        store.close();
    }
});

test("@core project names retain display text and reject duplicates and blanks", () => {
    const store = openStore();
    try {
        const project = store.createProject({ name: "Crow's Nest" });
        expect(project.name).toBe("Crow's Nest");
        expect(() => store.createProject({ name: "Crow's Nest" })).toThrow();
        expect(() => store.createProject({ name: "   " })).toThrow();
        expect(store.listProjects().items.map(item => item.key)).toEqual([project.key, store.getProject("Personal")!.key]);
    } finally {
        store.close();
    }
});

test("@core unknown project creation leaves no task or consumed task number", () => {
    const store = openStore();
    try {
        expect(() => store.createTask({ title: "invalid", project: "missing" })).toThrow();
        expect(store.listTasks().items).toEqual([]);
        expect(store.createTask({ title: "valid" }).number).toBe(1);
    } finally {
        store.close();
    }
});

test("@core archived project retains its task association", () => {
    const store = openStore();
    try {
        const project = store.createProject({ name: "deck" });
        const task = store.createTask({ title: "task", project: project.key });
        store.archiveProject(project.key);
        expect(store.listProjects().items.map(item => item.name)).toEqual(["Personal"]);
        expect(store.listProjects({ includeArchived: true }).items.map(item => item.key)).toEqual([project.key, store.getProject("Personal")!.key]);
        expect(store.getTask(task.id)?.project).toBe(project.key);
    } finally {
        store.close();
    }
});

test("@core task lists filter project and assignee including unset values", () => {
    const store = openStore();
    try {
        const project = store.createProject({ name: "deck" });
        const assignedProject = store.createTask({ title: "project", project: project.key });
        const loose = store.createTask({ title: "loose" });
        const assigned = store.createTask({ title: "assigned", assignee: "crew/first-mate" });
        const ids = (options: Parameters<typeof store.listTasks>[0]) => store.listTasks(options).items.map(item => item.id).sort();
        expect(ids({ project: project.key })).toEqual([assignedProject.id]);
        expect(ids({ project: null })).toEqual([]);
        expect(ids({ project: "Personal" })).toEqual([loose.id, assigned.id].sort());
        expect(ids({ assignee: "crew/first-mate" })).toEqual([assigned.id]);
        expect(ids({ assignee: null })).toEqual([assignedProject.id, loose.id].sort());
    } finally {
        store.close();
    }
});

test("@core assignment can be cleared without changing other fields", () => {
    const store = openStore();
    try {
        const task = store.createTask({ title: "Inspect cargo", assignee: "crew/first-mate" });
        expect(store.updateTask(task.id, { assignee: null })).toMatchObject({ title: "Inspect cargo", assignee: null });
        expect(store.getTask(task.id)?.assignee).toBeNull();
    } finally {
        store.close();
    }
});

test("@core todos can be checked and unchecked without claiming", () => {
    const store = openStore();
    try {
        const todo = store.createTodo({ title: "Trim the sails" });
        expect(store.updateTodo(todo.id, { status: "done" }).status).toBe("done");
        expect(store.updateTodo(todo.id, { status: "ready" }).status).toBe("ready");
        const task = store.createTask({ title: "work" });
        expect(() => store.updateTodo(task.id, { status: "done" })).toThrow();
        expect(store.getTask(task.id)?.status).toBe("draft");
    } finally {
        store.close();
    }
});
