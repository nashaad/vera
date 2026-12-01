import { expect, test } from "bun:test";
import type { SQLQueryBindings } from "bun:sqlite";
import { openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";
import type { ArcTaskSummary, Page, TaskListOptions, TaskListOrder } from "../src/types.ts";

function collect(list: (cursor: string | null) => Page<ArcTaskSummary>): ArcTaskSummary[] {
    const rows: ArcTaskSummary[] = [];
    let cursor: string | null = null;
    do {
        const page = list(cursor);
        rows.push(...page.items);
        cursor = page.nextCursor;
        if (rows.length > 500) throw new Error("Repeated page");
    } while (cursor);
    return rows;
}

interface FilterCase {
    name: string;
    options: TaskListOptions;
    match: (task: ArcTaskSummary) => boolean;
}

test("@core filtered pages match in-memory selection across orders and pairs", () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        const project = store.createProject({ name: "Voyage" });
        const epic = store.createEpic({ name: "Chart", project: project.key });
        const parent = store.createTask({ title: "Parent", epic: epic.key, status: "ready" });
        const sessions = new Set<string>();
        const comments = new Set<string>();
        const authors = new Set<string>([parent.id]);
        for (let i = 0; i < 80; i++) {
            const rare = i < 4;
            const task = store.createTask({
                title: rare ? `Needle ${i}` : `Task ${i}`,
                status: rare ? "blocked" : "ready",
                priority: rare ? 1 : i % 6,
                topic: rare ? "SpOt%_\\" : "common",
                assignee: rare ? "gull" : null,
                ...(rare ? { parent: parent.id } : {}),
                dueAt: i % 3 === 0 ? "2030-01-01T00:00:00Z" : null,
            }, rare ? undefined : { author: { kind: "session", sessionId: "seed" } });
            if (rare) {
                authors.add(task.id);
                sessions.add(task.id);
                comments.add(task.id);
                store.recordSession(task.id, "rare-session");
                store.addComment(task.id, { body: "Observation", commentKind: "finding" });
            }
        }
        for (let i = 0; i < 4; i++) store.createTodo({ title: `Todo ${i}` });
        const cases: FilterCase[] = [
            { name: "status", options: { status: "blocked" }, match: row => row.status === "blocked" },
            { name: "project", options: { project: project.key }, match: row => row.project === project.key },
            { name: "epic", options: { epic: epic.key }, match: row => row.epic === epic.key },
            { name: "parent", options: { parent: parent.id }, match: row => row.parent === parent.id },
            { name: "topic", options: { topic: "spot%_\\" }, match: row => row.topic === "SpOt%_\\" },
            { name: "assignee", options: { assignee: "gull" }, match: row => row.assignee === "gull" },
            { name: "session", options: { session: "rare-session" }, match: row => sessions.has(row.id) },
            { name: "comment", options: { commentKind: "finding" }, match: row => comments.has(row.id) },
            { name: "search", options: { q: "Needle" }, match: row => row.title.includes("Needle") },
            { name: "author", options: { createdByMe: true }, match: row => authors.has(row.id) },
            { name: "priority", options: { maxPriority: 1 }, match: row => row.priority === 1 },
            { name: "status many", options: { status: "ready" }, match: row => row.status === "ready" },
            { name: "topic many", options: { topic: "common" }, match: row => row.topic === "common" },
            { name: "project null", options: { project: null }, match: row => row.project === null },
            { name: "epic null", options: { epic: null }, match: row => row.epic === null },
            { name: "parent null", options: { parent: null }, match: row => row.parent === null },
            { name: "assignee null", options: { assignee: null }, match: row => row.assignee === null || row.assignee === "" },
            { name: "session absent", options: { session: "absent" }, match: () => false },
            { name: "comment absent", options: { commentKind: "decided" }, match: () => false },
            { name: "search absent", options: { q: "absent" }, match: () => false },
            { name: "open", options: { openOnly: true }, match: row => row.status !== "done" && row.status !== "failed" },
        ];
        const pairs: [number, number][] = [[0, 4], [1, 2], [3, 5], [6, 7], [8, 9], [0, 10]];
        for (const order of ["recently_updated", "newest", "oldest", "priority", "due"] as TaskListOrder[]) {
            const all = collect(cursor => store.listTasks({ order, limit: 7, cursor }));
            for (const entry of cases) {
                const actual = collect(cursor => store.listTasks({ ...entry.options, order, limit: 2, cursor }));
                expect(actual.map(row => row.id), `${entry.name} ${order}`).toEqual(all.filter(entry.match).map(row => row.id));
            }
            for (const [left, right] of pairs) {
                const first = cases[left]!;
                const second = cases[right]!;
                const actual = collect(cursor => store.listTasks({ ...first.options, ...second.options, order, limit: 2, cursor }));
                expect(actual.map(row => row.id), `${first.name}+${second.name} ${order}`)
                    .toEqual(all.filter(row => first.match(row) && second.match(row)).map(row => row.id));
            }
            const todos = collect(cursor => store.listTasks({ kind: "todo", order, limit: 2, cursor }));
            expect(todos).toHaveLength(4);
            expect(todos.every(row => row.kind === "todo")).toBe(true);
        }
    } finally {
        store.close();
    }
});

test("@core open filter preserves every task status", () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        const statuses = ["draft", "ready", "in_progress", "blocked", "review", "needs_breakdown", "done", "failed"] as const;
        for (const status of statuses) store.createTask({ title: status, status });
        for (const order of ["recently_updated", "newest", "oldest", "priority", "due"] as TaskListOrder[]) {
            const rows = collect(cursor => store.listTasks({ openOnly: true, order, limit: 2, cursor }));
            expect(rows.map(row => row.status).sort()).toEqual(statuses.filter(status => status !== "done" && status !== "failed").sort());
        }
    } finally {
        store.close();
    }
});

test("@core rare topic candidates require the topic-leading index", () => {
    const check = (dropIndex: boolean) => {
        const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
        try {
            if (dropIndex) contextOf(store).db.exec("DROP INDEX tasks_topic_filter");
            for (let i = 0; i < 300; i++) store.createTask({ title: `Task ${i}`, topic: i < 4 ? "rare" : "common" });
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
            expect(store.listTasks({ topic: "rare", limit: 50 }).items).toHaveLength(4);
            expect(plans).toHaveLength(1);
            expect(plans[0]!.join(" | ")).toMatch(/SEARCH tasks USING (?:COVERING )?INDEX tasks_topic_filter \(place=\? AND kind=\? AND topic=\?/);
        } finally {
            store.close();
        }
    };
    check(false);
    expect(() => check(true)).toThrow("tasks_topic_filter");
});
