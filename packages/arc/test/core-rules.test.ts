import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-core-rules-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core migration 2 backfills existing tasks and runs once", () => {
    const file = path();
    let db = new Database(file);
    db.exec(readFileSync(new URL("./schema-v1.sql", import.meta.url), "utf8"));
    db.exec(`
        INSERT INTO meta (id, account, place) VALUES (1, 'nash', 'mbp');
        INSERT INTO counters (place, value) VALUES ('mbp', 1);
        INSERT INTO tasks (id, place, number, kind, title, body, status, priority, created_at, updated_at)
        VALUES (1, 'mbp', 1, 'task', 'old', 'original body', 'in_progress', 0,
            '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z');
        DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 1;
    `);
    db.close();
    expect(() => openArcStore({ path: file, account: "other", place: "mbp" })).toThrow();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'body_versions'").get()).toBeNull();
    db.close();
    let store = openArcStore({ path: file, ...identity });
    expect(store.getTask("mbp-1")).toMatchObject({ body: "original body", bodyVersion: 1, status: "in_progress" });
    expect(store.getBodyVersion("mbp-1", 1)).toMatchObject({
        body: "original body", version: 1, author: null, createdAt: "2026-02-01T00:00:00.000Z",
    });
    store.close();
    db = new Database(file, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    expect(db.query("SELECT status_changed_at FROM tasks WHERE id = 1").get()).toEqual({ status_changed_at: "2026-02-01T00:00:00.000Z" });
    db.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.listBodyVersions("mbp-1").items).toHaveLength(1);
    expect(store.createTask({ title: "new", body: "new body" }).bodyVersion).toBe(1);
    store.close();
});

test("@core corrections bypass blockers but restricted starts respect them", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "task", status: "draft" });
    const blocker = store.createTask({ title: "blocker", status: "ready" });
    store.recordSession(task.id, "session-a");
    store.addDependency(task.id, blocker.id);
    expect(() => store.transitionTask(task.id, "start")).toThrow("This task is a draft, so it cannot be started. Allowed: publish, breakdown.");
    expect(store.transitionTask(task.id, "publish").status).toBe("ready");
    expect(() => store.transitionTask(task.id, "start")).toThrow("unfinished");
    expect(store.getTask(task.id)).toMatchObject({ status: "ready", title: "task" });
    expect(store.updateTask(task.id, { status: "in_progress" }).status).toBe("in_progress");
    expect(store.updateTask(task.id, { status: "ready" }).status).toBe("ready");
    const beforeNoop = store.listEvents({ task: task.id }).items.length;
    expect(store.updateTask(task.id, { status: undefined }).status).toBe("ready");
    expect(store.listEvents({ task: task.id }).items).toHaveLength(beforeNoop);
    store.archiveTask(blocker.id);
    expect(store.listDependencies(task.id).items[0]?.id).toBe(blocker.id);
    expect(() => store.transitionTask(task.id, "start")).toThrow("unfinished");
    store.updateTask(blocker.id, { status: "done" });
    expect(store.transitionTask(task.id, "start").status).toBe("in_progress");
    expect(store.updateTask(task.id, { status: "draft" }).status).toBe("draft");
    store.close();
    const db = new Database(file, { readonly: true });
    expect(db.query("SELECT session_id FROM task_sessions").get()).toEqual({ session_id: "session-a" });
    db.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.getTask(task.id)?.status).toBe("draft");
    store.close();
});

