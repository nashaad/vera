import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runArcOperation } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";
import { cursorClause, orderClause, paging } from "../src/paging.ts";
import { prepareTaskFilter } from "../src/task-filters.ts";
import { PROJECT_JOIN, SUMMARY_COLUMNS } from "../src/tasks.ts";
import type { TaskListOrder } from "../src/types.ts";

const dirs: string[] = [];

function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-project-names-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core task results show current project names without bodies on lists", () => {
    const file = path();
    let store = openArcStore({ path: file, account: "nash", place: "mbp" });
    try {
        const project = store.createProject({ name: "Harbor & Fleet" });
        const other = store.createProject({ name: "Station" });
        const task = store.createTask({ title: "Map", body: "private", project: project.key, status: "ready" });
        const dependency = store.createTask({ title: "Repair", project: other.key, status: "done" });
        const loose = store.createTask({ title: "Loose", status: "ready" });
        const todo = store.createTodo({ title: "Todo" });
        store.addDependency(task.id, dependency.id);
        expect(task.projectName).toBe("Harbor & Fleet");
        expect(loose.projectName).toBe("Personal");
        expect(todo.projectName).toBeNull();
        expect(store.getTask(task.id)?.projectName).toBe("Harbor & Fleet");
        expect(store.getTodo(todo.id)?.projectName).toBeNull();
        expect(store.updateTask(task.id, { title: "Map updated" }).projectName).toBe("Harbor & Fleet");
        expect(store.updateTask(loose.id, { project: project.key }).projectName).toBe("Harbor & Fleet");
        expect(store.updateTask(loose.id, { project: null }).projectName).toBe("Personal");
        store.updateProject(project.key, { name: "Renamed harbor" });
        expect(store.getTask(task.id)?.projectName).toBe("Renamed harbor");
        expect(store.listTasks({ q: "Renamed harbor" }).items.map(item => item.id)).toEqual([task.id]);
        const search = store.listTasks({ q: "private" });
        expect(search.items[0]).toMatchObject({ id: task.id, projectName: "Renamed harbor" });
        expect(search.items[0]).not.toHaveProperty("body");
        expect(store.listDependencies(task.id).items).toMatchObject([{ id: dependency.id, projectName: "Station" }]);
        expect(store.listDependents(dependency.id).items).toMatchObject([{ id: task.id, projectName: "Renamed harbor" }]);
        expect(store.listReady().items.find(item => item.id === task.id)?.projectName).toBe("Renamed harbor");
        expect(store.listTodos().items[0]?.projectName).toBeNull();
        let cursor: string | null = null;
        const names = new Map<string, string | null>();
        do {
            const page = store.listTasks({ limit: 1, order: "oldest", cursor });
            for (const item of page.items) {
                expect(item).not.toHaveProperty("body");
                names.set(item.id, item.projectName);
            }
            cursor = page.nextCursor;
        } while (cursor);
        expect([...names.entries()]).toEqual([[task.id, "Renamed harbor"], [dependency.id, "Station"], [loose.id, "Personal"]]);
        expect(store.archiveTask(task.id).projectName).toBe("Renamed harbor");
        store.close();
        store = openArcStore({ path: file, account: "nash", place: "mbp" });
        expect(store.getTask(task.id)?.projectName).toBe("Renamed harbor");
    } finally {
        store.close();
    }
});

