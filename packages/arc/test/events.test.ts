import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-events-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core task mutations append ordered events with bounded excerpts", () => {
    const store = openArcStore({ path: path(), ...identity });
    const task = store.createTask({ title: "parser", body: "initial body", topic: "compiler" });
    const other = store.createTask({ title: "other", topic: "ui" });
    store.updateTask(task.id, { status: "ready" });
    store.addDependency(task.id, other.id);
    store.addDependency(task.id, other.id);
    const message = "🐈".repeat(201) + "tail";
    store.addComment(task.id, { body: message });
    store.updateTask(task.id, { body: "body v2" }, { baseVersion: 1 });
    store.removeDependency(task.id, other.id);
    store.removeDependency(task.id, other.id);
    store.addComment(task.id, { kind: "close", body: "finished" });
    store.archiveTask(task.id);
    store.archiveTask(task.id);
    const items = store.listEvents({ task: task.shortId }).items;
    expect(items.map(event => event.kind)).toEqual(["create", "status", "dep_add", "comment", "edit", "dep_drop", "close", "archive"]);
    expect(items.map(event => event.seq)).toEqual([...items.map(event => event.seq)].sort((a, b) => a - b));
    expect(new Set(items.map(event => event.seq)).size).toBe(items.length);
    expect(items.every(event => event.taskId === task.id && event.topic === "compiler" && event.createdAt)).toBe(true);
    expect(items[0]?.payload).toEqual({ taskId: task.id, title: "parser", excerpt: "initial body" });
    expect(items[1]?.payload.excerpt).toBe("ready");
    expect(items[2]?.payload.excerpt).toBe(other.id);
    expect(items[3]?.payload.excerpt).toBe("🐈".repeat(200));
    expect(Object.keys(items[0]!)).not.toContain("actor");
    expect(store.listEvents({ topic: "ui" }).items.map(event => event.taskId)).toEqual([other.id]);
    expect(store.listEvents({ kinds: ["comment", "edit"] }).items.map(event => event.kind)).toEqual(["comment", "edit"]);
    expect(store.listEvents({ task: task.id, topic: "ui" }).items).toEqual([]);
    store.close();
});

test("@core event cursors resume in sequence order across reopen", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const a = store.createTask({ title: "a", topic: "x" });
    store.createTask({ title: "b", topic: "x" });
    store.createTask({ title: "c", topic: "x" });
    const first = store.listEvents({ topic: "x", limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    expect(() => store.listEvents({ cursor: first.nextCursor, topic: "different" })).toThrow();
    expect(() => store.listEvents({ cursor: first.nextCursor, topic: "x", afterSequence: 0 })).toThrow();
    const lastBeforeReopen = first.items[1]!.seq;
    store.close();
    store = openArcStore({ path: file, ...identity });
    const next = store.listEvents({ topic: "x", limit: 2, cursor: first.nextCursor });
    expect(next.items).toHaveLength(1);
    expect(next.items[0]!.seq).toBeGreaterThan(lastBeforeReopen);
    const watermark = next.items[0]!.seq;
    store.addComment(a.id, { body: "after reopen" });
    const after = store.listEvents({ afterSequence: watermark });
    expect(after.items.map(event => event.payload.excerpt)).toEqual(["after reopen"]);
    expect(after.items[0]!.seq).toBeGreaterThan(watermark);
    expect(() => store.listEvents({ afterSequence: -1 })).toThrow();
    expect(() => store.listEvents({ kinds: ["bad"] as never })).toThrow();
    expect(() => store.listEvents({ task: "mbp-999" })).toThrow();
    store.close();
});

test("@core events and task mutations roll back together", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "a", body: "v1" });
    const blocker = store.createTask({ title: "b" });
    const before = store.listEvents().items;
    const db = new Database(file);
    db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'event failed'); END");
    expect(() => store.updateTask(task.id, { status: "ready", body: "v2" }, { baseVersion: 1 })).toThrow();
    expect(store.getTask(task.id)).toMatchObject({ status: "draft", body: "v1", bodyVersion: 1 });
    expect(store.listBodyVersions(task.id).items).toHaveLength(1);
    expect(store.listComments(task.id).items).toHaveLength(0);
    expect(() => store.addComment(task.id, { body: "lost" })).toThrow();
    expect(() => store.addDependency(task.id, blocker.id)).toThrow();
    expect(store.listDependencies(task.id).items).toEqual([]);
    expect(() => store.createTask({ title: "lost" })).toThrow();
    expect(store.listEvents().items).toEqual(before);
    db.exec("DROP TRIGGER fail_event");
    db.close();
    expect(store.createTask({ title: "next" }).number).toBe(3);
    store.close();
});

test("@core event pages are bounded and sequence numbers are not reused", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "task" });
    for (let i = 0; i < 204; i++) store.addComment(task.id, { body: String(i) });
    expect(store.listEvents().items).toHaveLength(50);
    const page = store.listEvents({ limit: 1000 });
    expect(page.items).toHaveLength(200);
    const tail = store.listEvents({ limit: 1000, cursor: page.nextCursor });
    expect(tail.items).toHaveLength(5);
    const last = tail.items[tail.items.length - 1]!.seq;
    const db = new Database(file);
    db.exec("DELETE FROM events");
    db.close();
    store.addComment(task.id, { body: "new" });
    expect(store.listEvents().items[0]!.seq).toBeGreaterThan(last);
    store.close();
});
