import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { SQLQueryBindings } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importArcDatabase, openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";
import { importCounts } from "../src/import-counts.ts";
import { ensureImportedCreate } from "../src/import-events.ts";
import type { ArcStore, ProjectListOrder, TaskListOrder } from "../src/types.ts";

const dirs: string[] = [];
const identity = { account: "crow", place: "ship" };

function storePath(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-index-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function snapshot(db: Database): unknown {
    const tables = ["meta", "counters", "projects", "epics", "tasks", "body_versions", "events"];
    return Object.fromEntries(tables.map(table => [table, db.query(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
}

// Version 11 renames the built-in project and stamps its updated_at; nothing else may change.
function normalizeBuiltInProject(snap: unknown): unknown {
    const copy = structuredClone(snap) as { projects: Array<Record<string, unknown>> };
    copy.projects = copy.projects.map(row => (row.name === "Personal" || row.name === "General") ? { ...row, name: "General", updated_at: null } : row);
    return copy;
}

function indexes(db: Database): unknown {
    return db.query(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name IN
        ('tasks_updated', 'tasks_created', 'projects_updated', 'projects_created', 'epics_target_order', 'events_create_task', 'tasks_project_progress', 'tasks_epic_progress', 'epics_name',
         'tasks_kind_filter', 'tasks_status_filter', 'tasks_topic_filter', 'tasks_assignee_filter',
         'task_sessions_session', 'comments_kind_task', 'events_create_author') ORDER BY name`).all();
}

test("@core version 7 disk store upgrades its list indexes without changing records", () => {
    const file = storePath();
    let db = new Database(file);
    db.exec(readFileSync(new URL("./schema-v1.sql", import.meta.url), "utf8"));
    db.exec("INSERT INTO meta (id, account, place) VALUES (1, 'crow', 'ship'); INSERT INTO counters VALUES ('ship', 0); DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 1");
    db.close();
    let store = openArcStore({ path: file, ...identity });
    const project = store.createProject({ name: "Voyage" });
    const other = store.createProject({ name: "Harbor" });
    const epic = store.createEpic({ name: "Chart", project: project.key, targetDate: "2030-01-01" });
    store.createEpic({ name: "Anchor", project: other.key });
    store.createTask({ title: "Map", project: project.key, epic: epic.key });
    store.createTask({ title: "Sail", project: other.key });
    store.createTodo({ title: "Rope" });
    store.close();
    db = new Database(file);
    db.exec(`DROP INDEX tasks_updated; DROP INDEX tasks_created; DROP INDEX projects_updated;
        DROP INDEX projects_created; DROP INDEX epics_target_order; DROP INDEX events_create_task; DROP INDEX events_create_author; DROP INDEX tasks_project_progress; DROP INDEX tasks_epic_progress; DROP INDEX epics_name;
        DROP INDEX tasks_kind_filter; DROP INDEX tasks_status_filter; DROP INDEX tasks_topic_filter; DROP INDEX tasks_assignee_filter;
        DROP INDEX task_sessions_session; DROP INDEX comments_kind_task;
        CREATE INDEX tasks_updated ON tasks(updated_at, id);
        CREATE INDEX tasks_created ON tasks(created_at, id);
        CREATE INDEX projects_updated ON projects(updated_at, number);
        CREATE INDEX projects_created ON projects(created_at, number);
        DROP INDEX tasks_created;
        DROP TRIGGER task_queue_project_update; DROP TABLE task_queue;
        DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 7`);
    const before = snapshot(db);
    const oldIndexes = indexes(db);
    expect(db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'tasks_created'").get()).toBeNull();
    db.close();
    expect(() => openArcStore({ path: file, account: "other", place: "ship" })).toThrow();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 7 });
    expect(indexes(db)).toEqual(oldIndexes);
    db.close();
    store = openArcStore({ path: file, ...identity });
    store.close();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    expect(normalizeBuiltInProject(snapshot(db))).toEqual(normalizeBuiltInProject(before));
    expect(indexes(db)).toEqual([
        { name: "comments_kind_task", sql: "CREATE INDEX comments_kind_task ON comments(comment_kind, task_id) WHERE kind = 'comment'" },
        { name: "epics_name", sql: "CREATE INDEX epics_name ON epics(place, name, number)" },
        { name: "epics_target_order", sql: "CREATE INDEX epics_target_order ON epics(place, (target_date IS NULL), target_date, number)" },
        { name: "events_create_author", sql: "CREATE INDEX events_create_author ON events(author_kind, task_ref) WHERE kind = 'create'" },
        { name: "events_create_task", sql: "CREATE INDEX events_create_task ON events(task_ref, author_kind) WHERE kind = 'create'" },
        { name: "projects_created", sql: "CREATE INDEX projects_created ON projects(place, created_at, number)" },
        { name: "projects_updated", sql: "CREATE INDEX projects_updated ON projects(place, updated_at, number)" },
        { name: "task_sessions_session", sql: "CREATE INDEX task_sessions_session ON task_sessions(session_id, task_id)" },
        { name: "tasks_assignee_filter", sql: "CREATE INDEX tasks_assignee_filter ON tasks(place, kind, assignee, archived_at, id)" },
        { name: "tasks_created", sql: "CREATE INDEX tasks_created ON tasks(place, created_at, id)" },
        { name: "tasks_epic_progress", sql: "CREATE INDEX tasks_epic_progress ON tasks(epic_id, kind, archived_at, status)" },
        { name: "tasks_kind_filter", sql: "CREATE INDEX tasks_kind_filter ON tasks(place, kind, archived_at, id)" },
        { name: "tasks_project_progress", sql: "CREATE INDEX tasks_project_progress ON tasks(place, project_id, kind, archived_at, status)" },
        { name: "tasks_status_filter", sql: "CREATE INDEX tasks_status_filter ON tasks(place, kind, status, archived_at, id)" },
        { name: "tasks_topic_filter", sql: "CREATE INDEX tasks_topic_filter ON tasks(place, kind, topic COLLATE NOCASE, archived_at, id)" },
        { name: "tasks_updated", sql: "CREATE INDEX tasks_updated ON tasks(place, updated_at, id)" },
    ]);
    const upgradedIndexes = indexes(db);
    db.close();
    store = openArcStore({ path: file, ...identity });
    store.close();
    db = new Database(file, { readonly: true });
    expect(normalizeBuiltInProject(snapshot(db))).toEqual(normalizeBuiltInProject(before));
    expect(indexes(db)).toEqual(upgradedIndexes);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    db.close();
});

function capturePlans(store: ArcStore, match: (sql: string) => boolean = sql => {
    return (sql.includes(" ORDER BY ") || sql.includes("\n         ORDER BY "))
        && (sql.includes("FROM tasks") || sql.includes("FROM projects") || sql.includes("FROM epics JOIN"));
}): string[][] {
    const context = contextOf(store);
    const db = context.db;
    const plans: string[][] = [];
    context.db = new Proxy(db, {
        get(target, property) {
            if (property !== "query") {
                const value = Reflect.get(target, property, target);
                return typeof value === "function" ? value.bind(target) : value;
            }
            return (sql: string) => {
                const statement = target.query(sql);
                if (!match(sql)) return statement;
                return new Proxy(statement, {
                    get(inner, key) {
                        if (key === "all" || key === "get") return (...args: SQLQueryBindings[]) => {
                            const rows = target.query<{ detail: string }, SQLQueryBindings[]>(`EXPLAIN QUERY PLAN ${sql}`).all(...args);
                            plans.push(rows.map(row => row.detail));
                            return key === "all" ? inner.all(...args) : inner.get(...args);
                        };
                        const value = Reflect.get(inner, key, inner);
                        return typeof value === "function" ? value.bind(inner) : value;
                    },
                });
            };
        },
    });
    return plans;
}

test("@core list query plans use ordered indexes on every page", () => {
    const store = openArcStore({ path: storePath(), ...identity });
    for (let i = 0; i < 4; i++) {
        const project = store.createProject({ name: `Project ${i}`, targetDate: i % 2 ? null : `2030-01-0${i + 1}` });
        const epic = store.createEpic({ project: project.key, name: `Epic ${i}`, targetDate: i % 2 ? null : `2030-01-0${i + 1}` });
        store.createTask({ title: `Task ${i}`, project: project.key, epic: epic.key, dueAt: i % 2 ? null : `2030-01-0${i + 1}T00:00:00Z` });
    }
    const plans = capturePlans(store);
    const check = (table: string, list: (cursor: string | null) => { items: unknown[]; nextCursor: string | null }) => {
        let cursor: string | null = null;
        let pages = 0;
        do {
            const count = plans.length;
            const page = list(cursor);
            expect(plans.length).toBe(count + 1);
            const plan = plans[count]!;
            expect(plan.some(detail => new RegExp(`^SEARCH ${table}\\b`).test(detail))).toBe(true);
            expect(plan.some(detail => new RegExp(`^SCAN ${table}\\b`).test(detail))).toBe(false);
            expect(plan.join(" | ")).not.toMatch(/USE TEMP B-TREE.*ORDER BY/);
            expect(page.items).toHaveLength(1);
            cursor = page.nextCursor;
            pages++;
            expect(pages).toBeLessThan(10);
        } while (cursor);
        expect(pages).toBeGreaterThan(1);
    };
    for (const order of ["recently_updated", "newest", "oldest", "priority", "due"] as TaskListOrder[]) {
        check("tasks", cursor => store.listTasks({ order, cursor, limit: 1 }));
    }
    for (const order of ["recently_updated", "newest", "oldest", "target_date"] as ProjectListOrder[]) {
        check("projects", cursor => store.listProjects({ order, cursor, limit: 1 }));
        check("epics", cursor => store.listEpics({ order, cursor, limit: 1 }));
    }
    store.close();
});

test("@core progress aggregates use project and epic indexes", () => {
    const store = openArcStore({ path: storePath(), ...identity });
    const project = store.createProject({ name: "Voyage" });
    const epic = store.createEpic({ project: project.key, name: "Chart" });
    const parent = store.createTask({ title: "Map", project: project.key, epic: epic.key });
    store.createTask({ title: "Sail", parent: parent.id });
    const plans = capturePlans(store, sql => sql.includes("WITH requested"));
    expect(store.projectProgress([project.key])[0]?.total).toBe(2);
    expect(store.epicProgress([epic.key])[0]?.total).toBe(2);
    expect(plans).toHaveLength(2);
    expect(plans[0]!.join(" | ")).toMatch(/SEARCH tasks USING (?:COVERING )?INDEX tasks_project_progress \(place=\? AND project_id=\?/);
    expect(plans[1]!.join(" | ")).toMatch(/SEARCH tasks USING (?:COVERING )?INDEX tasks_epic_progress \(epic_id=\?/);
    expect(plans[1]!.join(" | ")).toMatch(/SEARCH parent USING (?:COVERING )?INDEX tasks_epic_progress \(epic_id=\?/);
    expect(plans[1]!.join(" | ")).toMatch(/SEARCH child USING INDEX tasks_parent \(parent_id=\?/);
    store.close();
});

test("@core legacy import retains destination indexes and source lookup keys", () => {
    const source = storePath();
    let db = new Database(source);
    db.exec(readFileSync(new URL("./legacy-schema.sql", import.meta.url), "utf8"));
    db.exec(`INSERT INTO projects (id, name, created_at) VALUES ('old-project', 'Voyage', '2024-01-01');
        INSERT INTO issues (id, title, project_id, created_at, updated_at) VALUES ('old-1', 'Map', 'old-project', '2024-01-01', '2024-01-01');
        INSERT INTO body_versions (issue_id, version, body, created_at) VALUES ('old-1', 1, '', '2024-01-01')`);
    const sourceIndexes = db.query("SELECT name, sql FROM sqlite_master WHERE type = 'index' ORDER BY name").all();
    db.close();
    const store = openArcStore({ path: storePath(), ...identity });
    expect(importArcDatabase(store, source).tasks.imported).toBe(1);
    expect(store.getTask("old-1")?.title).toBe("Map");
    const destination = contextOf(store).db;
    for (const name of ["events_create_task", "tasks_project_progress", "tasks_epic_progress", "epics_name", "tasks_kind_filter",
        "tasks_status_filter", "tasks_topic_filter", "tasks_assignee_filter",
        "task_sessions_session", "comments_kind_task", "events_create_author"]) {
        expect(destination.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?").get(name)).toEqual({ name });
    }
    const eventPlan = destination.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN SELECT 1 FROM events WHERE task_ref = ? AND kind = 'create' LIMIT 1").all("crow/ship/1");
    expect(eventPlan.map(row => row.detail).join(" | ")).toMatch(/SEARCH events USING (?:COVERING )?INDEX events_create_task \(task_ref=\?/);
    store.close();
    db = new Database(source, { readonly: true });
    expect(db.query("SELECT name, sql FROM sqlite_master WHERE type = 'index' ORDER BY name").all()).toEqual(sourceIndexes);
    const versionPlan = db.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN SELECT version, body, node_id, session, created_at FROM body_versions WHERE issue_id = ? ORDER BY version").all("old-1");
    const projectPlan = db.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN SELECT name FROM projects WHERE id = ?").all("old-project");
    expect(versionPlan.map(row => row.detail).join(" | ")).toMatch(/SEARCH body_versions USING INDEX .* \(issue_id=\?/);
    expect(projectPlan.map(row => row.detail).join(" | ")).toMatch(/SEARCH projects USING INDEX .* \(id=\?/);
    db.close();
});

test("@core epic name lookups use a name-leading index", () => {
    const store = openArcStore({ path: storePath(), ...identity });
    const project = store.createProject({ name: "Voyage" });
    const epic = store.createEpic({ project: project.key, name: "Chart" });
    const plans = capturePlans(store, sql => sql.includes("epics.name = ?"));
    expect(store.epicProgress(["Chart"])[0]?.epic).toBe(epic.key);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.join(" | ")).toMatch(/SEARCH epics USING (?:COVERING )?INDEX epics_name \(place=\? AND name=\?/);
    expect(plans[0]!.join(" | ")).not.toMatch(/USE TEMP B-TREE.*ORDER BY/);
    store.close();
});

test("@core create-event lookups use task-leading indexes", () => {
    const store = openArcStore({ path: storePath(), ...identity });
    let taskNumber = 0;
    for (let i = 0; i < 1100; i++) taskNumber = store.createTask({ title: `Task ${i}` }).number;
    const task = contextOf(store).db.query<{ id: number }, [number]>("SELECT id FROM tasks WHERE number = ?").get(taskNumber)!;
    const plans = capturePlans(store, sql => sql.includes("FROM events") && sql.includes("kind = 'create'"));
    expect(store.listTasks({ createdByMe: true, limit: 10 }).items).toHaveLength(10);
    const result = importCounts();
    ensureImportedCreate(contextOf(store), task.id, "2030-01-01T00:00:00Z", result);
    expect(result.events.skipped).toBe(1);
    expect(plans).toHaveLength(3);
    const eventPlans = plans.map(plan => plan.filter(detail => /\b(?:events|e)\b/.test(detail) && /(?:SEARCH|SCAN)/.test(detail)));
    expect(eventPlans.every(plan => plan.length === 1)).toBe(true);
    expect(eventPlans.filter(plan => /events_create_author \(author_kind=\? AND task_ref>\? AND task_ref<\?/.test(plan[0]!))).toHaveLength(1);
    expect(eventPlans.filter(plan => /(?:(?:events_create_task|events_task) \(task_ref=\?|events_create_author \(author_kind=\? AND task_ref=\?)/.test(plan[0]!))).toHaveLength(2);
    expect(eventPlans.flat().join(" | ")).not.toMatch(/events_kind/);
    store.close();
});
