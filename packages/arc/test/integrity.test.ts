import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";
import { restoreVersion6Schema } from "./legacy-store-fixture.ts";

const dirs: string[] = [];
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-integrity-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core newer schema versions are refused without migration", () => {
    const file = path();
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    store.createTask({ title: "kept" });
    store.close();
    let db = new Database(file);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    db.exec("PRAGMA user_version = 17");
    db.close();
    expect(() => openArcStore({ path: file, account: "nash", place: "mbp" })).toThrow("newer");
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 17 });
    expect(db.query("SELECT COUNT(*) AS n FROM tasks").get()).toEqual({ n: 1 });
    db.close();
});

test("@core missing store identity is rejected rather than replaced", () => {
    const file = path();
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    store.close();
    let db = new Database(file);
    db.exec("DELETE FROM meta");
    db.close();
    expect(() => openArcStore({ path: file, account: "other", place: "mini" })).toThrow("identity is missing");
    db = new Database(file, { readonly: true });
    expect(db.query("SELECT COUNT(*) AS n FROM meta").get()).toEqual({ n: 0 });
    db.close();
});

test("@core migration creates schema tables and leaves native legacy null", () => {
    const file = path();
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    store.createProject({ name: "Crew" });
    store.createTask({ title: "Map" });
    store.close();
    const db = new Database(file, { readonly: true });
    const names = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
    expect(names).toEqual([
        "aliases", "body_versions", "comments", "counters", "epics", "events", "health_marks", "health_report", "idempotency_meta", "idempotent_writes",
        "image_refs", "images", "legacy_import_empty_histories", "legacy_import_sources", "meta", "projects", "saved_filters", "task_dependencies", "task_queue", "task_sessions", "tasks",
    ]);
    expect(db.query("SELECT legacy FROM projects").get()).toEqual({ legacy: null });
    expect(db.query("SELECT legacy FROM tasks").get()).toEqual({ legacy: null });
    db.close();
});

test("@core migration 3 upgrades a version 2 store atomically without changing records", () => {
    const file = path();
    let store = openArcStore({ path: file, account: "nash", place: "mbp" });
    const task = store.createTask({ title: "kept", body: "body" });
    store.addComment(task.id, { body: "comment" });
    const saved = store.createSavedFilter({ name: "filter", filter: { status: "ready" }, view: {
        layout: "list", groupBy: null, order: "recently_updated", properties: [],
    } });
    store.close();
    let db = new Database(file);
    restoreVersion6Schema(db);
    db.exec(`
        DROP INDEX comments_legacy_id;
        DROP INDEX body_versions_legacy_id;
        DROP INDEX saved_filters_legacy_id;
        DROP INDEX tasks_due_order;
        DROP INDEX projects_target_order;
        DROP TABLE legacy_import_empty_histories;
        DROP TABLE legacy_import_sources;
        DROP TABLE idempotent_writes;
        DROP TABLE idempotency_meta;
        ALTER TABLE meta DROP COLUMN incarnation;
        DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 2;
    `);
    db.close();
    expect(() => openArcStore({ path: file, account: "other", place: "mbp" })).toThrow();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 2 });
    expect(db.query("SELECT name FROM sqlite_master WHERE name IN ('legacy_import_sources', 'legacy_import_empty_histories')").get()).toBeNull();
    db.close();
    store = openArcStore({ path: file, account: "nash", place: "mbp" });
    expect(store.getTask(task.id)).toMatchObject({ title: "kept", body: "body", bodyVersion: 1 });
    expect(store.listComments(task.id).items[0]?.body).toBe("comment");
    expect(store.getSavedFilter(saved.id)).toEqual(saved);
    store.close();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    expect(db.query("SELECT COUNT(*) AS n FROM legacy_import_sources").get()).toEqual({ n: 0 });
    db.close();
    store = openArcStore({ path: file, account: "nash", place: "mbp" });
    expect(store.getTask(task.id)?.title).toBe("kept");
    store.close();
});