test("@core body edits accept optional version preconditions and preserve full snapshots", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "one", body: "v1" });
    expect(task.bodyVersion).toBe(1);
    expect(store.getBodyVersion(task.id, 1)).toMatchObject({ version: 1, body: "v1" });
    for (const baseVersion of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => store.updateTask(task.id, { body: "bad" }, { baseVersion })).toThrow("base version");
    }
    const updated = store.updateTask(task.id, { body: "v2", title: "two" });
    expect(updated).toMatchObject({ body: "v2", bodyVersion: 2, title: "two" });
    expect(store.getBodyVersion(task.id, 2)?.body).toBe("v2");
    expect(store.listComments(task.id).items.map(item => item.body)).toEqual(["body v1->v2"]);
    expect(store.listEvents({ task: task.id, kinds: ["edit"] }).items.map(event => event.payload.excerpt)).toEqual(["v2"]);
    expect(() => store.updateTask(task.id, { body: "stale", title: "lost" }, { baseVersion: 1 })).toThrow("Stale");
    expect(() => store.updateTask(task.id, { title: "lost" }, { baseVersion: 1 })).toThrow("Stale");
    expect(() => store.updateTask(task.id, { title: "lost" }, { baseVersion: 0 })).toThrow("base version");
    expect(store.getTask(task.id)).toMatchObject({ body: "v2", bodyVersion: 2, title: "two" });
    expect(store.updateTask(task.id, { title: "three", body: undefined }, { baseVersion: 2 }).bodyVersion).toBe(2);
    expect(store.updateTask(task.id, { body: "" }, { baseVersion: 2 })).toMatchObject({ body: "", bodyVersion: 3 });
    expect(store.getBodyVersion(task.id, 1)?.body).toBe("v1");
    expect(store.getBodyVersion(task.id, 2)?.body).toBe("v2");
    expect(store.getBodyVersion(task.id, 3)?.body).toBe("");
    expect(store.getBodyVersion(task.id, 4)).toBeNull();
    expect(store.getBodyVersion("mbp-999", 1)).toBeNull();
    expect(() => store.getBodyVersion(task.id, 0)).toThrow();
    const first = store.listBodyVersions(task.id, { limit: 2 });
    expect(first.items.map(item => item.version)).toEqual([1, 2]);
    expect(first.items[0]).not.toHaveProperty("body");
    expect(store.listBodyVersions(task.id, { limit: 2, cursor: first.nextCursor }).items.map(item => item.version)).toEqual([3]);
    const other = store.createTask({ title: "other" });
    expect(() => store.listBodyVersions(other.id, { cursor: first.nextCursor })).toThrow();
    expect(() => store.listBodyVersions("mbp-999")).toThrow();
    expect(store.listComments(task.id).items.map(item => item.kind)).toEqual(["edit", "edit"]);
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.getTask(task.id)).toMatchObject({ body: "", bodyVersion: 3 });
    expect(store.getBodyVersion(task.id, 2)?.body).toBe("v2");
    store.close();
});

test("@core body and board updates roll back together on a write failure", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "before", body: "v1" });
    const db = new Database(file);
    db.exec(`CREATE TRIGGER fail_edit BEFORE INSERT ON comments WHEN NEW.kind = 'edit'
        BEGIN SELECT RAISE(ABORT, 'failed edit'); END`);
    expect(() => store.updateTask(task.id, { body: "v2", title: "after", status: "ready" })).toThrow("failed edit");
    expect(store.getTask(task.id)).toMatchObject({ body: "v1", bodyVersion: 1, title: "before", status: "draft" });
    expect(store.listBodyVersions(task.id).items).toHaveLength(1);
    expect(store.listComments(task.id).items).toHaveLength(0);
    db.exec("DROP TRIGGER fail_edit");
    db.close();
    expect(store.updateTask(task.id, { body: "v2" }, { baseVersion: 1 }).bodyVersion).toBe(2);
    store.close();
});

test("@core body version guard applies across store connections and to todos", () => {
    const file = path();
    const first = openArcStore({ path: file, ...identity });
    const second = openArcStore({ path: file, ...identity });
    const task = first.createTask({ title: "task", body: "v1" });
    first.updateTask(task.id, { body: "first" }, { baseVersion: 1 });
    expect(() => second.updateTask(task.id, { title: "lost", body: "second" }, { baseVersion: 1 })).toThrow("Stale");
    expect(second.getTask(task.id)).toMatchObject({ title: "task", body: "first", bodyVersion: 2 });
    expect(second.updateTask(task.id, { body: "unconditional" }).bodyVersion).toBe(3);
    expect(() => first.updateTask(task.id, { body: "stale" }, { baseVersion: 2 })).toThrow("Stale");
    const todo = first.createTodo({ title: "todo", body: "v1" });
    const author = { kind: "session" as const, sessionId: "todo-writer" };
    expect(first.updateTodo(todo.id, { body: "v2" }, { author }).bodyVersion).toBe(2);
    expect(second.getBodyVersion(todo.id, 2)).toMatchObject({ body: "v2", author });
    expect(second.listComments(todo.id).items.map(item => item.body)).toEqual(["body v1->v2"]);
    expect(second.listEvents({ task: todo.id, kinds: ["edit"] }).items[0]).toMatchObject({ payload: { excerpt: "v2" }, author });
    expect(() => second.updateTodo(todo.id, { body: "stale" }, { baseVersion: 1 })).toThrow("Stale");
    expect(second.updateTodo(todo.id, { body: "v3" }, { baseVersion: 2 }).bodyVersion).toBe(3);
    first.close();
    second.close();
});

