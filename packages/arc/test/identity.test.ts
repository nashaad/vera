import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, readArcStoreIdentity } from "../src/index.ts";

const dirs: string[] = [];
function path(): string {
    const dir = mkdtempSync(join(tmpdir(), "arc-identity-"));
    dirs.push(dir);
    return join(dir, "store.sqlite");
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const identity = { account: "nash", place: "mbp" };

test("@core identity reads existing stores without changing files and rejects invalid databases", () => {
    const file = path();
    expect(readArcStoreIdentity(file)).toBeNull();
    expect(existsSync(file)).toBe(false);
    const store = openArcStore({ path: file, ...identity });
    store.close();
    const before = readFileSync(file);
    const files = readdirSync(join(file, ".."));
    expect(readArcStoreIdentity(file)).toEqual(identity);
    expect(readFileSync(file)).toEqual(before);
    expect(readdirSync(join(file, ".."))).toEqual(files);
    writeFileSync(file, "not a database");
    expect(() => readArcStoreIdentity(file)).toThrow();
    expect(readFileSync(file, "utf8")).toBe("not a database");
    const empty = path();
    writeFileSync(empty, "");
    expect(() => readArcStoreIdentity(empty)).toThrow();
});

for (const size of [0, 32 * 1024]) {
    test(`@core identity reads a store with a ${size}-byte shared-memory file and no WAL`, () => {
        const file = path();
        const store = openArcStore({ path: file, ...identity });
        store.close();
        const db = new Database(file);
        try {
            expect(db.query<{ busy: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy).toBe(0);
        } finally {
            db.close();
        }
        rmSync(`${file}-wal`, { force: true });
        rmSync(`${file}-shm`, { force: true });
        expect(existsSync(`${file}-wal`)).toBe(false);
        const sharedMemory = Buffer.alloc(size);
        writeFileSync(`${file}-shm`, sharedMemory);
        const databaseBefore = readFileSync(file);
        expect(readArcStoreIdentity(file)).toEqual(identity);
        expect(readFileSync(file)).toEqual(databaseBefore);
        expect(readFileSync(`${file}-shm`)).toEqual(sharedMemory);
        expect(existsSync(`${file}-wal`)).toBe(false);
    });
}

test("@core identity reads the latest WAL without changing the database or WAL", () => {
    const file = path();
    const copy = path();
    const store = openArcStore({ path: file, ...identity });
    try {
        store.setPlace("mini");
        copyFileSync(file, copy);
        copyFileSync(`${file}-wal`, `${copy}-wal`);
        const databaseBefore = readFileSync(copy);
        const walBefore = readFileSync(`${copy}-wal`);
        expect(existsSync(`${copy}-shm`)).toBe(false);
        expect(readArcStoreIdentity(copy)).toEqual({ account: "nash", place: "mini" });
        expect(readFileSync(copy)).toEqual(databaseBefore);
        expect(readFileSync(`${copy}-wal`)).toEqual(walBefore);
    } finally {
        store.close();
    }
});

test("@core place changes persist and update the live counter and context", () => {
    const file = path();
    let store = openArcStore({ path: file, ...identity });
    expect(() => store.setPlace("Bad-name")).toThrow();
    store.setPlace("mini");
    expect(readArcStoreIdentity(file)).toEqual({ account: "nash", place: "mini" });
    store.close();
    expect(() => openArcStore({ path: file, ...identity })).toThrow();
    store = openArcStore({ path: file, account: "nash", place: "mini" });
    store.setPlace("mini");
    expect(store.createTask({ title: "Map" }).id).toBe("nash/mini/1");
    expect(() => store.setPlace("mini")).toThrow("records or aliases");
    store.close();
});

for (const kind of ["task", "todo", "project", "alias"] as const) {
    for (const archived of kind === "alias" ? [false] : [false, true]) {
        test(`@core place change refuses ${archived ? "archived " : ""}${kind} without partial mutation`, () => {
            const file = path();
            const store = openArcStore({ path: file, ...identity });
            if (kind === "task") {
                const task = store.createTask({ title: "Map" });
                if (archived) store.archiveTask(task.id);
            } else if (kind === "todo") {
                const todo = store.createTodo({ title: "Map" });
                if (archived) store.archiveTodo(todo.id);
            } else if (kind === "project") {
                const project = store.createProject({ name: "Crew" });
                if (archived) store.archiveProject(project.key);
            } else {
                const db = new Database(file);
                db.exec("PRAGMA foreign_keys = OFF");
                db.query("INSERT INTO aliases (old_id, task_id) VALUES (?, ?)").run("legacy", 999);
                db.close();
            }
            expect(() => store.setPlace("mini")).toThrow("records or aliases");
            expect(() => store.setPlace("mbp")).toThrow("records or aliases");
            expect(readArcStoreIdentity(file)).toEqual(identity);
            const db = new Database(file, { readonly: true });
            expect(db.query("SELECT place FROM counters").all()).toEqual([{ place: "mbp" }]);
            db.close();
            expect(store.createTask({ title: "After" }).id.startsWith("nash/mbp/")).toBe(true);
            store.close();
        });
    }
}

test("@core failed counter update rolls back identity and context", () => {
    const file = path();
    const store = openArcStore({ path: file, ...identity });
    const db = new Database(file);
    db.exec("INSERT INTO counters (place, value) VALUES ('mini', 0)");
    expect(() => store.setPlace("mini")).toThrow();
    expect(readArcStoreIdentity(file)).toEqual(identity);
    expect(db.query("SELECT place, value FROM counters ORDER BY place").all()).toEqual([
        { place: "mbp", value: 0 }, { place: "mini", value: 0 },
    ]);
    expect(store.createTask({ title: "After" }).id).toBe("nash/mbp/1");
    db.close();
    store.close();
});
