import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";
import type { ArcStore, TaskGroupCount } from "../src/types.ts";

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function openStore(): ArcStore {
    const dir = mkdtempSync(join(tmpdir(), "arc-priority-"));
    dirs.push(dir);
    return openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
}

function allGroups(store: ArcStore, options: Parameters<ArcStore["countTasks"]>[0], limit: number): TaskGroupCount[] {
    const result: TaskGroupCount[] = [];
    let cursor: string | null = null;
    do {
        const page = store.countTasks({ ...options, limit, cursor }, "priority");
        result.push(...page.groups);
        cursor = page.nextCursor;
        if (result.length > 20) throw new Error("Repeated group page");
    } while (cursor);
    return result;
}

function seed(store: ArcStore): void {
    store.createTask({ title: "p1 a", priority: 1 });
    store.createTask({ title: "p1 b", priority: 1, status: "done" });
    store.createTask({ title: "p3", priority: 3 });
    store.createTask({ title: "p5", priority: 5 });
    store.createTask({ title: "none" });
    store.createTask({ title: "none done", status: "done" });
}

test("@core priority groups run 1 to 5 then no priority last", () => {
    const store = openStore();
    try {
        seed(store);
        expect(store.countTasks({}, "priority").groups).toEqual([
            { key: 1, count: 2 }, { key: 3, count: 1 }, { key: 5, count: 1 }, { key: 0, count: 2 },
        ]);
    } finally {
        store.close();
    }
});

test("@core priority groups page through all six keys with limit 1", () => {
    const store = openStore();
    try {
        seed(store);
        store.createTask({ title: "p2", priority: 2 });
        store.createTask({ title: "p4", priority: 4 });
        expect(allGroups(store, {}, 1).map(group => group.key)).toEqual([1, 2, 3, 4, 5, 0]);
        expect(allGroups(store, {}, 2).map(group => group.key)).toEqual([1, 2, 3, 4, 5, 0]);
    } finally {
        store.close();
    }
});

test("@core priority groups honour openOnly and leave archived tasks out", () => {
    const store = openStore();
    try {
        seed(store);
        const archived = store.createTask({ title: "archived p2", priority: 2 });
        store.archiveTask(archived.id);
        expect(store.countTasks({}, "priority").groups.some(group => group.key === 2)).toBe(false);
        expect(store.countTasks({ openOnly: true }, "priority").groups).toEqual([
            { key: 1, count: 1 }, { key: 3, count: 1 }, { key: 5, count: 1 }, { key: 0, count: 1 },
        ]);
    } finally {
        store.close();
    }
});

test("@core priority grouping refuses todos and projects", () => {
    const store = openStore();
    try {
        expect(() => store.countTodos({}, "priority" as never)).toThrow("Invalid todo grouping");
        expect(() => store.countProjects({}, "priority" as never)).toThrow("Invalid project grouping");
        expect(() => store.countTasks({ kind: "todo" }, "priority")).toThrow("Invalid task grouping");
    } finally {
        store.close();
    }
});
