import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core all task pages select summary columns with new orders", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-summary-pages-"));
    dirs.push(dir);
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        const root = store.createTask({ title: "root", body: "secret root", status: "ready", dueAt: "2000-01-01T00:00:00.000Z" });
        const dependency = store.createTask({ title: "dependency", body: "secret dependency", status: "ready", dueAt: "2000-01-02T00:00:00.000Z" });
        store.createTodo({ title: "todo", body: "secret todo", dueAt: "2000-01-01T00:00:00.000Z" });
        store.addDependency(root.id, dependency.id);
        const db = contextOf(store).db;
        const original = db.query;
        const queries: string[] = [];
        db.query = ((sql: string) => {
            if (sql.includes("AS parent_number")) queries.push(sql);
            return original.call(db, sql);
        }) as typeof db.query;
        try {
            const pages = [store.listTasks({ order: "due", overdue: true }), store.listTodos({ order: "due" }),
                store.listReady(), store.listDependencies(root.id, { order: "due" }),
                store.listDependents(dependency.id, { order: "due" })];
            expect(queries).toHaveLength(5);
            for (const query of queries) expect(query).not.toContain(", body FROM tasks");
            for (const page of pages) {
                expect(page.items.length).toBeGreaterThan(0);
                for (const item of page.items) expect(item).not.toHaveProperty("body");
            }
        } finally {
            db.query = original;
        }
        expect(store.getTask(root.id)?.body).toBe("secret root");
    } finally {
        store.close();
    }
});
