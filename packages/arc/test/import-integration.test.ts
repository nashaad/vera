import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importArcDatabase, openArcStore } from "../src/index.ts";
import type { TaskListOptions } from "../src/index.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): { source: string; target: string } {
    const dir = mkdtempSync(join(tmpdir(), "arc-import-full-"));
    dirs.push(dir);
    const source = join(dir, "legacy.sqlite");
    const db = new Database(source);
    db.exec(readFileSync(new URL("./legacy-schema.sql", import.meta.url), "utf8"));
    db.exec(`
        INSERT INTO projects (id, name, created_at) VALUES ('project', 'Crew', '2024-01-01');
        INSERT INTO issues (id, title, body, body_version, type, project_id, status, priority, created_at, updated_at) VALUES
            ('old-1', 'First', 'current head', 8, 'work', 'project', 'ready', 1, '2024-01-01', '2024-02-01'),
            ('old-2', 'Second', 'same body', 1, 'work', 'project', 'done', 2, '2024-01-02', '2024-02-02'),
            ('old-3', 'Third', 'todo body', 1, 'todo', NULL, 'ready', 0, '2024-01-03', '2024-02-03');
        INSERT INTO body_versions (issue_id, version, body, node_id, session, created_at) VALUES
            ('old-1', 2, 'first body', 'node-a', 'session-a', '2024-01-04'),
            ('old-1', 7, 'second body', 'node-b', 'session-b', '2024-01-05'),
            ('old-2', 1, 'same body', 'node-c', '', '2024-01-06');
        INSERT INTO issue_deps (issue_id, depends_on_id, created_at) VALUES
            ('old-1', 'old-2', '2024-01-07'), ('old-2', 'old-3', '2024-01-08'),
            ('old-3', 'old-1', '2024-01-09'), ('old-3', 'old-3', '2024-01-10'),
            ('old-3', 'missing', '2024-01-11'), ('orphan', 'old-1', '2024-01-12');
        INSERT INTO board_entries (id, issue_id, node_id, session, kind, comment_kind, message, created_at) VALUES
            (1, 'old-1', 'node-a', 'session-a', 'comment', 'decided', 'decision', '2024-01-13'),
            (2, 'old-1', 'node-b', '', 'block', '', 'blocked', '2024-01-14'),
            (3, 'old-1', 'node-b', '', 'unblock', '', 'unblocked', '2024-01-15'),
            (4, 'old-2', 'node-c', '', 'close', '', 'closed', '2024-01-16'),
            (5, 'old-2', 'node-c', '', 'edit', '', 'edited', '2024-01-17'),
            (6, 'old-1', 'node-a', '', 'expire', '', 'expired', '2024-01-18'),
            (7, 'old-1', 'node-a', '', 'start', '', 'started', '2024-01-19'),
            (8, 'old-1', 'node-a', '', 'comment', 'unknown', 'unknown', '2024-01-20'),
            (9, 'missing', 'node-a', '', 'comment', '', 'orphan', '2024-01-21');
        INSERT INTO saved_filters (id, name, path, created_at) VALUES
            (1, 'Ready crew', '/ui/issues?type=work&project=project&status=ready&kind=decided', '2024-01-22'),
            (2, 'Unsupported text', '/ui/issues?q=crew', '2024-01-23');
        INSERT INTO events (kind, issue_id, actor, payload, ts)
            VALUES ('old-event', 'old-1', 'node-a', 'old payload', '2024-01-24');
    `);
    db.close();
    return { source, target: join(dir, "store.sqlite") };
}

function snapshot(path: string): string {
    const db = new Database(path, { readonly: true });
    try {
        const tables = ["meta", "counters", "projects", "tasks", "aliases", "task_dependencies", "comments",
            "body_versions", "saved_filters", "events", "legacy_import_empty_histories", "legacy_import_sources"];
        return JSON.stringify(tables.map(table => db.query(`SELECT * FROM ${table} ORDER BY rowid`).all()));
    } finally {
        db.close();
    }
}