test("@core migration 4 indexes nullable dates and preserves version 3 records atomically", () => {
    const file = path();
    let store = openArcStore({ path: file, account: "nash", place: "mbp" });
    const project = store.createProject({ name: "Project", targetDate: "2026-01-01" });
    const task = store.createTask({ title: "Task", project: project.key, dueAt: "2026-01-01T00:00:00Z" });
    store.close();
    let db = new Database(file);
    restoreVersion6Schema(db);
    db.exec("DROP INDEX tasks_due_order; DROP INDEX projects_target_order; DROP TABLE idempotent_writes; DROP TABLE idempotency_meta; ALTER TABLE meta DROP COLUMN incarnation; DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 3;");
    db.close();
    expect(() => openArcStore({ path: file, account: "other", place: "mbp" })).toThrow();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 3 });
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'tasks_due_order'").get()).toBeNull();
    db.close();
    store = openArcStore({ path: file, account: "nash", place: "mbp" });
    expect(store.getTask(task.id)).toEqual(task);
    expect(store.getProject(project.key)).toEqual(project);
    store.close();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    const indexes = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE name IN ('tasks_due_order', 'projects_target_order') ORDER BY name").all();
    expect(indexes.map(row => row.name)).toEqual(["projects_target_order", "tasks_due_order"]);
    const plans = [
        db.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN SELECT id FROM tasks WHERE place = ? ORDER BY due_at IS NULL, due_at, id LIMIT 51").all("mbp"),
        db.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN SELECT number FROM projects WHERE place = ? ORDER BY target_date IS NULL, target_date, number LIMIT 51").all("mbp"),
    ];
    expect(plans[0]!.map(row => row.detail).join(" ")).toContain("tasks_due_order");
    expect(plans[1]!.map(row => row.detail).join(" ")).toContain("projects_target_order");
    expect(plans.flat().map(row => row.detail).join(" ")).not.toContain("TEMP B-TREE");
    db.close();
    store = openArcStore({ path: file, account: "nash", place: "mbp" });
    expect(store.getTask(task.id)?.id).toBe(task.id);
    store.close();
});

test("@core migration 5 preserves version 4 records and rolls back on identity mismatch", () => {
    const file = path();
    let store = openArcStore({ path: file, account: "nash", place: "mbp" });
    const task = store.createTask({ title: "kept" });
    store.close();
    let db = new Database(file);
    restoreVersion6Schema(db);
    db.exec("DROP TABLE idempotent_writes; DROP TABLE idempotency_meta; ALTER TABLE meta DROP COLUMN incarnation; DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 4;");
    db.close();
    expect(() => openArcStore({ path: file, account: "other", place: "mbp" })).toThrow();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 4 });
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'idempotent_writes'").get()).toBeNull();
    db.close();
    store = openArcStore({ path: file, account: "nash", place: "mbp" });
    expect(store.getTask(task.id)).toEqual(task);
    store.close();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    expect(db.query("SELECT watermark, record_count, encoded_bytes FROM idempotency_meta").get()).toEqual({
        watermark: 0, record_count: 0, encoded_bytes: 0,
    });
    expect(db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idempotent_writes_subject_key'").get()).not.toBeNull();
    db.close();
    store = openArcStore({ path: file, account: "nash", place: "mbp" });
    expect(store.getTask(task.id)).toEqual(task);
    store.close();
});

test("@core counter is shared by simultaneous store connections and survives reopening", () => {
    const file = path();
    const first = openArcStore({ path: file, account: "nash", place: "mbp" });
    const second = openArcStore({ path: file, account: "nash", place: "mbp" });
    expect(first.createTask({ title: "one" }).number).toBe(1);
    expect(second.createTodo({ title: "two" }).number).toBe(2);
    expect(first.createTask({ title: "three" }).number).toBe(3);
    second.close();
    first.close();
    const reopened = openArcStore({ path: file, account: "nash", place: "mbp" });
    expect(reopened.createTodo({ title: "four" }).number).toBe(4);
    reopened.close();
});

test("@core paging caps requested sizes and validates cursors and filters", () => {
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    for (let i = 0; i < 205; i++) store.createTask({ title: `Item ${i}` });
    const first = store.listTasks({ limit: 1000, order: "oldest" });
    expect(first.items).toHaveLength(200);
    expect(first.nextCursor).not.toBeNull();
    const second = store.listTasks({ limit: 1000, order: "oldest", cursor: first.nextCursor });
    expect(second.items).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map(item => item.id)).size).toBe(205);
    expect(store.listTasks().items).toHaveLength(50);
    expect(() => store.listTasks({ limit: 0 })).toThrow();
    expect(() => store.listTasks({ cursor: "invalid" })).toThrow();
    expect(() => store.listTasks({ cursor: "a".repeat(2049) })).toThrow();
    expect(() => store.listTasks({ cursor: first.nextCursor, order: "newest" })).toThrow();
    expect(() => store.listTasks({ cursor: first.nextCursor, order: "oldest", status: "ready" })).toThrow();
    store.close();
});