test("@core task and project group operations return project names", () => {
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    const ports = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    try {
        const project = store.createProject({ name: "Fleet" });
        const first = store.createTask({ title: "First", project: project.key, status: "ready" });
        const second = store.createTask({ title: "Second", project: project.key, status: "done" });
        const loose = store.createTask({ title: "Loose" });
        store.addDependency(first.id, second.id);
        store.updateProject(project.key, { name: "Renamed" });
        expect(runArcOperation(ports, "get_task", { ref: first.id })).toMatchObject({ projectName: "Renamed" });
        expect(runArcOperation(ports, "update_task", { ref: first.id, patch: {} })).toMatchObject({ projectName: "Renamed" });
        expect(runArcOperation(ports, "list_tasks", { options: { q: "Renamed", order: "oldest" } })).toMatchObject({
            items: [{ id: first.id, projectName: "Renamed" }, { id: second.id, projectName: "Renamed" }],
        });
        expect(runArcOperation(ports, "list_dependencies", { ref: first.id })).toMatchObject({ items: [{ projectName: "Renamed" }] });
        expect(runArcOperation(ports, "list_dependents", { ref: second.id })).toMatchObject({ items: [{ projectName: "Renamed" }] });
        expect(runArcOperation(ports, "list_ready", {})).toMatchObject({ items: [{ id: first.id, projectName: "Renamed" }] });
        expect(runArcOperation(ports, "count_tasks", { options: {}, groupBy: "project" })).toEqual({
            groups: [{ key: store.getProject("Personal")!.key, count: 1, label: "Personal" }, { key: project.key, count: 2, label: "Renamed" }], nextCursor: null,
        });
        expect(runArcOperation(ports, "get_task", { ref: loose.id })).toMatchObject({ projectName: "Personal" });
        const db = contextOf(store).db;
        const original = db.query;
        let statements = 0;
        db.query = ((sql: string) => {
            statements++;
            return original.call(db, sql);
        }) as typeof db.query;
        try {
            expect(store.listTasks().items).toHaveLength(3);
            expect(statements).toBe(1);
            statements = 0;
            expect(store.countTasks({}, "project").groups).toHaveLength(2);
            expect(statements).toBe(1);
        } finally {
            db.query = original;
        }
    } finally {
        store.close();
    }
});

test("@core task list joins retain the original indexed plans", () => {
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    try {
        const project = store.createProject({ name: "Fleet" });
        store.createTask({ title: "First", status: "ready", project: project.key });
        store.createTask({ title: "Second", dueAt: "2026-12-01T00:00:00Z" });
        const context = contextOf(store);
        const orders: TaskListOrder[] = ["recently_updated", "newest", "oldest", "priority", "due"];
        for (const order of orders) {
            const cursor = store.listTasks({ order, limit: 1 }).nextCursor;
            expect(cursor).not.toBeNull();
            for (const boundary of [null, cursor]) {
                const options = { kind: "task" as const, order, limit: 1, cursor: boundary };
                const filter = prepareTaskFilter(context, options);
                const page = paging(options, filter.signature);
                const query = filter.query(page.cursor?.snapshot, page.cursor !== null);
                const where = query.where + cursorClause(page, "id", query.args);
                query.args.push(page.limit + 1);
                const tail = `${where} ORDER BY ${orderClause(page, "id")} LIMIT ?`;
                const oldColumns = SUMMARY_COLUMNS.replace("task_project.task_project_name AS project_name", "NULL AS project_name")
                    .replace("task_epic.task_epic_name AS epic_name", "NULL AS epic_name");
                const before = context.db.query<{ detail: string }, typeof query.args>(
                    `EXPLAIN QUERY PLAN SELECT ${oldColumns} FROM tasks${tail}`,
                ).all(...query.args).map(row => row.detail);
                const after = context.db.query<{ detail: string }, typeof query.args>(
                    `EXPLAIN QUERY PLAN SELECT ${SUMMARY_COLUMNS} FROM tasks${PROJECT_JOIN}${tail}`,
                ).all(...query.args).map(row => row.detail);
                const taskIndex = before.find(detail => /^(SEARCH|SCAN) tasks\b/.test(detail));
                if (!taskIndex) throw new Error("Expected a task query plan");
                expect(taskIndex).toContain("USING INDEX");
                expect(after).toContain(taskIndex);
                expect(after.join(" ")).toContain("SEARCH projects USING INTEGER PRIMARY KEY");
                expect(after.some(detail => detail.includes("TEMP B-TREE"))).toBe(before.some(detail => detail.includes("TEMP B-TREE")));
            }
        }
    } finally {
        store.close();
    }
});
