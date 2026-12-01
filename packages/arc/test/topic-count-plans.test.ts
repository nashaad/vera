import { expect, test } from "bun:test";
import type { SQLQueryBindings } from "bun:sqlite";
import { openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";

test("@core rare topic counts use the topic index for status and project", () => {
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        for (let i = 0; i < 300; i++) store.createTask({ title: `Task ${i}`, topic: i < 4 ? "rare" : "common", status: i % 2 ? "ready" : "blocked" });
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
                    if (!sql.includes("GROUP BY")) return statement;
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
        for (const group of ["status", "project"] as const) {
            plans.length = 0;
            const result = store.countTasks({ topic: "rare" }, group);
            expect(result.groups.reduce((total, row) => total + row.count, 0)).toBe(4);
            expect(plans).toHaveLength(1);
            expect(plans[0]!.join(" | ")).toMatch(/tasks_topic_filter \(place=\? AND kind=\? AND topic=\?/);
        }
    } finally {
        store.close();
    }
});
