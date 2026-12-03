import { afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-search-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}
afterEach(() => {
    setSystemTime();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core search combines literal text with exact status filters", () => {
    const store = openArcStore({ path: path(), ...identity });
    const title = store.createTask({ title: "Done with planning", status: "blocked" });
    const comment = store.createTask({ title: "Another task", status: "blocked" });
    const statusOnly = store.createTask({ title: "No matching text", status: "done" });
    const body = store.createTask({ title: "Body match", body: "work is DONE", status: "ready" });
    store.addComment(comment.id, { body: "This is done" });
    expect(store.listTasks({ status: "blocked", q: "done", order: "oldest" }).items.map(task => task.id))
        .toEqual([title.id, comment.id]);
    const matches = store.listTasks({ q: "DONE" }).items.map(task => task.id);
    expect(matches).toContain(title.id);
    expect(matches).toContain(comment.id);
    expect(matches).toContain(body.id);
    expect(matches).not.toContain(statusOnly.id);
    expect(store.listTasks({ status: "done", q: "done" }).items).toEqual([]);
    expect(store.listTasks({ q: body.shortId }).items.map(task => task.id)).toEqual([body.id]);
    store.close();
});

test("@core search escapes wildcard and backslash characters", () => {
    const store = openArcStore({ path: path(), ...identity });
    const percent = store.createTask({ title: "100% complete" });
    const underscore = store.createTask({ title: "a_b" });
    const slash = store.createTask({ title: "path\\file" });
    store.createTask({ title: "100x complete ab pathXfile" });
    expect(store.listTasks({ q: "%" }).items.map(task => task.id)).toEqual([percent.id]);
    expect(store.listTasks({ q: "_" }).items.map(task => task.id)).toEqual([underscore.id]);
    expect(store.listTasks({ q: "\\" }).items.map(task => task.id)).toEqual([slash.id]);
    expect(store.listTasks({ q: "a_b" }).items.map(task => task.id)).toEqual([underscore.id]);
    store.close();
});

test("@core search includes assignees and current project names", () => {
    const store = openArcStore({ path: path(), ...identity });
    const project = store.createProject({ name: "Morgan Render" });
    const assigned = store.createTask({ title: "alpha", assignee: "Morgan-UI", status: "ready" });
    const projected = store.createTask({ title: "beta", project: project.key, status: "blocked" });
    const both = store.createTask({ title: "gamma", assignee: "Morgan-UI", project: project.key, status: "ready" });
    store.createTask({ title: "delta" });
    expect(store.listTasks({ q: "ui", order: "oldest" }).items.map(task => task.id)).toEqual([assigned.id, both.id]);
    expect(store.listTasks({ q: "RENDER", order: "oldest" }).items.map(task => task.id)).toEqual([projected.id, both.id]);
    expect(store.listTasks({ q: "render", project: project.key, status: "ready" }).items.map(task => task.id)).toEqual([both.id]);
    const first = store.listTasks({ q: "morgan", limit: 1, order: "oldest" });
    const second = store.listTasks({ q: "morgan", limit: 1, order: "oldest", cursor: first.nextCursor });
    const third = store.listTasks({ q: "morgan", limit: 1, order: "oldest", cursor: second.nextCursor });
    expect([...first.items, ...second.items, ...third.items].map(task => task.id)).toEqual([assigned.id, projected.id, both.id]);
    expect(third.nextCursor).toBeNull();
    store.updateProject(project.key, { name: "Graphics" });
    expect(store.listTasks({ q: "render" }).items).toEqual([]);
    expect(store.listTasks({ q: "graphics", order: "oldest" }).items.map(task => task.id)).toEqual([projected.id, both.id]);
    store.close();
});

test("@core search escapes wildcard characters in assignees and project names", () => {
    const store = openArcStore({ path: path(), ...identity });
    const project = store.createProject({ name: "Proj%_\\Core" });
    const decoy = store.createProject({ name: "ProjABCCore" });
    const assigned = store.createTask({ title: "alpha", assignee: "Name%_\\Ops" });
    const projected = store.createTask({ title: "beta", project: project.key });
    store.createTask({ title: "gamma", project: decoy.key, assignee: "NameXYZOps" });
    for (const q of ["%", "_", "\\", "%_\\"]) {
        expect(store.listTasks({ q, order: "oldest" }).items.map(task => task.id)).toEqual([assigned.id, projected.id]);
    }
    expect(store.listTasks({ q: "Name%_\\O" }).items.map(task => task.id)).toEqual([assigned.id]);
    expect(store.listTasks({ q: "Proj%_\\C" }).items.map(task => task.id)).toEqual([projected.id]);
    store.close();
});

test("@core search pages with filter-bound cursors across reopen", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(store.createTask({ title: `needle ${i}`, status: "ready" }).id);
    store.createTask({ title: "needle blocked", status: "blocked" });
    const first = store.listTasks({ q: "needle", status: "ready", limit: 2, order: "oldest" });
    expect(first.items.map(task => task.id)).toEqual(ids.slice(0, 2));
    expect(() => store.listTasks({ q: "different", status: "ready", cursor: first.nextCursor, order: "oldest" })).toThrow();
    expect(() => store.listTasks({ q: "needle", status: "blocked", cursor: first.nextCursor, order: "oldest" })).toThrow();
    store.close();
    store = openArcStore({ path: file, ...identity });
    const second = store.listTasks({ q: "needle", status: "ready", limit: 2, cursor: first.nextCursor, order: "oldest" });
    const third = store.listTasks({ q: "needle", status: "ready", limit: 2, cursor: second.nextCursor, order: "oldest" });
    expect([...first.items, ...second.items, ...third.items].map(task => task.id)).toEqual(ids);
    store.close();
});

