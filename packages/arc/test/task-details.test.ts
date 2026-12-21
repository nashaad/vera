import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";
import { contextOf } from "../src/internal.ts";

const dirs: string[] = [];
const identity = { account: "crow", place: "ship" };
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-task-details-"));
    dirs.push(dir);
    return join(dir, "arc.sqlite");
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("@core open tasks list in id order, skip done, failed, todos and archived tasks", () => {
    const store = openArcStore({ path: path(), ...identity });
    const first = store.createTask({ title: "first" });
    store.createTask({ title: "done", status: "done" });
    store.createTask({ title: "failed", status: "failed" });
    store.createTodo({ title: "todo" });
    const archived = store.createTask({ title: "archived" });
    store.archiveTask(archived.id);
    const last = store.createTask({ title: "last", status: "in_progress" });
    const page = store.listTaskDetails({ state: "open" });
    expect(page.items.map(item => item.id)).toEqual([first.id, last.id]);
    expect(page.items[1]).toMatchObject({ status: "in_progress", queuePosition: null, waitsOn: [] });
    expect(page.nextCursor).toBeNull();
});

test("@core finished tasks are done only, ordered by status change, and since keeps later rows", async () => {
    const store = openArcStore({ path: path(), ...identity });
    const early = store.createTask({ title: "early", status: "done" });
    store.createTask({ title: "failed", status: "failed" });
    await Bun.sleep(5);
    const late = store.createTask({ title: "late", status: "done" });
    const all = store.listTaskDetails({ state: "finished" });
    expect(all.items.map(item => item.id)).toEqual([early.id, late.id]);
    expect(all.items[0]!.statusChangedAt).toBe(early.updatedAt);
    const cut = store.listTaskDetails({ state: "finished", since: all.items[1]!.statusChangedAt });
    expect(cut.items.map(item => item.id)).toEqual([late.id]);
    expect(store.listTaskDetails({ state: "finished", since: "2999-01-01T00:00:00.000Z" }).items).toEqual([]);
});

test("@core invalid requests are rejected", () => {
    const store = openArcStore({ path: path(), ...identity });
    expect(() => store.listTaskDetails({ state: "other" as never })).toThrow();
    expect(() => store.listTaskDetails({ state: "open", since: "2026-01-01T00:00:00.000Z" })).toThrow();
    expect(() => store.listTaskDetails({ state: "finished", since: "not a date" })).toThrow();
    expect(() => store.listTaskDetails({ state: "open", limit: 0 })).toThrow();
    expect(store.listTaskDetails({ state: "open", limit: 500 }).items.length).toBeLessThanOrEqual(200);
});

test("@core paging walks every open task once and cursors are bound to their options", () => {
    const store = openArcStore({ path: path(), ...identity });
    const ids = Array.from({ length: 5 }, (_, index) => store.createTask({ title: `Task ${index}` }).id);
    const first = store.listTaskDetails({ state: "open", limit: 2 });
    const second = store.listTaskDetails({ state: "open", limit: 2, cursor: first.nextCursor });
    const third = store.listTaskDetails({ state: "open", limit: 2, cursor: second.nextCursor });
    expect([...first.items, ...second.items, ...third.items].map(item => item.id)).toEqual(ids);
    expect(third.nextCursor).toBeNull();
    const openCursor = first.nextCursor!;
    expect(() => store.listTaskDetails({ state: "finished", cursor: openCursor })).toThrow();
    expect(() => store.listTaskDetails({ state: "open", limit: 2, cursor: "not-a-cursor" })).toThrow();
});

test("@core finished paging keeps the order across a page boundary and cursors bind since", () => {
    const store = openArcStore({ path: path(), ...identity });
    const ids = Array.from({ length: 4 }, (_, index) => store.createTask({ title: `Done ${index}`, status: "done" }).id);
    const first = store.listTaskDetails({ state: "finished", limit: 3 });
    const second = store.listTaskDetails({ state: "finished", limit: 3, cursor: first.nextCursor });
    expect([...first.items, ...second.items].map(item => item.id)).toEqual(ids);
    expect(() => store.listTaskDetails({ state: "finished", since: "2000-01-01T00:00:00.000Z", cursor: first.nextCursor! })).toThrow();
});

