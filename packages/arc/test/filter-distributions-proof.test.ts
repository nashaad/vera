import { expect, setSystemTime, test } from "bun:test";
import { openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";
import type { ArcTaskSummary, Page, TaskListOptions, TaskListOrder } from "../src/types.ts";

const orders: TaskListOrder[] = ["recently_updated", "newest", "oldest", "priority", "due"];
const distributions = [0, 4, 60, 200, 500, 501, 502, 1000, 1205];
const baseTime = Date.parse("2020-01-01T00:00:00.000Z");

function createdTime(index: number): number {
    return baseTime + ((index * 73 + 11) % 23) * 86_400_000;
}

function updatedTime(index: number): number {
    return baseTime + (40 + (index * 17 + 7) % 11) * 86_400_000;
}

function collect(list: (cursor: string | null) => Page<ArcTaskSummary>): ArcTaskSummary[] {
    const rows: ArcTaskSummary[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
        const page = list(cursor);
        rows.push(...page.items);
        cursor = page.nextCursor;
        pages++;
        if (pages > 50) throw new Error("Repeated page");
    } while (cursor);
    return rows;
}

function sorted(rows: ArcTaskSummary[], order: TaskListOrder): ArcTaskSummary[] {
    const compareText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
    return [...rows].sort((left, right) => {
        if (order === "priority") {
            return (left.priority || 6) - (right.priority || 6)
                || compareText(left.createdAt, right.createdAt) || left.number - right.number;
        }
        if (order === "due") {
            if (left.dueAt === null && right.dueAt !== null) return 1;
            if (left.dueAt !== null && right.dueAt === null) return -1;
            return compareText(left.dueAt ?? "", right.dueAt ?? "") || left.number - right.number;
        }
        const direction = order === "oldest" ? 1 : -1;
        const leftDate = order === "recently_updated" ? left.updatedAt : left.createdAt;
        const rightDate = order === "recently_updated" ? right.updatedAt : right.createdAt;
        return direction * (compareText(leftDate, rightDate) || left.number - right.number);
    });
}

interface FilterCase {
    name: string;
    options: TaskListOptions;
    ids: Set<string>;
}

for (const count of distributions) {
    test(`@core filter distributions: ${count} matches across every order and page`, () => {
        setSystemTime(baseTime);
        const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
        try {
            const project = store.createProject({ name: "Voyage" });
            const epic = store.createEpic({ name: "Chart", project: project.key });
            const parent = store.createTask({ title: "Anchor", status: "done" }, { author: { kind: "session", sessionId: "seed" } });
            const matches = new Set<string>();
            const todos = new Set<string>();
            const children = new Set<string>();
            const all: ArcTaskSummary[] = [parent];
            const allTodos: ArcTaskSummary[] = [];
            for (let i = 0; i < 1205; i++) {
                const selected = i < count;
                setSystemTime(createdTime(i));
                let task = store.createTask({
                    title: selected ? `needle ${i}` : `sail ${i}`,
                    status: selected ? "in_progress" : "done",
                    priority: selected ? 1 : 0,
                    dueAt: selected ? (i % 2 ? "2021-01-01T00:00:00.000Z" : "2022-01-01T00:00:00.000Z")
                        : i % 3 === 0 ? null : i % 3 === 1 ? "2030-01-01T00:00:00.000Z" : "2022-01-01T00:00:00.000Z",
                    topic: selected ? "rare" : "common",
                    assignee: selected ? "gull" : null,
                    ...(selected ? { project: project.key, epic: epic.key } : {}),
                }, selected ? undefined : { author: { kind: "session", sessionId: "seed" } });
                if (selected) {
                    matches.add(task.id);
                    store.recordSession(task.id, "selected-session");
                    store.addComment(task.id, { body: "Observation", commentKind: "finding" });
                    let todo = store.createTodo({ title: `todo ${i}`, status: "done" }, { author: { kind: "session", sessionId: "seed" } });
                    todos.add(todo.id);
                    let child = store.createTask({ title: `child ${i}`, status: "done", parent: parent.id,
                        dueAt: i % 2 ? null : "2030-01-01T00:00:00.000Z" }, { author: { kind: "session", sessionId: "seed" } });
                    children.add(child.id);
                    if (i % 5 === 0) {
                        setSystemTime(updatedTime(i));
                        todo = store.updateTodo(todo.id, { title: `${todo.title} revised` });
                        child = store.updateTask(child.id, { title: `${child.title} revised` });
                    }
                    allTodos.push(todo);
                    all.push(child);
                }
                if (i % 5 === 0) {
                    setSystemTime(updatedTime(i));
                    task = store.updateTask(task.id, { title: `${task.title} revised` });
                }
                all.push(task);
            }
            setSystemTime(Date.parse("2026-01-01T00:00:00.000Z"));
            const cases: FilterCase[] = [
                { name: "kind", options: { kind: "todo" }, ids: todos },
                { name: "status", options: { status: "in_progress" }, ids: matches },
                { name: "project", options: { project: project.key }, ids: matches },
                { name: "epic", options: { epic: epic.key }, ids: matches },
                { name: "parent", options: { parent: parent.id }, ids: children },
                { name: "topic", options: { topic: "rare" }, ids: matches },
                { name: "assignee", options: { assignee: "gull" }, ids: matches },
                { name: "session", options: { session: "selected-session" }, ids: matches },
                { name: "commentKind", options: { commentKind: "finding" }, ids: matches },
                { name: "q", options: { q: "needle" }, ids: matches },
                { name: "maxPriority", options: { maxPriority: 1 }, ids: matches },
                { name: "staleAfterMs", options: { staleAfterMs: 1000 }, ids: matches },
                { name: "overdue", options: { overdue: true }, ids: matches },
                { name: "createdByMe", options: { createdByMe: true }, ids: matches },
                { name: "openOnly", options: { openOnly: true }, ids: matches },
            ];
            expect(all).toHaveLength(1206 + count);
            expect(allTodos).toHaveLength(count);
            if (count >= 500 && count <= 502) {
                const context = contextOf(store);
                const db = context.db;
                const statements: string[] = [];
                context.db = new Proxy(db, {
                    get(target, property) {
                        if (property === "query") return (sql: string) => {
                            statements.push(sql);
                            return target.query(sql);
                        };
                        const value = Reflect.get(target, property, target);
                        return typeof value === "function" ? value.bind(target) : value;
                    },
                });
                try {
                    store.listTasks({ topic: "rare", limit: 100 });
                } finally {
                    context.db = db;
                }
                expect(statements.some(sql => sql.includes("json_each(?)")), `candidate path ${count}`).toBe(count === 500);
            }
            for (const order of orders) {
                const ordered = sorted(all, order);
                const orderedTodos = sorted(allTodos, order);
                for (const entry of cases) {
                    const baseline = entry.name === "kind" ? orderedTodos : ordered;
                    const expected = baseline.filter(row => entry.ids.has(row.id)).map(row => row.id);
                    expect(expected, `${entry.name} fixture ${order}`).toHaveLength(count);
                    const limits = entry.name === "topic" && count >= 500 && count <= 502 ? [73, 100] : [100];
                    for (const limit of limits) {
                        const actual = collect(cursor => store.listTasks({ ...entry.options, order, limit, cursor }));
                        expect(actual.map(row => row.id), `${entry.name} ${order} limit ${limit}`).toEqual(expected);
                    }
                }
            }
        } finally {
            store.close();
            setSystemTime();
        }
    }, 120000);
}