test("@core priority ordering and task facets page without duplicates", () => {
    const store = openArcStore({ path: path(), ...identity });
    const zero = store.createTask({ title: "match zero", status: "ready", priority: 0, topic: "Core%_", assignee: "sam" });
    const three = store.createTask({ title: "match three", status: "ready", priority: 3, topic: "core%_" });
    const one = store.createTask({ title: "match one", status: "ready", priority: 1, topic: "core%_", assignee: "sam" });
    const five = store.createTask({ title: "match five", status: "ready", priority: 5, topic: "coreXY" });
    store.addComment(one.id, { body: "decision", commentKind: "decided" });
    const first = store.listTasks({ order: "priority", limit: 2 });
    const second = store.listTasks({ order: "priority", limit: 2, cursor: first.nextCursor });
    expect([...first.items, ...second.items].map(item => item.id)).toEqual([one.id, three.id, five.id, zero.id]);
    expect(store.listTasks({ maxPriority: 3, order: "priority" }).items.map(item => item.id)).toEqual([one.id, three.id]);
    expect(store.listTasks({ topic: "CORE%_", order: "priority" }).items.map(item => item.id)).toEqual([one.id, three.id, zero.id]);
    expect(store.listTasks({ assignee: "sam", q: "match", order: "priority" }).items.map(item => item.id)).toEqual([one.id, zero.id]);
    expect(store.listTasks({ assignee: null, order: "priority" }).items.map(item => item.id)).toEqual([three.id, five.id]);
    expect(store.listTasks({ commentKind: "decided" }).items.map(item => item.id)).toEqual([one.id]);
    expect(() => store.listTasks({ maxPriority: 6 })).toThrow();
    expect(() => store.listTasks({ commentKind: "unknown" as never })).toThrow();
    expect(() => store.listProjects({ order: "priority" } as never)).toThrow();
    store.addDependency(zero.id, three.id);
    store.addDependency(zero.id, one.id);
    const depPage = store.listDependencies(zero.id, { order: "priority", limit: 1 });
    expect(depPage.items[0]?.id).toBe(one.id);
    expect(store.listDependencies(zero.id, { order: "priority", limit: 1, cursor: depPage.nextCursor }).items[0]?.id).toBe(three.id);
    store.close();
});

test("@core stale uses the later of status change and linked-session activity", () => {
    const start = Date.parse("2026-01-01T00:00:00.000Z");
    setSystemTime(start);
    const store = openArcStore({ path: path(), ...identity });
    const stale = store.createTask({ title: "stale", status: "in_progress" });
    const active = store.createTask({ title: "active", status: "in_progress" });
    const oldSession = store.createTask({ title: "old session", status: "ready" });
    const completed = store.createTask({ title: "done", status: "done" });
    store.recordSession(oldSession.id, "old");
    store.recordSession(active.id, "earlier");
    setSystemTime(start + 5000);
    const boundary = store.createTask({ title: "boundary", status: "in_progress" });
    setSystemTime(start + 9000);
    store.recordSession(active.id, "one");
    store.updateTask(oldSession.id, { status: "in_progress" });
    setSystemTime(start + 10000);
    expect(store.listTasks({ staleAfterMs: 5000 }).items.map(task => task.id)).toEqual([stale.id]);
    expect(store.listTasks({ staleAfterMs: 5000 }).items.map(task => task.id)).not.toContain(completed.id);
    expect(store.listTasks({ staleAfterMs: 5000 }).items.map(task => task.id)).not.toContain(boundary.id);
    expect(store.listTasks({ staleAfterMs: 5000, status: "blocked" }).items).toEqual([]);
    for (const bad of [0, -1, 1.5, NaN, Infinity]) expect(() => store.listTasks({ staleAfterMs: bad })).toThrow();
    expect(store.listTasks({ staleAfterMs: Number.MAX_SAFE_INTEGER + 1 }).items).toEqual([]);
    store.close();
});

test("@core stale paging retains its cutoff as time advances", () => {
    const start = Date.parse("2026-01-01T00:00:00.000Z");
    setSystemTime(start);
    const store = openArcStore({ path: path(), ...identity });
    const a = store.createTask({ title: "a", status: "in_progress" });
    const b = store.createTask({ title: "b", status: "in_progress" });
    setSystemTime(start + 7000);
    const later = store.createTask({ title: "later", status: "in_progress" });
    setSystemTime(start + 10000);
    const first = store.listTasks({ staleAfterMs: 5000, order: "oldest", limit: 1 });
    expect(first.items[0]?.id).toBe(a.id);
    setSystemTime(start + 20000);
    const second = store.listTasks({ staleAfterMs: 5000, order: "oldest", limit: 1, cursor: first.nextCursor });
    expect(second.items.map(task => task.id)).toEqual([b.id]);
    expect(second.nextCursor).toBeNull();
    expect(store.listTasks({ staleAfterMs: 5000 }).items.map(task => task.id)).toContain(later.id);
    expect(() => store.listTasks({ staleAfterMs: 6000, order: "oldest", cursor: first.nextCursor })).toThrow();
    store.close();
});