test("@core a page stops before its bodies pass 1 MiB and keeps at least one task", () => {
    const store = openArcStore({ path: path(), ...identity });
    const body = "b".repeat(250_000);
    const ids = Array.from({ length: 5 }, (_, index) => store.createTask({ title: `Big ${index}`, body }).id);
    const first = store.listTaskDetails({ state: "open" });
    expect(first.items).toHaveLength(4);
    expect(first.nextCursor).not.toBeNull();
    const second = store.listTaskDetails({ state: "open", cursor: first.nextCursor });
    expect(second.items.map(item => item.id)).toEqual([ids[4]!]);
    expect(second.items[0]!.body).toBe(body);
    expect(second.nextCursor).toBeNull();
});

test("@core bodies are read only for the returned rows", () => {
    const store = openArcStore({ path: path(), ...identity });
    store.createTask({ title: "one", body: "first body" });
    store.createTask({ title: "two", body: "second body" });
    const page = store.listTaskDetails({ state: "open", limit: 1 });
    expect(page.items.map(item => item.body)).toEqual(["first body"]);
});

test("@core waitsOn lists direct prerequisites with their status and archived flag", () => {
    const store = openArcStore({ path: path(), ...identity });
    const waiting = store.createTask({ title: "waiting" });
    const done = store.createTask({ title: "done", status: "done" });
    const failed = store.createTask({ title: "failed", status: "failed" });
    const archived = store.createTask({ title: "archived" });
    store.archiveTask(archived.id);
    for (const dependency of [done, failed, archived]) store.addDependency(waiting.id, dependency.id);
    const item = store.listTaskDetails({ state: "open" }).items.find(task => task.id === waiting.id)!;
    expect(item.waitsOn).toEqual([
        { id: done.shortId, status: "done", archived: false },
        { id: failed.shortId, status: "failed", archived: false },
        { id: archived.shortId, status: "draft", archived: true },
    ]);
});

test("@core queuePosition is set for queued open tasks", () => {
    const store = openArcStore({ path: path(), ...identity });
    const task = store.createTask({ title: "queued" });
    store.enqueueTask(task.id);
    expect(store.listTaskDetails({ state: "open" }).items[0]!.queuePosition).toBe(1);
});

test("@core tasks of another place are not listed", () => {
    const store = openArcStore({ path: path(), ...identity });
    const here = store.createTask({ title: "here" });
    const openThere = store.createTask({ title: "open there" });
    const doneThere = store.createTask({ title: "done there", status: "done" });
    const moveAway = contextOf(store).db.query("UPDATE tasks SET place = 'other' WHERE number = ?");
    moveAway.run(openThere.number);
    moveAway.run(doneThere.number);
    expect(store.listTaskDetails({ state: "open" }).items.map(item => item.id)).toEqual([here.id]);
    expect(store.listTaskDetails({ state: "finished" }).items).toEqual([]);
});

test("@core the finish time stays when a finished task is edited later", async () => {
    const store = openArcStore({ path: path(), ...identity });
    const task = store.createTask({ title: "finished", status: "done" });
    const finishedAt = store.listTaskDetails({ state: "finished" }).items[0]!.statusChangedAt;
    await Bun.sleep(5);
    const edited = store.updateTask(task.id, { title: "finished, renamed" });
    expect(edited.updatedAt > finishedAt).toBe(true);
    expect(store.listTaskDetails({ state: "finished" }).items[0]!.statusChangedAt).toBe(finishedAt);
});

test("@core the page cap counts bytes, not characters", () => {
    const store = openArcStore({ path: path(), ...identity });
    const body = "é".repeat(120_000);
    for (let index = 0; index < 5; index++) store.createTask({ title: `Wide ${index}`, body });
    expect(store.listTaskDetails({ state: "open" }).items).toHaveLength(4);
});
