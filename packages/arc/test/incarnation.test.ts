import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, openExistingArcStore } from "../src/index.ts";
import { restoreVersion6Schema } from "./legacy-store-fixture.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };

function directory(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-incarnation-"));
    dirs.push(dir);
    return dir;
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("migration 6 gives a version 5 store a persistent incarnation", () => {
    const path = join(directory(), "arc.db");
    const initial = openArcStore({ path, ...identity });
    const task = initial.createTask({ title: "preserved" });
    initial.close();
    let db = new Database(path);
    restoreVersion6Schema(db);
    db.exec("ALTER TABLE meta DROP COLUMN incarnation; DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 5");
    db.close();

    expect(() => openArcStore({ path, account: "other", place: "mbp" })).toThrow();
    db = new Database(path, { readonly: true });
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 5 });
    expect(db.query("SELECT name FROM pragma_table_info('meta') WHERE name = 'incarnation'").get()).toBeNull();
    db.close();

    const upgraded = openArcStore({ path, ...identity });
    const incarnation = upgraded.incarnation;
    expect(incarnation).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(upgraded.getTask(task.id)).toEqual(task);
    upgraded.close();
    const reopened = openExistingArcStore({ path, ...identity, incarnation });
    expect(reopened.incarnation).toBe(incarnation);
    expect(reopened.getTask(task.id)).toEqual(task);
    reopened.close();
});

test("existing-only open does not create or initialize a store", () => {
    const dir = directory();
    const path = join(dir, "missing", "arc.db");
    const incarnation = crypto.randomUUID();
    expect(() => openExistingArcStore({ path, ...identity, incarnation })).toThrow();
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(dir, "missing"))).toBe(false);
    const empty = join(dir, "empty.db");
    writeFileSync(empty, "");
    expect(() => openExistingArcStore({ path: empty, ...identity, incarnation })).toThrow();
    expect(readFileSync(empty).length).toBe(0);
    expect(() => openExistingArcStore({ path: ":memory:", ...identity, incarnation })).toThrow();
});

test("existing-only open refuses a different account, place or incarnation", () => {
    const path = join(directory(), "arc.db");
    const created = openArcStore({ path, ...identity });
    const incarnation = created.incarnation;
    created.createTask({ title: "kept" });
    created.close();
    expect(() => openExistingArcStore({ path, account: "other", place: "mbp", incarnation })).toThrow();
    expect(() => openExistingArcStore({ path, account: "nash", place: "mini", incarnation })).toThrow();
    expect(() => openExistingArcStore({ path, ...identity, incarnation: crypto.randomUUID() })).toThrow("incarnation");
    const reopened = openExistingArcStore({ path, ...identity, incarnation });
    expect(reopened.listTasks().items.map(item => item.title)).toEqual(["kept"]);
    reopened.close();
});

test("a replacement store with the same account and place is refused", () => {
    const dir = directory();
    const path = join(dir, "arc.db");
    const replacement = join(dir, "replacement.db");
    const original = openArcStore({ path, ...identity });
    const incarnation = original.incarnation;
    original.close();
    const fresh = openArcStore({ path: replacement, ...identity });
    const replacementIncarnation = fresh.incarnation;
    expect(replacementIncarnation).not.toBe(incarnation);
    fresh.close();
    renameSync(replacement, path);
    expect(() => openExistingArcStore({ path, ...identity, incarnation })).toThrow("incarnation");
    const reopened = openExistingArcStore({ path, ...identity, incarnation: replacementIncarnation });
    expect(reopened.incarnation).toBe(replacementIncarnation);
    reopened.close();
});

test("a missing or invalid incarnation is not silently regenerated", () => {
    const path = join(directory(), "arc.db");
    const store = openArcStore({ path, ...identity });
    const incarnation = store.incarnation;
    store.close();
    const db = new Database(path);
    db.exec("UPDATE meta SET incarnation = NULL");
    db.close();
    expect(() => openExistingArcStore({ path, ...identity, incarnation })).toThrow("incarnation");
    expect(() => openArcStore({ path, ...identity })).toThrow("incarnation");
    const check = new Database(path, { readonly: true });
    expect(check.query("SELECT incarnation FROM meta").get()).toEqual({ incarnation: null });
    check.close();
});