test("@core import maps populated Go records and preserves source metadata", () => {
    const { source, target } = fixture();
    let store = openArcStore({ path: target, ...identity });
    const result = importArcDatabase(store, source);
    expect(result).toMatchObject({
        projects: { imported: 1, skipped: 0 }, tasks: { imported: 2, skipped: 0 }, todos: { imported: 1, skipped: 0 },
        dependencies: { imported: 2, skipped: 4, skippedByReason: { cycle: 2, missing_dependency: 1, missing_issue: 1 } },
        comments: { imported: 5, skipped: 4, skippedByReason: { "kind:expire": 1, "kind:start": 1, "comment_kind:unknown": 1, missing_issue: 1 } },
        bodyVersions: { imported: 3, skipped: 0 },
        bodyHistoryTasks: { imported: 2, skipped: 1, skippedByReason: { missing_versions: 1 } },
        savedFilters: { imported: 1, skipped: 1, skippedByReason: { "unsupported:q": 1 } },
        events: { imported: 3, skipped: 0 },
    });
    expect(store.listDependencies("old-1").items.map(task => task.title)).toEqual(["Second"]);
    expect(store.listDependents("old-2").items.map(task => task.title)).toEqual(["First"]);
    expect(store.listComments("old-1").items.map(comment => [comment.kind, comment.commentKind, comment.body, comment.author])).toEqual([
        ["comment", "decided", "decision", { kind: "import", sessionId: null }],
        ["block", "", "blocked", { kind: "import", sessionId: null }],
        ["unblock", "", "unblocked", { kind: "import", sessionId: null }],
    ]);
    expect(store.listComments("old-2").items.map(comment => comment.kind)).toEqual(["close", "edit"]);
    expect(store.getTask("old-1")).toMatchObject({ body: "current head", bodyVersion: 3 });
    expect([1, 2, 3].map(version => store.getBodyVersion("old-1", version)?.body)).toEqual(["first body", "second body", "current head"]);
    expect(store.getTask("old-2")?.bodyVersion).toBe(1);
    expect(store.getBodyVersion("old-2", 1)).toMatchObject({ body: "same body", author: { kind: "import", sessionId: null } });
    const filter = store.listSavedFilters().items[0]!;
    expect(filter).toMatchObject({ name: "Ready crew", filter: { kind: "task", project: store.getProject("Crew")!.key, status: "ready", commentKind: "decided" } });
    expect(store.listTasks(filter.filter as TaskListOptions).items.map(task => task.title)).toEqual(["First"]);
    expect(store.listEvents().items.map(event => [event.kind, event.taskId, event.author])).toEqual([
        ["create", "nash/mbp/1", { kind: "import", sessionId: null }],
        ["create", "nash/mbp/2", { kind: "import", sessionId: null }],
        ["create", "nash/mbp/3", { kind: "import", sessionId: null }],
    ]);
    const before = snapshot(target);
    expect(importArcDatabase(store, source)).toMatchObject({
        dependencies: { imported: 0, skippedByReason: { already_present: 2 } },
        comments: { imported: 0, skippedByReason: { already_imported: 5 } },
        bodyVersions: { imported: 0, skippedByReason: { already_imported: 3 } },
        events: { imported: 0, skippedByReason: { already_present: 3 } },
    });
    expect(snapshot(target)).toBe(before);
    store.close();
    const db = new Database(target, { readonly: true });
    const entry = db.query<{ legacy: string }, []>("SELECT legacy FROM comments WHERE body = 'decision'").get()!;
    expect(JSON.parse(entry.legacy)).toMatchObject({ id: 1, issue_id: "old-1", node_id: "node-a", session: "session-a" });
    const version = db.query<{ legacy: string }, []>("SELECT legacy FROM body_versions WHERE body = 'first body'").get()!;
    expect(JSON.parse(version.legacy)).toMatchObject({ issue_id: "old-1", version: 2, node_id: "node-a", session: "session-a" });
    const edge = db.query<{ legacy: string }, []>("SELECT legacy FROM task_dependencies ORDER BY task_id LIMIT 1").get()!;
    expect(JSON.parse(edge.legacy)).toMatchObject({ issue_id: "old-1", depends_on_id: "old-2" });
    db.close();
    store = openArcStore({ path: target, ...identity });
    expect(store.getBodyVersion("old-1", 3)?.body).toBe("current head");
    expect(store.listComments("old-1").items).toHaveLength(3);
    store.close();
});