test("@core comments preserve kinds and page in stable order", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "task", status: "in_progress" });
    const other = store.createTask({ title: "other" });
    const first = store.addComment(task.id, { body: "first" });
    const second = store.addComment(task.shortId, { body: "decision", commentKind: "decided" });
    store.transitionTask(task.id, "block", { reason: "block" });
    const third = store.listComments(task.id, { kind: "block" }).items[0]!;
    expect(first).toMatchObject({ kind: "comment", commentKind: "", body: "first", taskId: task.id });
    expect(second.commentKind).toBe("decided");
    expect(third.kind).toBe("block");
    expect(() => store.addComment(task.id, { body: "bad", commentKind: "bad" } as never)).toThrow();
    expect(() => store.addComment(task.id, { body: "bad", kind: "edit" } as never)).toThrow();
    expect(() => store.addComment(task.id, { body: "bad", kind: "close", commentKind: "status" })).toThrow();
    expect(() => store.addComment(task.id, { body: "bad", kind: "block" } as never)).toThrow();
    expect(() => store.addComment("mbp-999", { body: "bad" })).toThrow();
    const page = store.listComments(task.id, { limit: 2 });
    expect(page.items.map(item => item.body)).toEqual(["first", "decision"]);
    expect(store.listComments(task.id, { limit: 2, cursor: page.nextCursor }).items.map(item => item.body)).toEqual(["block"]);
    expect(store.listComments(task.id, { commentKind: "decided" }).items.map(item => item.body)).toEqual(["decision"]);
    expect(store.listComments(task.id, { kind: "block" }).items.map(item => item.body)).toEqual(["block"]);
    expect(() => store.listComments(other.id, { cursor: page.nextCursor })).toThrow();
    expect(() => store.listComments(task.id, { cursor: page.nextCursor, kind: "comment" })).toThrow();
    expect(() => store.listComments("mbp-999")).toThrow();
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.listComments(task.id).items.map(item => item.body)).toEqual(["first", "decision", "block"]);
    store.close();
});

test("@core ready and body version pages enforce the common limits", () => {
    const store = openArcStore({ path: path(), ...identity });
    let last = store.createTask({ title: "first", status: "ready" });
    for (let i = 0; i < 204; i++) last = store.createTask({ title: `task ${i}`, status: "ready" });
    expect(store.listReady().items).toHaveLength(50);
    const ready = store.listReady({ limit: 1000 });
    expect(ready.items).toHaveLength(200);
    expect(store.listReady({ limit: 1000, cursor: ready.nextCursor }).items).toHaveLength(5);
    for (let version = 1; version <= 200; version++) store.updateTask(last.id, { body: String(version) }, { baseVersion: version });
    expect(store.listBodyVersions(last.id).items).toHaveLength(50);
    const versions = store.listBodyVersions(last.id, { limit: 1000 });
    expect(versions.items).toHaveLength(200);
    expect(store.listBodyVersions(last.id, { limit: 1000, cursor: versions.nextCursor }).items).toHaveLength(1);
    store.close();
});

test("@core comment pages default to 50 and cap at 200", () => {
    const store = openArcStore({ path: path(), ...identity });
    const task = store.createTask({ title: "task" });
    for (let i = 0; i < 205; i++) store.addComment(task.id, { body: `entry ${i}` });
    expect(store.listComments(task.id).items).toHaveLength(50);
    const page = store.listComments(task.id, { limit: 1000 });
    expect(page.items).toHaveLength(200);
    expect(store.listComments(task.id, { limit: 1000, cursor: page.nextCursor }).items).toHaveLength(5);
    expect(() => store.listComments(task.id, { limit: 0 })).toThrow();
    store.close();
});
