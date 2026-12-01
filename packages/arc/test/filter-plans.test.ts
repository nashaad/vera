import { expect, setSystemTime, test } from "bun:test";
import type { SQLQueryBindings } from "bun:sqlite";
import { openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";
import type { TaskListOptions, TaskListOrder } from "../src/types.ts";

interface PlanCase {
    name: string;
    options: TaskListOptions;
    expected: RegExp;
}

test("@core rare filter candidate plans start from selective indexes in every order", () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        const project = store.createProject({ name: "Voyage" });
        const epic = store.createEpic({ name: "Chart", project: project.key });
        const parent = store.createTask({ title: "Parent", project: project.key, epic: epic.key });
        for (let i = 0; i < 300; i++) {
            const rare = i < 4;
            const task = store.createTask({
                title: `Task ${i}`,
                status: rare ? "blocked" : "ready",
                priority: rare ? 1 : 0,
                dueAt: rare ? "2000-01-01T00:00:00Z" : null,
                topic: rare ? "rare" : "common",
                assignee: rare ? "gull" : "other",
                ...(rare ? { parent: parent.id } : {}),
            }, rare ? undefined : { author: { kind: "session", sessionId: "seed" } });
            if (rare) {
                store.recordSession(task.id, "rare-session");
                store.addComment(task.id, { body: "Note", commentKind: "finding" });
            }
        }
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
                    if (!sql.startsWith("SELECT id FROM tasks")) return statement;
                    return new Proxy(statement, {
                        get(inner, key) {
                            if (key === "all") return (...args: SQLQueryBindings[]) => {
                                const rows = target.query<{ detail: string }, SQLQueryBindings[]>(`EXPLAIN QUERY PLAN ${sql}`).all(...args);
                                plans.push(rows.map(row => row.detail));
                                return inner.all(...args);
                            };
                            const value = Reflect.get(inner, key, inner);
                            return typeof value === "function" ? value.bind(inner) : value;
                        },
                    });
                };
            },
        });
        const cases: PlanCase[] = [
            { name: "kind", options: { kind: "todo" }, expected: /tasks_kind_filter \(place=\? AND kind=\?/ },
            { name: "status", options: { status: "blocked" }, expected: /tasks_status_filter \(place=\? AND kind=\? AND status=\?/ },
            { name: "project", options: { project: project.key }, expected: /tasks_project_progress \(place=\? AND project_id=\? AND kind=\?/ },
            { name: "parent", options: { parent: parent.id }, expected: /tasks_parent \(parent_id=\?/ },
            { name: "topic", options: { topic: "rare" }, expected: /tasks_topic_filter \(place=\? AND kind=\? AND topic=\?/ },
            { name: "assignee", options: { assignee: "gull" }, expected: /tasks_assignee_filter \(place=\? AND kind=\? AND assignee=\?/ },
            { name: "priority", options: { maxPriority: 1 }, expected: /tasks_priority_order \(place=\? AND <expr><\?/ },
            { name: "overdue", options: { overdue: true }, expected: /tasks_due_order \(place=\? AND <expr>=\? AND due_at<\?/ },
            { name: "createdByMe", options: { createdByMe: true }, expected: /events_create_author \(author_kind=\? AND task_ref>\? AND task_ref<\?/ },
            { name: "epic", options: { epic: epic.key }, expected: /tasks_epic \(place=\? AND epic_id=\?/ },
            { name: "session", options: { session: "rare-session" }, expected: /task_sessions_session \(session_id=\?/ },
            { name: "comment", options: { commentKind: "finding" }, expected: /comments_kind_task \(comment_kind=\?/ },
        ];
        for (const order of ["recently_updated", "newest", "oldest", "priority", "due"] as TaskListOrder[]) {
            for (const entry of cases) {
                let cursor: string | null = null;
                let pages = 0;
                do {
                    plans.length = 0;
                    const page = store.listTasks({ ...entry.options, order, limit: 1, cursor });
                    expect(plans, `${entry.name} ${order}`).toHaveLength(1);
                    const details = plans[0]!.join(" | ");
                    expect(details, `${entry.name} ${order}`).toMatch(entry.expected);
                    expect(details, `${entry.name} ${order}`).not.toMatch(/SEARCH tasks USING (?:COVERING )?INDEX tasks_(?:updated|created|due_order|priority_order) \(place=\?\)/);
                    cursor = page.nextCursor;
                    pages++;
                    expect(pages).toBeLessThan(10);
                } while (cursor);
            }
        }
    } finally {
        store.close();
    }
});

test("@core open and stale plans use status indexes across pages", () => {
    setSystemTime(Date.parse("2020-01-01T00:00:00.000Z"));
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        for (let i = 0; i < 40; i++) {
            store.createTask({ title: `Task ${i}`, status: i < 4 ? "in_progress" : "done" });
        }
        setSystemTime(Date.parse("2026-01-01T00:00:00.000Z"));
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
                    if (!sql.startsWith("SELECT id FROM tasks")) return statement;
                    return new Proxy(statement, {
                        get(inner, key) {
                            if (key === "all") return (...args: SQLQueryBindings[]) => {
                                const rows = target.query<{ detail: string }, SQLQueryBindings[]>(`EXPLAIN QUERY PLAN ${sql}`).all(...args);
                                plans.push(rows.map(row => row.detail));
                                return inner.all(...args);
                            };
                            const value = Reflect.get(inner, key, inner);
                            return typeof value === "function" ? value.bind(inner) : value;
                        },
                    });
                };
            },
        });
        for (const order of ["recently_updated", "newest", "oldest", "priority", "due"] as TaskListOrder[]) {
            for (const entry of [
                { options: { openOnly: true }, expected: /tasks_status_filter \(place=\? AND kind=\? AND status=\?/ },
                { options: { staleAfterMs: 1000 }, expected: /tasks_status_activity \(status=\? AND status_changed_at<\?/ },
            ]) {
                let cursor: string | null = null;
                let pages = 0;
                do {
                    plans.length = 0;
                    const page = store.listTasks({ ...entry.options, order, limit: 1, cursor });
                    expect(plans).toHaveLength(1);
                    const expected = entry.options.staleAfterMs !== undefined && pages > 0
                        ? /SEARCH tasks USING INDEX tasks_(?:status_activity|updated|created|priority_order|due_order)/
                        : entry.expected;
                    expect(plans[0]!.join(" | ")).toMatch(expected);
                    cursor = page.nextCursor;
                    pages++;
                    expect(pages).toBeLessThan(6);
                } while (cursor);
                expect(pages).toBe(4);
            }
        }
    } finally {
        store.close();
        setSystemTime();
    }
});