test("@core repeat import adds missing rows without changing local edits or existing history", () => {
    const { source, target } = fixture();
    const store = openArcStore({ path: target, ...identity });
    importArcDatabase(store, source);
    const edited = store.updateTask("old-1", { title: "Local title", body: "local body" });
    const todo = store.getTodo("old-3");
    const todoHistory = store.listBodyVersions("old-3").items;
    const filter = store.listSavedFilters().items[0]!;
    store.updateSavedFilter(filter.id, { name: "Local filter", filter: { status: "blocked" }, view: filter.view });
    const sourceDb = new Database(source);
    sourceDb.exec(`
        UPDATE issues SET title = 'Source title', body = 'source body' WHERE id = 'old-1';
        UPDATE issues SET body = 'changed source head' WHERE id = 'old-2';
        INSERT INTO issues (id, title, body, status, created_at, updated_at)
            VALUES ('aaa-4', 'New task', 'new head', 'ready', '2024-03-01', '2024-03-01');
        INSERT INTO body_versions (issue_id, version, body, node_id, session, created_at) VALUES
            ('old-2', 2, 'changed source head', 'node-d', '', '2024-03-01'),
            ('old-3', 1, 'todo body', 'node-d', '', '2024-03-01'),
            ('aaa-4', 1, 'new head', 'node-d', '', '2024-03-01');
        INSERT INTO issue_deps (issue_id, depends_on_id, created_at) VALUES ('aaa-4', 'old-1', '2024-03-02');
        INSERT INTO board_entries (id, issue_id, node_id, kind, message, created_at)
            VALUES (10, 'old-1', 'node-d', 'comment', 'new comment', '2024-03-03');
        UPDATE saved_filters SET path = '/ui?due=today' WHERE id = 1;
        INSERT INTO saved_filters (id, name, path, created_at) VALUES (3, 'Open todos', '/ui', '2024-03-04');
    `);
    sourceDb.close();
    const result = importArcDatabase(store, source);
    expect(result).toMatchObject({
        tasks: { imported: 1, skipped: 2 }, dependencies: { imported: 1 }, comments: { imported: 1 },
        bodyVersions: { imported: 1, skipped: 5, skippedByReason: { local_edits: 2, already_imported: 1, source_changed: 2 } },
        bodyHistoryTasks: { imported: 1, skippedByReason: { local_edits: 1, source_changed: 2 } },
        savedFilters: { imported: 1, skippedByReason: { already_imported: 1, "unsupported:q": 1 } },
        events: { imported: 1, skippedByReason: { already_present: 3 } },
    });
    expect(store.getTask("old-1")).toEqual(edited);
    expect(store.getTask("old-2")).toMatchObject({ body: "same body", bodyVersion: 1 });
    expect(store.getBodyVersion("old-2", 2)).toBeNull();
    expect(store.getTodo("old-3")).toEqual(todo);
    expect(store.listBodyVersions("old-3").items).toEqual(todoHistory);
    expect(store.getBodyVersion("old-3", 1)).toMatchObject({ body: "todo body" });
    expect(store.getSavedFilter(filter.id)).toMatchObject({ name: "Local filter", filter: { status: "blocked" } });
    expect(store.listComments("old-1").items.some(comment => comment.body === "new comment")).toBe(true);
    expect(store.listDependencies("aaa-4").items.map(task => task.title)).toEqual(["Local title"]);
    const before = snapshot(target);
    importArcDatabase(store, source);
    expect(snapshot(target)).toBe(before);
    store.close();
});

test("@core temporarily missing source history does not change an imported history", () => {
    const { source, target } = fixture();
    const store = openArcStore({ path: target, ...identity });
    importArcDatabase(store, source);
    const before = snapshot(target);
    let db = new Database(source);
    db.exec("DELETE FROM body_versions WHERE issue_id = 'old-2'");
    db.close();
    expect(importArcDatabase(store, source).bodyHistoryTasks.skippedByReason.missing_versions).toBe(2);
    expect(snapshot(target)).toBe(before);
    db = new Database(source);
    db.exec(`INSERT INTO body_versions (issue_id, version, body, node_id, session, created_at)
        VALUES ('old-2', 1, 'same body', 'node-c', '', '2024-01-06')`);
    db.close();
    expect(importArcDatabase(store, source).bodyVersions.skippedByReason.already_imported).toBe(3);
    expect(snapshot(target)).toBe(before);
    store.close();
});