test("@core projects and todos page independently and include archived records on request", () => {
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    const projects = [];
    const todos = [];
    for (let i = 0; i < 7; i++) {
        projects.push(store.createProject({ name: `Project ${i}`, status: i % 2 ? "completed" : "planned" }));
        todos.push(store.createTodo({ title: `Todo ${i}`, status: i % 2 ? "done" : "ready" }));
    }
    store.archiveProject(projects[1]!.key);
    store.archiveTodo(todos[1]!.id);
    let projectCursor: string | null = null;
    const projectKeys: number[] = [];
    do {
        const page = store.listProjects({ limit: 2, cursor: projectCursor, order: "oldest", includeArchived: true });
        projectKeys.push(...page.items.map(project => project.key));
        projectCursor = page.nextCursor;
    } while (projectCursor);
    expect(projectKeys).toEqual([store.getProject("General")!.key, ...projects.map(project => project.key)]);
    let todoCursor: string | null = null;
    const todoIds: string[] = [];
    do {
        const page = store.listTodos({ limit: 2, cursor: todoCursor, order: "oldest", includeArchived: true });
        todoIds.push(...page.items.map(todo => todo.id));
        todoCursor = page.nextCursor;
    } while (todoCursor);
    expect(todoIds).toEqual(todos.map(todo => todo.id));
    expect(store.listTodos({ status: "done" }).items).toHaveLength(2);
    expect(store.listProjects({ status: "completed" }).items).toHaveLength(2);
    expect(store.getTodo(todos[1]!.id)?.archivedAt).not.toBeNull();
    store.close();
});

test("@core project and parent edits preserve every existing sub-task invariant", () => {
    const store = openArcStore({ path: path(), account: "nash", place: "mbp" });
    const one = store.createProject({ name: "One" });
    const two = store.createProject({ name: "Two" });
    const root = store.createTask({ title: "root", project: one.key });
    const child = store.createTask({ title: "child", parent: root.id });
    const other = store.createTask({ title: "other" });
    expect(store.updateTask(root.id, { project: two.key }).project).toBe(two.key);
    expect(store.getTask(child.id)?.project).toBe(two.key);
    expect(store.updateTask(root.id, { project: null }).project).toBe(store.getProject("General")!.key);
    expect(store.getTask(child.id)?.project).toBe(store.getProject("General")!.key);
    expect(() => store.updateTask(root.id, { parent: other.id })).toThrow();
    expect(() => store.updateTask(root.id, { parent: root.id })).toThrow();
    expect(store.updateTask(root.id, { project: two.key }).project).toBe(two.key);
    expect(store.getTask(child.id)?.project).toBe(two.key);
    expect(store.updateTask(child.id, { parent: null, project: one.key }).parent).toBeNull();
    expect(() => store.createTodo({ title: "two\nlines" })).toThrow();
    const todo = store.createTodo({ title: "single line" });
    expect(() => store.updateTask(todo.id, { status: "failed" })).toThrow();
    expect(() => store.updateTask(todo.id, { project: one.key })).toThrow();
    store.close();
});

test("@core project names, dates, filters and session recording validate inputs", () => {
    const file = path();
    const store = openArcStore({ path: file, account: "nash", place: "mbp" });
    const project = store.createProject({ name: "  Crew  ", targetDate: "2026-12-31" });
    expect(project.name).toBe("Crew");
    expect(() => store.createProject({ name: "Crew" })).toThrow();
    expect(() => store.createProject({ name: "bad", targetDate: "2026-02-30" })).toThrow();
    expect(() => store.createTask({ title: "bad", dueAt: "not a date" })).toThrow();
    expect(() => store.createTask({ title: "bad", dueAt: "2026-02-30" })).toThrow();
    const task = store.createTask({ title: "Lookout", project: project.key });
    store.recordSession(task.id, "s1");
    store.recordSession(task.id, "s1");
    store.recordSession(task.id, "s2");
    expect(() => store.recordSession(task.id, " ")).toThrow();
    expect(store.listProjects({ status: "planned" }).items).toHaveLength(1);
    expect(store.listTasks({ project: null }).items).toHaveLength(0);
    expect(store.listTasks({ parent: null }).items).toHaveLength(1);
    store.close();
    const db = new Database(file, { readonly: true });
    expect(db.query("SELECT COUNT(*) AS n FROM task_sessions").get()).toEqual({ n: 2 });
    db.close();
});
