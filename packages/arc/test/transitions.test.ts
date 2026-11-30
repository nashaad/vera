import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";
import type { TaskStatus, TaskTransition } from "../src/index.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-transitions-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core restricted transitions enforce lifecycle states without ownership", () => {
    const store = openArcStore({ path: path(), ...identity });
    const states: TaskStatus[] = ["draft", "needs_breakdown", "ready", "in_progress", "blocked", "review", "done", "failed"];
    const rules: Record<TaskTransition, { from: TaskStatus[]; to: TaskStatus }> = {
        publish: { from: ["draft", "needs_breakdown"], to: "ready" },
        breakdown: { from: ["draft", "ready", "in_progress"], to: "needs_breakdown" },
        start: { from: ["ready"], to: "in_progress" },
        review: { from: ["in_progress"], to: "review" },
        done: { from: ["in_progress", "review"], to: "done" },
        fail: { from: ["in_progress", "blocked", "review"], to: "failed" },
        release: { from: ["in_progress", "blocked", "review"], to: "ready" },
        block: { from: ["in_progress"], to: "blocked" },
        unblock: { from: ["blocked"], to: "ready" },
    };
    for (const [action, rule] of Object.entries(rules) as [TaskTransition, { from: TaskStatus[]; to: TaskStatus }][]) {
        for (const state of states) {
            const task = store.createTask({ title: `${action} ${state}`, status: state, assignee: "anyone" });
            store.recordSession(task.id, "linked");
            if (rule.from.includes(state)) {
                const result = store.transitionTask(task.id, action);
                expect(result.status).toBe(rule.to);
                expect(result.assignee).toBe("anyone");
            } else {
                expect(() => store.transitionTask(task.id, action)).toThrow();
                expect(store.getTask(task.id)?.status).toBe(state);
            }
        }
    }
    const todo = store.createTodo({ title: "todo" });
    expect(() => store.transitionTask(todo.id, "start")).toThrow();
    expect(() => store.transitionTask("mbp-999", "publish")).toThrow();
    expect(() => store.transitionTask(todo.id, "unknown" as never)).toThrow();
    store.close();
});

test("@core transition reasons and events commit with their statuses", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "task", status: "in_progress" });
    const author = { kind: "session", sessionId: "writer" } as const;
    store.transitionTask(task.id, "block", { reason: "waiting", author });
    store.transitionTask(task.id, "unblock", { reason: "fixed", author });
    expect(store.listComments(task.id).items.map(item => [item.kind, item.body, item.author])).toEqual([
        ["block", "waiting", { kind: "session", sessionId: "writer" }],
        ["unblock", "fixed", { kind: "session", sessionId: "writer" }],
    ]);
    expect(store.listEvents({ task: task.id }).items.map(item => item.kind)).toEqual(["create", "block", "unblock"]);
    const db = new Database(file);
    db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'event failed'); END");
    expect(() => store.transitionTask(task.id, "start", { author })).toThrow();
    expect(store.getTask(task.id)?.status).toBe("ready");
    expect(store.listComments(task.id).items).toHaveLength(2);
    db.exec("DROP TRIGGER fail_event");
    db.close();
    store.transitionTask(task.id, "start", { author });
    store.transitionTask(task.id, "fail", { reason: "failed", author });
    expect(store.listComments(task.id).items[2]).toMatchObject({ kind: "comment", body: "failed", author });
    store.close();
});

test("@core ready list excludes blockers and sorts by priority then age", () => {
    const store = openArcStore({ path: path(), ...identity });
    const zero = store.createTask({ title: "zero", status: "ready", priority: 0 });
    const five = store.createTask({ title: "five", status: "ready", priority: 5 });
    const one = store.createTask({ title: "one", status: "ready", priority: 1 });
    const two = store.createTask({ title: "two", status: "ready", priority: 2 });
    const oneLater = store.createTask({ title: "one later", status: "ready", priority: 1 });
    const blocked = store.createTask({ title: "blocked", status: "ready", priority: 1 });
    const dependency = store.createTask({ title: "dependency", status: "draft" });
    store.createTask({ title: "breakdown", status: "needs_breakdown" });
    store.addDependency(blocked.id, dependency.id);
    store.createTodo({ title: "todo", priority: 1 });
    const archived = store.createTask({ title: "archived", status: "ready", priority: 1 });
    store.archiveTask(archived.id);
    let cursor: string | null = null;
    const ids: string[] = [];
    do {
        const page = store.listReady({ limit: 2, cursor });
        ids.push(...page.items.map(task => task.id));
        cursor = page.nextCursor;
    } while (cursor);
    expect(ids).toEqual([one.id, oneLater.id, two.id, five.id, zero.id]);
    store.updateTask(dependency.id, { status: "done" });
    expect(store.listReady().items.map(task => task.id)).toContain(blocked.id);
    expect(() => store.listReady({ cursor: "invalid" })).toThrow();
    store.close();
});

test("@core authors are explicit and linked sessions never become authors", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const session = { kind: "session", sessionId: "writer" } as const;
    const task = store.createTask({ title: "task", body: "v1", createdSession: "origin" }, { author: session });
    store.recordSession(task.id, "linked");
    store.updateTask(task.id, { body: "v2" }, { baseVersion: 1, author: session });
    store.addComment(task.id, { body: "note" });
    expect(store.getBodyVersion(task.id, 1)?.author).toEqual(session);
    expect(store.getBodyVersion(task.id, 2)?.author).toEqual(session);
    expect(store.listComments(task.id).items.map(item => item.author)).toEqual([session, { kind: "user", sessionId: null }]);
    expect(store.listEvents({ task: task.id }).items.map(item => item.author)).toEqual([session, session, { kind: "user", sessionId: null }]);
    expect(() => store.addComment(task.id, { body: "bad" }, { author: { kind: "session", sessionId: " " } })).toThrow();
    expect(() => store.updateTask(task.id, { title: "bad" }, { author: { kind: "user", sessionId: "linked" } } as never)).toThrow();
    expect(store.getTask(task.id)?.title).toBe("task");
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.getBodyVersion(task.id, 2)?.author).toEqual(session);
    expect(store.listComments(task.id).items[0]?.author).toEqual(session);
    store.close();
});