test("@core slice 1 imports gain history and events while local versions remain untouched", () => {
    const { source, target } = fixture();
    let db = new Database(target);
    db.exec(readFileSync(new URL("./schema-v1.sql", import.meta.url), "utf8"));
    db.exec(`
        INSERT INTO meta (id, account, place) VALUES (1, 'nash', 'mbp');
        INSERT INTO counters (place, value) VALUES ('mbp', 2);
        INSERT INTO tasks (id, place, number, kind, title, body, status, priority, created_at, updated_at, legacy) VALUES
            (1, 'mbp', 1, 'task', 'First', 'current head', 'ready', 1, '2024-01-01', '2024-02-01', '{"created_at":"2024-01-01"}'),
            (2, 'mbp', 2, 'task', 'Second', 'same body', 'done', 2, '2024-01-02', '2024-02-02', '{"created_at":"2024-01-02"}');
        INSERT INTO aliases (old_id, task_id) VALUES ('old-1', 1), ('old-2', 2);
        DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 1;
    `);
    db.close();
    const store = openArcStore({ path: target, ...identity });
    expect(store.getBodyVersion("old-1", 1)).toMatchObject({ body: "current head", author: { kind: "import", sessionId: null } });
    const edited = store.updateTask("old-2", { title: "Kept", body: "local edit" });
    const history = store.listBodyVersions("old-2").items;
    const result = importArcDatabase(store, source);
    expect(result).toMatchObject({
        tasks: { imported: 0, skipped: 2 }, todos: { imported: 1 },
        bodyVersions: { imported: 2, skippedByReason: { local_edits: 1 } },
        bodyHistoryTasks: { imported: 1, skippedByReason: { local_edits: 1, missing_versions: 1 } },
        events: { imported: 3 },
    });
    expect(store.getTask("old-2")).toEqual(edited);
    expect(store.listBodyVersions("old-2").items).toEqual(history);
    expect(store.getBodyVersion("old-2", 2)?.body).toBe("local edit");
    expect(store.getTask("old-1")?.bodyVersion).toBe(3);
    expect(store.getBodyVersion("old-1", 1)?.body).toBe("first body");
    expect(store.listEvents({ kinds: ["create"] }).items).toHaveLength(3);
    store.close();
    db = new Database(target, { readonly: true });
    expect(db.query("SELECT place, issue_id, created_at FROM legacy_import_sources").get()).toEqual({ place: "mbp", issue_id: "old-1", created_at: "2024-01-01" });
    db.close();
});

test("@core mismatched source identity refuses the import without changing the store", () => {
    const { source, target } = fixture();
    const other = fixture().source;
    const store = openArcStore({ path: target, ...identity });
    importArcDatabase(store, source);
    const sourceDb = new Database(other);
    sourceDb.exec("UPDATE issues SET created_at = '2030-01-01' WHERE id = 'old-1'; INSERT INTO projects (id, name) VALUES ('new', 'New');");
    sourceDb.close();
    const before = snapshot(target);
    expect(() => importArcDatabase(store, other)).toThrow("expected old-1 at 2024-01-01, got old-1 at 2030-01-01");
    expect(snapshot(target)).toBe(before);
    store.close();
});

test("@core slice 1 source mismatches do not bind a source or change prior rows", () => {
    const { source, target } = fixture();
    let db = new Database(target);
    db.exec(readFileSync(new URL("./schema-v1.sql", import.meta.url), "utf8"));
    db.exec(`
        INSERT INTO meta (id, account, place) VALUES (1, 'nash', 'mbp');
        INSERT INTO counters (place, value) VALUES ('mbp', 1);
        INSERT INTO tasks (id, place, number, kind, title, body, status, priority, created_at, updated_at, legacy)
            VALUES (1, 'mbp', 1, 'task', 'First', 'current head', 'ready', 1, '2024-01-01', '2024-02-01',
                '{"created_at":"2024-01-01"}');
        INSERT INTO aliases (old_id, task_id) VALUES ('old-1', 1);
        DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 1;
    `);
    db.close();
    db = new Database(source);
    db.exec("UPDATE issues SET created_at = '2030-01-01' WHERE id = 'old-1'");
    db.close();
    const store = openArcStore({ path: target, ...identity });
    const before = snapshot(target);
    expect(() => importArcDatabase(store, source)).toThrow("expected old-1 at 2024-01-01, got old-1 at 2030-01-01");
    expect(snapshot(target)).toBe(before);
    store.close();
});

test("@core an empty legacy source is refused without writing a source identity", () => {
    const { source, target } = fixture();
    const db = new Database(source);
    db.exec("DELETE FROM issues");
    db.close();
    const store = openArcStore({ path: target, ...identity });
    const before = snapshot(target);
    expect(() => importArcDatabase(store, source)).toThrow("Cannot identify an empty Arc source");
    expect(snapshot(target)).toBe(before);
    store.close();
});

test("@core an import write failure rolls back every imported table and its identity", () => {
    const { source, target } = fixture();
    const store = openArcStore({ path: target, ...identity });
    const db = new Database(target);
    db.exec("CREATE TRIGGER fail_import BEFORE INSERT ON comments BEGIN SELECT RAISE(ABORT, 'import failed'); END");
    const before = snapshot(target);
    expect(() => importArcDatabase(store, source)).toThrow("import failed");
    expect(snapshot(target)).toBe(before);
    db.exec("DROP TRIGGER fail_import");
    db.close();
    expect(importArcDatabase(store, source).comments.imported).toBe(5);
    store.close();
});
