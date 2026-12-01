import { expect, test } from "bun:test";
import type { SQLQueryBindings } from "bun:sqlite";
import { openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";
import type { ArcTaskSummary, Page, TaskListOptions, TaskListOrder } from "../src/types.ts";

function collect(list: (cursor: string | null) => Page<ArcTaskSummary>): ArcTaskSummary[] {
    const items: ArcTaskSummary[] = [];
    let cursor: string | null = null;
    do {
        const page = list(cursor);
        items.push(...page.items);
        cursor = page.nextCursor;
        if (items.length > 200) throw new Error("Repeated page");
    } while (cursor);
    return items;
}

test("epic filter respects own membership, inheritance and null across pages and aggregates", () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        const project = store.createProject({ name: "Voyage" });
        const first = store.createEpic({ project: project.key, name: "Chart" });
        const second = store.createEpic({ project: project.key, name: "Sail" });
        const parent = store.createTask({ title: "Parent", epic: first.key, status: "ready" });
        store.createTask({ title: "Inherited", parent: parent.id, status: "ready" });
        const override = store.createTask({ title: "Override", parent: parent.id, status: "ready" });
        store.createTask({ title: "Direct", epic: first.key, status: "blocked" });
        store.createTask({ title: "Other", epic: second.key, status: "ready" });
        const noEpic = store.createTask({ title: "No epic", project: project.key, status: "ready" });
        store.createTask({ title: "No epic child", parent: noEpic.id, status: "ready" });
        for (let i = 0; i < 40; i++) store.createTask({ title: `Filler ${i}` });
        const db = contextOf(store).db;
        db.query("UPDATE tasks SET epic_id = ? WHERE place = ? AND number = ?").run(second.key, "ship", override.number);
        const orders: TaskListOrder[] = ["recently_updated", "oldest", "newest", "priority", "due"];
        const filters: TaskListOptions[] = [
            { epic: first.key }, { epic: second.key }, { epic: null },
            { epic: first.key, project: project.key, status: "ready" },
            { epic: second.key, parent: parent.id, status: "ready" },
        ];
        for (const order of orders) {
            const all = collect(cursor => store.listTasks({ order, limit: 3, cursor }));
            for (const filter of filters) {
                const expected = all.filter(item => item.epic === filter.epic
                    && (filter.project === undefined || item.project === filter.project)
                    && (filter.parent === undefined || item.parent === filter.parent)
                    && (filter.status === undefined || item.status === filter.status));
                const actual = collect(cursor => store.listTasks({ ...filter, order, limit: 2, cursor }));
                expect(actual.map(item => item.id)).toEqual(expected.map(item => item.id));
            }
        }
        expect(store.countTasks({ epic: first.key, project: "Voyage", parent: parent.id, status: "ready" }, "status").groups)
            .toEqual([{ key: "ready", count: 1 }]);
        expect(store.countTasks({ epic: second.key, project: "Voyage", parent: parent.id, status: "ready" }, "status").groups)
            .toEqual([{ key: "ready", count: 1 }]);
        expect(() => store.countTasks({ epic: first.key, project: "missing" }, "status")).toThrow("Project not found");
        expect(() => store.countTasks({ epic: first.key, parent: "missing" }, "status")).toThrow("Parent task not found");
    } finally {
        store.close();
    }
});

test("epic filtering resolves a parent outside the current place", () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        const project = store.createProject({ name: "Project" });
        const epic = store.createEpic({ name: "Epic", project: project.key });
        const parent = store.createTask({ title: "Parent", epic: epic.key });
        const child = store.createTask({ title: "Child", parent: parent.id });
        contextOf(store).db.query("UPDATE tasks SET place = 'other' WHERE number = ? AND place = 'ship'").run(parent.number);
        expect(store.listTasks({ epic: epic.key }).items.map(row => row.id)).toEqual([child.id]);
    } finally {
        store.close();
    }
});

test("epic list plan starts from epic and parent key indexes", () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        const project = store.createProject({ name: "Voyage" });
        const epic = store.createEpic({ project: project.key, name: "Chart" });
        const parent = store.createTask({ title: "Parent", epic: epic.key });
        store.createTask({ title: "Child", parent: parent.id });
        for (let i = 0; i < 40; i++) store.createTask({ title: `Filler ${i}` });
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
                    if (!sql.includes("SELECT own.id") || !sql.includes("UNION ALL")) return statement;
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
        collect(cursor => store.listTasks({ epic: epic.key, limit: 1, cursor }));
        expect(plans.length).toBeGreaterThan(0);
        for (const plan of plans) {
            const detail = plan.join(" | ");
            expect(detail).toMatch(/SEARCH own USING (?:COVERING )?INDEX \S+ \(place=\? AND epic_id=\?/);
            expect(detail).toMatch(/SEARCH parent USING (?:COVERING )?INDEX \S+ \(epic_id=\?/);
            expect(detail).toMatch(/SEARCH child USING (?:COVERING )?INDEX \S+ \(parent_id=\?/);
        }
    } finally {
        store.close();
    }
});
