import { afterEach, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";
import type { ArcStore, ArcTaskSummary, Page, TaskGroupBy, TaskGroupCount, TaskGroupPage, TaskListOptions, TodoGroupBy } from "../src/types.ts";

const dirs: string[] = [];

function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-aggregates-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}

afterEach(() => {
    setSystemTime();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function allTasks(store: ArcStore, options: TaskListOptions, todos = false): ArcTaskSummary[] {
    const result: ArcTaskSummary[] = [];
    let cursor: string | null = null;
    do {
        const page: Page<ArcTaskSummary> = todos ? store.listTodos({ ...options, limit: 2, cursor, order: "oldest" })
            : store.listTasks({ ...options, limit: 2, cursor, order: "oldest" });
        result.push(...page.items);
        cursor = page.nextCursor;
        if (result.length > 100) throw new Error("Repeated page");
    } while (cursor);
    return result;
}

function groups(rows: ArcTaskSummary[], by: TaskGroupBy): Record<string, number> {
    const result: Record<string, number> = {};
    for (const row of rows) {
        const key = JSON.stringify(by === "project" ? row.project : row[by]);
        result[key] = (result[key] ?? 0) + 1;
    }
    return result;
}

function counts(rows: TaskGroupCount[]): Record<string, number> {
    return Object.fromEntries(rows.map(row => [JSON.stringify(row.key), row.count]));
}

function allGroups(store: ArcStore, options: TaskListOptions, groupBy: TaskGroupBy, todos = false): TaskGroupCount[] {
    const result: TaskGroupCount[] = [];
    let cursor: string | null = null;
    do {
        const page: TaskGroupPage = todos
            ? store.countTodos({ ...options, limit: 2, cursor }, groupBy as TodoGroupBy)
            : store.countTasks({ ...options, limit: 2, cursor }, groupBy);
        result.push(...page.groups);
        cursor = page.nextCursor;
        if (result.length > 300) throw new Error("Repeated group page");
    } while (cursor);
    return result;
}

test("@core grouped counts match filtered task and todo pages", () => {
    const file = path();
    const now = Date.parse("2026-02-01T12:00:00.000Z");
    setSystemTime(now - 10000);
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    try {
        const alpha = store.createProject({ name: "Alpha" });
        const beta = store.createProject({ name: "Beta" });
        const parent = store.createTask({ title: "needle parent", status: "in_progress", project: alpha.key,
            priority: 1, topic: "Core%", assignee: "sam", dueAt: new Date(now - 1).toISOString() });
        store.createTask({ title: "needle child", status: "done", parent: parent.id, priority: 2 });
        store.createTask({ title: "other", status: "blocked", project: beta.key, topic: "Core%" }, { author: { kind: "session", sessionId: "worker" } });
        store.createTask({ title: "unprojected", status: "ready" }, { author: { kind: "import" } });
        const archived = store.createTask({ title: "needle archived", status: "ready", project: beta.key });
        store.archiveTask(archived.id);
        store.createTodo({ title: "needle todo", status: "ready", priority: 1 });
        store.createTodo({ title: "done todo", status: "done" });
        store.addComment(parent.id, { body: "decision", commentKind: "decided" });
        const db = new Database(file);
        db.query("INSERT INTO aliases (old_id, task_id) SELECT ?, id FROM tasks WHERE number = ? AND place = ?")
            .run("old-parent", parent.number, "mbp");
        db.close();
        setSystemTime(now);
        const filters: TaskListOptions[] = [
            {}, { kind: "task" }, { kind: "todo" }, { status: "ready" }, { includeArchived: true },
            { project: alpha.key }, { project: "Alpha" }, { project: null }, { parent: parent.id },
            { parent: "old-parent" }, { parent: null }, { q: "needle" }, { topic: "Core%" },
            { assignee: "sam" }, { assignee: null }, { commentKind: "decided" }, { maxPriority: 2 },
            { staleAfterMs: 5000 }, { overdue: true }, { createdByMe: true },
            { project: "Alpha", parent: parent.id, q: "child", includeArchived: true },
            { kind: "task", overdue: true, createdByMe: true, maxPriority: 2 },
        ];
        for (const filter of filters) {
            const listed = allTasks(store, filter);
            for (const groupBy of ["status", "project", "place"] as const) {
                expect(counts(allGroups(store, filter, groupBy))).toEqual(groups(listed, groupBy));
            }
        }
        for (const filter of [{}, { status: "ready" }, { q: "needle" }, { createdByMe: true }] as TaskListOptions[]) {
            const listed = allTasks(store, filter, true);
            for (const groupBy of ["status", "place"] as const) {
                expect(counts(allGroups(store, filter, groupBy, true))).toEqual(groups(listed, groupBy));
            }
        }
        expect(store.countTasks({ q: "not present" }, "project")).toEqual({ groups: [], nextCursor: null });
        expect(store.countTasks({ project: null }, "project")).toEqual({ groups: [], nextCursor: null });
        expect(store.countTasks({ project: "Personal" }, "project")).toEqual({ groups: [{ key: store.getProject("Personal")!.key, count: 1, label: "Personal" }], nextCursor: null });
        expect(() => store.countTasks({ project: "missing" }, "status")).toThrow("Project not found: missing");
        expect(() => store.countTasks({ parent: "missing" }, "status")).toThrow("Parent task not found: missing");
        expect(() => store.countTasks({}, "wrong" as never)).toThrow("Invalid task grouping");
        expect(() => store.countTodos({}, "project" as never)).toThrow("Invalid todo grouping");
        expect(() => store.countTodos({ kind: "task" }, "status")).toThrow("Invalid todo kind filter");
        const otherPlace = new Database(file);
        otherPlace.query(`INSERT INTO tasks (place, number, kind, title, status, priority, created_at, updated_at)
            VALUES ('mini', 1, 'task', 'elsewhere', 'ready', 0, '2026-01-01', '2026-01-01')`).run();
        otherPlace.close();
        expect(store.countTasks({}, "place")).toEqual({ groups: [{ key: "mbp", count: 4 }], nextCursor: null });
    } finally {
        store.close();
    }
});

test("@core project count labels reflect current names across pages", () => {
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    try {
        const alpha = store.createProject({ name: "Alpha" });
        const beta = store.createProject({ name: "Beta" });
        store.createTask({ title: "unprojected" });
        store.createTask({ title: "alpha", project: alpha.key });
        store.createTask({ title: "beta", project: beta.key });
        const first = store.countTasks({ limit: 1 }, "project");
        expect(first.groups).toEqual([{ key: store.getProject("Personal")!.key, count: 1, label: "Personal" }]);
        const second = store.countTasks({ limit: 1, cursor: first.nextCursor }, "project");
        expect(second.groups).toEqual([{ key: alpha.key, count: 1, label: "Alpha" }]);
        store.updateProject(beta.key, { name: "Renamed" });
        expect(store.countTasks({ limit: 1, cursor: second.nextCursor }, "project"))
            .toEqual({ groups: [{ key: beta.key, count: 1, label: "Renamed" }], nextCursor: null });
        expect(store.countTasks({}, "status").groups.every(group => !Object.hasOwn(group, "label"))).toBe(true);
        expect(store.countTasks({}, "place").groups.every(group => !Object.hasOwn(group, "label"))).toBe(true);
        expect(() => store.countTasks({ project: "missing", q: "absent" }, "project"))
            .toThrow("Project not found: missing");
        expect(() => store.countTasks({ parent: "missing", q: "absent" }, "project"))
            .toThrow("Parent task not found: missing");
    } finally {
        store.close();
    }
});

test("@core grouped counts page more than 200 projects and match filtered rows", () => {
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    try {
        store.createTask({ title: "batch unprojected" });
        const projectKeys: number[] = [];
        for (let i = 0; i < 211; i++) {
            const project = store.createProject({ name: `Project ${i}` });
            projectKeys.push(project.key);
            store.createTask({ title: `batch ${i}`, project: project.key });
            if (i % 25 === 0) store.createTask({ title: `batch extra ${i}`, project: project.key });
        }
        store.createTask({ title: "excluded", project: projectKeys[0] });
        const archived = store.createTask({ title: "batch archived", project: projectKeys[1] });
        store.archiveTask(archived.id);
        const options: TaskListOptions = { q: "batch", kind: "task" };
        const defaultPage = store.countTasks(options, "project");
        expect(defaultPage.groups).toHaveLength(50);
        expect(defaultPage.groups[0]).toEqual({ key: store.getProject("Personal")!.key, count: 1, label: "Personal" });
        expect(defaultPage.nextCursor).not.toBeNull();
        const first = store.countTasks({ ...options, limit: 1000 }, "project");
        expect(first.groups).toHaveLength(200);
        expect(first.nextCursor).not.toBeNull();
        const second = store.countTasks({ ...options, limit: 200, cursor: first.nextCursor }, "project");
        expect(second.groups).toHaveLength(12);
        expect(second.nextCursor).toBeNull();
        const combined = [...first.groups, ...second.groups];
        expect(combined.map(group => group.key)).toEqual([store.getProject("Personal")!.key, ...projectKeys]);
        expect(combined.map(group => group.label)).toEqual(["Personal", ...projectKeys.map((_, i) => `Project ${i}`)]);
        const listed: ArcTaskSummary[] = [];
        let cursor: string | null = null;
        do {
            const page: Page<ArcTaskSummary> = store.listTasks({ ...options, limit: 37, cursor });
            listed.push(...page.items);
            cursor = page.nextCursor;
            if (listed.length > 300) throw new Error("Repeated task page");
        } while (cursor);
        expect(counts(combined)).toEqual(groups(listed, "project"));
        expect(combined.reduce((sum, group) => sum + group.count, 0)).toBe(listed.length);
        const nullOnly = store.countTasks({ ...options, limit: 1 }, "project");
        expect(nullOnly.groups).toEqual([{ key: store.getProject("Personal")!.key, count: 1, label: "Personal" }]);
        expect(store.countTasks({ ...options, limit: 1, cursor: nullOnly.nextCursor }, "project").groups[0]?.key)
            .toBe(projectKeys[0]);
    } finally {
        store.close();
    }
});

test("@core grouped count cursors use lifecycle order and reject different queries", () => {
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    try {
        for (const status of ["done", "blocked", "failed", "ready", "review", "draft", "in_progress"] as const) {
            store.createTask({ title: status, status });
        }
        store.createTodo({ title: "done todo", status: "done" });
        store.createTodo({ title: "ready todo", status: "ready" });
        expect(allGroups(store, {}, "status").map(group => group.key))
            .toEqual(["draft", "ready", "in_progress", "blocked", "review", "done", "failed"]);
        expect(allGroups(store, {}, "status", true)).toEqual([{ key: "ready", count: 1 }, { key: "done", count: 1 }]);
        const first = store.countTasks({ limit: 1 }, "status");
        expect(first.groups).toEqual([{ key: "draft", count: 1 }]);
        expect(store.countTasks({ limit: 2, cursor: first.nextCursor }, "status").groups)
            .toEqual([{ key: "ready", count: 1 }, { key: "in_progress", count: 1 }]);
        const todoFirst = store.countTodos({ limit: 1 }, "status");
        expect(store.countTodos({ limit: 1, cursor: todoFirst.nextCursor }, "status"))
            .toEqual({ groups: [{ key: "done", count: 1 }], nextCursor: null });
        for (const limit of [0, -1, 1.5, NaN, Infinity]) {
            expect(() => store.countTasks({ limit }, "status")).toThrow("Invalid page limit");
            expect(() => store.countTodos({ limit }, "status")).toThrow("Invalid page limit");
        }
        expect(() => store.countTasks({ cursor: first.nextCursor }, "project")).toThrow("Invalid page cursor");
        expect(() => store.countTasks({ q: "draft", cursor: first.nextCursor }, "status")).toThrow("Invalid page cursor");
        expect(() => store.countTodos({ cursor: first.nextCursor }, "status")).toThrow("Invalid page cursor");
        expect(() => store.countTasks({ cursor: "bad" }, "status")).toThrow("Invalid page cursor");
        expect(() => store.countTasks({ cursor: "x".repeat(2049) }, "status")).toThrow("Invalid page cursor");
        const decoded = JSON.parse(Buffer.from(first.nextCursor!, "base64url").toString()) as { key: unknown };
        decoded.key = "not-a-status";
        const bad = Buffer.from(JSON.stringify(decoded)).toString("base64url");
        expect(() => store.countTasks({ cursor: bad }, "status")).toThrow("Invalid page cursor");
        const otherPlace = openArcStore({ path: path(), account: "nash", place: "mini" });
        try {
            expect(() => otherPlace.countTasks({ cursor: first.nextCursor }, "status")).toThrow("Invalid page cursor");
        } finally {
            otherPlace.close();
        }
    } finally {
        store.close();
    }
});

test("@core grouped count cursors retain overdue and stale cutoffs across pages", () => {
    const now = Date.parse("2026-02-01T12:00:00.000Z");
    setSystemTime(now - 10000);
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    try {
        const projects = [0, 1, 2].map(i => store.createProject({ name: `Project ${i}` }));
        for (let i = 0; i < projects.length; i++) {
            store.createTask({ title: `task ${i}`, project: projects[i]!.key, status: "in_progress",
                dueAt: new Date(now + (i === 2 ? 1000 : -1)).toISOString() });
        }
        setSystemTime(now);
        const options: TaskListOptions = { overdue: true, staleAfterMs: 5000, limit: 1 };
        const first = store.countTasks(options, "project");
        expect(first.groups).toEqual([{ key: projects[0]!.key, count: 1, label: "Project 0" }]);
        expect(first.nextCursor).not.toBeNull();
        setSystemTime(now + 2000);
        expect(store.countTasks({ ...options, cursor: first.nextCursor }, "project"))
            .toEqual({ groups: [{ key: projects[1]!.key, count: 1, label: "Project 1" }], nextCursor: null });
        const decoded = JSON.parse(Buffer.from(first.nextCursor!, "base64url").toString()) as { snapshot?: string };
        delete decoded.snapshot;
        const missingSnapshot = Buffer.from(JSON.stringify(decoded)).toString("base64url");
        expect(() => store.countTasks({ ...options, cursor: missingSnapshot }, "project")).toThrow("Invalid page cursor");
    } finally {
        store.close();
    }
});

test("@core counts and project progress each execute one SQL statement", () => {
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    try {
        const project = store.createProject({ name: "Project" });
        const parent = store.createTask({ title: "parent", project: project.key });
        store.createTask({ title: "child", parent: parent.id });
        store.createTask({ title: "done child", parent: parent.id, status: "done" });
        const db = contextOf(store).db;
        const original = db.query;
        let statements = 0;
        db.query = ((sql: string) => {
            statements++;
            return original.call(db, sql);
        }) as typeof db.query;
        try {
            const first = store.countTasks({ project: project.name, parent: parent.id, limit: 1 }, "status");
            expect(first.groups).toEqual([{ key: "draft", count: 1 }]);
            expect(first.nextCursor).not.toBeNull();
            expect(statements).toBe(1);
            statements = 0;
            expect(store.countTasks({ project: project.name, parent: parent.id, limit: 1, cursor: first.nextCursor }, "status"))
                .toEqual({ groups: [{ key: "done", count: 1 }], nextCursor: null });
            expect(statements).toBe(1);
            statements = 0;
            expect(store.projectProgress([project.name, project.key])).toEqual([
                { project: project.key, total: 3, done: 1 }, { project: project.key, total: 3, done: 1 },
            ]);
            expect(statements).toBe(1);
        } finally {
            db.query = original;
        }
    } finally {
        store.close();
    }
});

test("@core overdue and created-by-user filters use due boundaries and create-event authors", () => {
    const now = Date.parse("2026-02-01T12:00:00.000Z");
    setSystemTime(now - 10000);
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    try {
        const old = new Date(now - 1).toISOString();
        const first = store.createTask({ title: "first", status: "in_progress", dueAt: old, createdSession: "linked" });
        const second = store.createTask({ title: "second", status: "in_progress", dueAt: old });
        const session = store.createTask({ title: "session", status: "in_progress", dueAt: old }, { author: { kind: "session", sessionId: "writer" } });
        const imported = store.createTask({ title: "import", status: "in_progress", dueAt: old }, { author: { kind: "import" } });
        const boundary = store.createTask({ title: "boundary", status: "in_progress", dueAt: new Date(now).toISOString() });
        const future = store.createTask({ title: "future", status: "in_progress", dueAt: new Date(now + 1000).toISOString() });
        store.createTask({ title: "undated", status: "in_progress" });
        store.createTask({ title: "done", status: "done", dueAt: old });
        const archived = store.createTask({ title: "archived", status: "in_progress", dueAt: old });
        store.archiveTask(archived.id);
        store.updateTask(session.id, { title: "edited by user" });
        setSystemTime(now);
        expect(store.listTasks({ overdue: true, includeArchived: true, order: "oldest" }).items.map(row => row.id))
            .toEqual([first.id, second.id, session.id, imported.id]);
        expect(store.listTasks({ overdue: true, createdByMe: true, order: "oldest" }).items.map(row => row.id))
            .toEqual([first.id, second.id]);
        expect(store.countTasks({ overdue: true, createdByMe: true }, "status"))
            .toEqual({ groups: [{ key: "in_progress", count: 2 }], nextCursor: null });
        expect(store.listTasks({ createdByMe: true }).items.map(row => row.id)).not.toContain(session.id);
        expect(store.listTasks({ createdByMe: true }).items.map(row => row.id)).not.toContain(imported.id);
        expect(store.listTasks({ createdByMe: false }).items).toHaveLength(store.listTasks().items.length);
        expect(() => store.listTasks({ overdue: 1 as never })).toThrow("Invalid overdue filter");
        expect(() => store.countTasks({ createdByMe: "yes" as never }, "status")).toThrow("Invalid author filter");
        const page = store.listTasks({ overdue: true, staleAfterMs: 5000, order: "oldest", limit: 1 });
        expect(page.items.map(row => row.id)).toEqual([first.id]);
        setSystemTime(now + 2000);
        const remaining = allTasksAfter(store, page.nextCursor!);
        expect(remaining).toEqual([second.id, session.id, imported.id]);
        expect(remaining).not.toContain(boundary.id);
        expect(remaining).not.toContain(future.id);
        expect(() => store.listTasks({ overdue: false, staleAfterMs: 5000, order: "oldest", cursor: page.nextCursor })).toThrow();
    } finally {
        store.close();
    }
});

function allTasksAfter(store: ArcStore, firstCursor: string): string[] {
    const result: string[] = [];
    let cursor: string | null = firstCursor;
    while (cursor) {
        const page = store.listTasks({ overdue: true, staleAfterMs: 5000, order: "oldest", limit: 1, cursor });
        result.push(...page.items.map(row => row.id));
        cursor = page.nextCursor;
        if (result.length > 20) throw new Error("Repeated page");
    }
    return result;
}

test("@core project progress counts active tasks and sub-tasks in one bounded request", () => {
    const file = path();
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    try {
        const alpha = store.createProject({ name: "Alpha" });
        const empty = store.createProject({ name: "Empty" });
        const parent = store.createTask({ title: "parent", project: alpha.key, status: "ready" });
        store.createTask({ title: "child done", parent: parent.id, status: "done" });
        store.createTask({ title: "unassigned child", parent: parent.id, status: "done" });
        const archived = store.createTask({ title: "archived", project: alpha.key, status: "done" });
        store.archiveTask(archived.id);
        const archivedParent = store.createTask({ title: "archived parent", project: alpha.key, status: "ready" });
        store.createTask({ title: "active child", parent: archivedParent.id, status: "done" });
        store.archiveTask(archivedParent.id);
        expect(store.projectProgress([alpha.key, "Empty", "Alpha"])).toEqual([
            { project: alpha.key, total: 4, done: 3 },
            { project: empty.key, total: 0, done: 0 },
            { project: alpha.key, total: 4, done: 3 },
        ]);
        expect(store.projectProgress([])).toEqual([]);
        expect(store.projectProgress(Array(200).fill(empty.key))).toHaveLength(200);
        expect(() => store.projectProgress(Array(201).fill(empty.key))).toThrow("Invalid project references");
        expect(() => store.projectProgress([0])).toThrow("Invalid project reference");
        expect(() => store.projectProgress([""])).toThrow("Invalid project reference");
        expect(() => store.projectProgress(["missing"])).toThrow("Project not found: missing");
        store.archiveProject(alpha.key);
        expect(store.projectProgress([alpha.key])).toEqual([{ project: alpha.key, total: 4, done: 3 }]);
        const otherPlace = new Database(file);
        const foreign = otherPlace.query<{ number: number }, []>(`INSERT INTO projects (place, name, status, created_at, updated_at)
            VALUES ('mini', 'Foreign', 'planned', '2026-01-01', '2026-01-01') RETURNING number`).get()!;
        otherPlace.close();
        expect(() => store.projectProgress([foreign.number])).toThrow("Project not found");
        expect(() => store.projectProgress(["Foreign"])).toThrow("Project not found");
    } finally {
        store.close();
    }
});
