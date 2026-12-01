import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openArcStore } from "../src/index";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-dependencies-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("@core dependency links return current tasks in both directions and persist", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const task = store.createTask({ title: "task" });
    const dependency = store.createTodo({ title: "dependency" });
    store.addDependency(task.shortId, dependency.id);
    store.addDependency(task.id, dependency.shortId);
    store.updateTodo(dependency.id, { title: "updated", status: "done" });
    const dependencies = store.listDependencies(task.id).items;
    expect(dependencies).toHaveLength(1);
    expect(dependencies[0]).toMatchObject({ id: dependency.id, title: "updated", status: "done", kind: "todo" });
    expect(dependencies[0]).not.toHaveProperty("body");
    const dependents = store.listDependents(dependency.shortId).items;
    expect(dependents).toHaveLength(1);
    expect(dependents[0]).toMatchObject({ id: task.id, title: "task", kind: "task" });
    expect(dependents[0]).not.toHaveProperty("body");
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.listDependencies(task.id).items.map(item => item.id)).toEqual([dependency.id]);
    expect(store.listDependents(dependency.id).items.map(item => item.id)).toEqual([task.id]);
    store.removeDependency(task.id, dependency.id);
    store.removeDependency(task.id, dependency.id);
    expect(store.listDependencies(task.id).items).toEqual([]);
    expect(store.listDependents(dependency.id).items).toEqual([]);
    store.close();
    store = openArcStore({ path: file, ...identity });
    expect(store.listDependencies(task.id).items).toEqual([]);
    store.close();
});

test("@core dependency writes validate references and reject cycles atomically", () => {
    const store = openArcStore({ path: path(), ...identity });
    const a = store.createTask({ title: "a" });
    const b = store.createTask({ title: "b" });
    const c = store.createTask({ title: "c" });
    store.addDependency(a.id, b.id);
    store.addDependency(b.id, c.id);
    expect(() => store.addDependency(a.id, a.shortId)).toThrow();
    expect(() => store.addDependency(c.id, a.id)).toThrow();
    expect(store.listDependencies(c.id).items).toEqual([]);
    expect(store.listDependencies(a.id).items.map(item => item.id)).toEqual([b.id]);
    expect(store.listDependencies(b.id).items.map(item => item.id)).toEqual([c.id]);
    expect(() => store.addDependency("mbp-999", a.id)).toThrow();
    expect(() => store.addDependency(a.id, "mbp-999")).toThrow();
    expect(() => store.removeDependency("mbp-999", a.id)).toThrow();
    expect(() => store.removeDependency(a.id, "mbp-999")).toThrow();
    expect(() => store.listDependencies("mbp-999")).toThrow();
    expect(() => store.listDependents("mbp-999")).toThrow();
    store.removeDependency(b.id, c.id);
    store.addDependency(c.id, a.id);
    expect(store.listDependencies(c.id).items.map(item => item.id)).toEqual([a.id]);
    store.close();
});

test("@core dependency lists page in both directions with bound cursors", () => {
    const store = openArcStore({ path: path(), ...identity });
    const root = store.createTask({ title: "root" });
    const other = store.createTask({ title: "other" });
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
        const task = store.createTask({ title: `task ${i}` });
        ids.push(task.id);
        store.addDependency(root.id, task.id);
        store.addDependency(task.id, other.id);
    }
    for (const direction of ["dependencies", "dependents"] as const) {
        const list = direction === "dependencies"
            ? (cursor: string | null, order: "oldest" | "newest") => store.listDependencies(root.id, { limit: 2, cursor, order })
            : (cursor: string | null, order: "oldest" | "newest") => store.listDependents(other.id, { limit: 2, cursor, order });
        for (const order of ["oldest", "newest"] as const) {
            let cursor: string | null = null;
            const seen: string[] = [];
            do {
                const page = list(cursor, order);
                seen.push(...page.items.map(item => item.id));
                cursor = page.nextCursor;
            } while (cursor);
            expect(seen).toEqual(order === "oldest" ? ids : [...ids].reverse());
        }
    }
    const cursor = store.listDependencies(root.id, { limit: 2, order: "oldest" }).nextCursor!;
    expect(() => store.listDependencies(other.id, { cursor, order: "oldest" })).toThrow();
    expect(() => store.listDependents(root.id, { cursor, order: "oldest" })).toThrow();
    expect(() => store.listDependencies(root.id, { cursor, order: "newest" })).toThrow();
    expect(() => store.listDependencies(root.id, { cursor, order: "oldest", includeArchived: false })).toThrow();
    store.archiveTask(ids[0]!);
    expect(store.listDependencies(root.id).items).toHaveLength(7);
    expect(store.listDependencies(root.id, { includeArchived: false }).items).toHaveLength(6);
    store.close();
});

test("@core dependency page sizes default to 50 and cap at 200", () => {
    const store = openArcStore({ path: path(), ...identity });
    const root = store.createTask({ title: "root" });
    for (let i = 0; i < 205; i++) {
        const task = store.createTask({ title: `task ${i}` });
        store.addDependency(root.id, task.id);
    }
    expect(store.listDependencies(root.id).items).toHaveLength(50);
    const page = store.listDependencies(root.id, { limit: 1000 });
    expect(page.items).toHaveLength(200);
    expect(store.listDependencies(root.id, { limit: 1000, cursor: page.nextCursor }).items).toHaveLength(5);
    expect(() => store.listDependencies(root.id, { limit: 0 })).toThrow();
    store.close();
});

test("@core concurrent opposite dependencies cannot create a cycle", async () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const a = store.createTask({ title: "a" });
    const b = store.createTask({ title: "b" });
    const worker = fileURLToPath(new URL("./dependency-worker.ts", import.meta.url));
    const readyA = file + ".a";
    const readyB = file + ".b";
    const first = Bun.spawn([process.execPath, worker, file, a.id, b.id, readyA, readyB], { stdout: "pipe", stderr: "pipe" });
    const second = Bun.spawn([process.execPath, worker, file, b.id, a.id, readyB, readyA], { stdout: "pipe", stderr: "pipe" });
    const results = await Promise.all([first.exited, second.exited]);
    const [outA, outB, errA, errB] = await Promise.all([
        new Response(first.stdout).text(), new Response(second.stdout).text(),
        new Response(first.stderr).text(), new Response(second.stderr).text(),
    ]);
    expect([results, errA, errB]).toEqual([[0, 0], "", ""]);
    expect([outA.trim(), outB.trim()].sort()).toEqual(["added", "cycle"]);
    expect(store.listDependencies(a.id).items.length + store.listDependencies(b.id).items.length).toBe(1);
    store.close();
});

test("@core dependency references resolve aliases", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    const a = store.createTask({ title: "a" });
    const b = store.createTask({ title: "b" });
    store.close();
    const db = new Database(file);
    db.query("INSERT INTO aliases (old_id, task_id) SELECT ?, id FROM tasks WHERE place = ? AND number = ?").run("old-a", "mbp", a.number);
    db.query("INSERT INTO aliases (old_id, task_id) SELECT ?, id FROM tasks WHERE place = ? AND number = ?").run("old-b", "mbp", b.number);
    db.close();
    store = openArcStore({ path: file, ...identity });
    store.addDependency("old-a", "old-b");
    expect(store.listDependencies(a.id).items.map(item => item.id)).toEqual([b.id]);
    expect(store.listDependents("old-b").items.map(item => item.id)).toEqual([a.id]);
    store.removeDependency("old-a", b.shortId);
    expect(store.listDependencies(a.id).items).toEqual([]);
    store.close();
});
