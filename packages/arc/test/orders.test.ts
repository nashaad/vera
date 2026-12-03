import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index";
import type { Page, ProjectListOrder, TaskListOrder } from "../src/types";

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function filePath(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-orders-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}

function collect<T>(list: (cursor: string | null) => Page<T>): T[] {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
        const page = list(cursor);
        items.push(...page.items);
        cursor = page.nextCursor;
        if (items.length > 30) throw new Error("Repeated page");
    } while (cursor);
    return items;
}

test("@core task and todo orders page across ties and null dates", () => {
    const file = filePath();
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    const due = [null, "2026-01-02T00:00:00.000Z", "2026-01-01T00:00:00.000Z", null, "2026-01-01T00:00:00.000Z", null];
    const priorities = [0, 2, 1, 0, 1, 5];
    for (const kind of ["task", "todo"] as const) {
        for (let i = 0; i < due.length; i++) {
            const input = { title: `${kind}-${i}`, dueAt: due[i], priority: priorities[i] };
            if (kind === "task") store.createTask(input);
            else store.createTodo(input);
        }
    }
    const db = new Database(file);
    db.query("UPDATE tasks SET created_at = CASE WHEN number % 6 IN (1, 2, 3) THEN '2026-01-01' ELSE '2026-01-02' END, updated_at = CASE WHEN number % 6 IN (1, 2, 3) THEN '2026-01-02' ELSE '2026-01-01' END").run();
    db.close();
    const expected: Record<TaskListOrder, number[]> = {
        due: [2, 4, 1, 0, 3, 5], priority: [2, 4, 1, 5, 0, 3],
        oldest: [0, 1, 2, 3, 4, 5], newest: [5, 4, 3, 2, 1, 0], recently_updated: [2, 1, 0, 5, 4, 3],
    };
    for (const kind of ["task", "todo"] as const) {
        for (const order of Object.keys(expected) as TaskListOrder[]) {
            const result = collect(cursor => kind === "task"
                ? store.listTasks({ kind: "task", limit: 2, cursor, order })
                : store.listTodos({ limit: 2, cursor, order }));
            expect(result.map(item => item.title)).toEqual(expected[order].map(i => `${kind}-${i}`));
        }
        const first = kind === "task" ? store.listTasks({ kind, limit: 1, order: "due" }) : store.listTodos({ limit: 1, order: "due" });
        const bad = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(first.nextCursor!, "base64url").toString()), value: 123 })).toString("base64url");
        expect(() => kind === "task" ? store.listTasks({ kind, order: "due", cursor: bad }) : store.listTodos({ order: "due", cursor: bad })).toThrow("Invalid page cursor");
        expect(() => kind === "task" ? store.listTasks({ kind, order: "newest", cursor: first.nextCursor }) : store.listTodos({ order: "newest", cursor: first.nextCursor })).toThrow("Invalid page cursor");
    }
    expect(() => store.listTasks({ order: "target_date" as never })).toThrow();
    store.close();
});

test("@core project orders page across tied and null target dates", () => {
    const file = filePath();
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    const dates = [null, "2026-01-02", "2026-01-01", null, "2026-01-01", null];
    for (let i = 0; i < dates.length; i++) store.createProject({ name: `project-${i}`, targetDate: dates[i] });
    const db = new Database(file);
    const third = store.getProject("project-2")!.key;
    db.query("UPDATE projects SET created_at = CASE WHEN number <= ? THEN '2026-01-01' ELSE '2026-01-02' END, updated_at = CASE WHEN number <= ? THEN '2026-01-02' ELSE '2026-01-01' END").run(third, third);
    db.close();
    const expected: Record<ProjectListOrder, string[]> = {
        target_date: ["project-2", "project-4", "project-1", "Personal", "project-0", "project-3", "project-5"],
        oldest: ["Personal", "project-0", "project-1", "project-2", "project-3", "project-4", "project-5"],
        newest: ["project-5", "project-4", "project-3", "project-2", "project-1", "project-0", "Personal"],
        recently_updated: ["project-2", "project-1", "project-0", "Personal", "project-5", "project-4", "project-3"],
    };
    for (const order of Object.keys(expected) as ProjectListOrder[]) {
        const result = collect(cursor => store.listProjects({ limit: 2, cursor, order }));
        expect(result.map(item => item.name)).toEqual(expected[order]);
    }
    const first = store.listProjects({ limit: 1, order: "target_date" });
    expect(() => store.listProjects({ cursor: first.nextCursor, order: "newest" })).toThrow("Invalid page cursor");
    expect(() => store.listProjects({ order: "due" as never })).toThrow();
    expect(() => store.listProjects({ order: "priority" as never })).toThrow();
    store.close();
});

test("@core dependencies and dependents page by due date", () => {
    const store = openArcStore({ path: filePath(), account: "nash", place: "mbp" });
    const root = store.createTask({ title: "root" });
    const end = store.createTask({ title: "end" });
    const dates = [null, "2026-01-01T00:00:00.000Z", null, "2026-01-01T00:00:00.000Z"];
    for (let i = 0; i < dates.length; i++) {
        const item = store.createTask({ title: `item-${i}`, dueAt: dates[i] });
        store.addDependency(root.id, item.id);
        store.addDependency(item.id, end.id);
    }
    for (const direction of ["dependencies", "dependents"] as const) {
        const items = collect(cursor => direction === "dependencies"
            ? store.listDependencies(root.id, { order: "due", limit: 1, cursor })
            : store.listDependents(end.id, { order: "due", limit: 1, cursor }));
        expect(items.map(item => item.title)).toEqual(["item-1", "item-3", "item-0", "item-2"]);
    }
    store.close();
});
