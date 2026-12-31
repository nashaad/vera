import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openArcStore, readArcStoreIdentity } from "../../packages/arc/src/index.ts";
import { Database } from "bun:sqlite";
import { ArcStoreUnavailableError, createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";

function temporaryDirectory(): string {
    return mkdtempSync(join(tmpdir(), "arc-host-store-"));
}

test("@core the identity probe reads a WAL store whose -wal file is gone", () => {
    const directory = temporaryDirectory();
    const path = join(directory, "arc.db");
    try {
        const store = openArcStore({ path, account: "crow", place: "mbp" });
        store.close();
        // A clean close checkpoints the WAL, but the header still says WAL.
        // This is the state where immutable=1 is refused.
        for (const suffix of ["-wal", "-shm"]) {
            const file = `${path}${suffix}`;
            if (existsSync(file)) unlinkSync(file);
        }
        expect(readArcStoreIdentity(path)).toEqual({ account: "crow", place: "mbp" });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core the host owner opens and closes a real store after startup", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "runtime", "arc.db");
    const started = Promise.withResolvers<boolean>();
    let defaultReads = 0;
    const owner = createHostArcOwner(path, started.promise, (file) => openHostArcStore(file, async () => {
        defaultReads++;
        return { account: "crow", place: "mbp" };
    }));
    try {
        const first = owner.get();
        const second = owner.get();
        await Promise.resolve();
        expect(existsSync(path)).toBe(false);
        expect(defaultReads).toBe(0);

        started.resolve(true);
        const opened = await first;
        expect(await second).toBe(opened);
        expect(defaultReads).toBe(1);
        expect(await owner.status()).toEqual({ state: "ready", account: "crow", place: "mbp" });
        opened.setPlace("mini");
        expect(await owner.status()).toEqual({ state: "ready", account: "crow", place: "mini" });
        const task = opened.store.createTask({ title: "Map" });
        expect(task.id).toBe("crow/mini/1");
        expect(() => opened.setPlace("mbp")).toThrow("records or aliases");

        owner.close();
        await expect(owner.get()).rejects.toBeInstanceOf(ArcStoreUnavailableError);
        expect(() => opened.store.getTask(task.id)).toThrow();
        expect(readArcStoreIdentity(path)).toEqual({ account: "crow", place: "mini" });
        const reopened = await openHostArcStore(path, async () => { throw new Error("defaults were read"); });
        try {
            expect(reopened.store.getTask(task.id)?.title).toBe("Map");
            expect(reopened.account).toBe("crow");
            expect(reopened.place).toBe("mini");
        } finally {
            reopened.close();
        }
    } finally {
        owner.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core a reopened host store retains task data and related records", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "arc.db");
    try {
        const opened = await openHostArcStore(path, async () => ({ account: "crow", place: "mbp" }));
        const project = opened.store.createProject({ name: "Chart room" });
        const first = opened.store.createTask({ title: "Mend the sail", project: project.name, body: "First" });
        const second = opened.store.createTask({ title: "Check the lamp", project: project.name });
        opened.store.updateTask(first.id, { body: "Second" });
        opened.store.addComment(second.id, { body: "At dawn" });
        opened.store.addDependency(second.id, first.id);
        opened.store.createTodo({ title: "Buy rope" });
        opened.store.createSavedFilter({ name: "Ready", filter: { status: "ready" }, view: { layout: "list", groupBy: null, order: "recently_updated", properties: [] } });
        const snapshot = {
            tasks: opened.store.listTasks({ includeArchived: true }),
            task: opened.store.getTask(first.id),
            history: opened.store.listBodyVersions(first.id),
            comments: opened.store.listComments(second.id),
            dependencies: opened.store.listDependencies(second.id),
            todos: opened.store.listTodos(),
            filters: opened.store.listSavedFilters(),
            events: opened.store.listEvents(),
        };
        opened.close();
        const reopened = await openHostArcStore(path, async () => { throw new Error("defaults were read"); });
        try {
            expect(reopened.store.listTasks({ includeArchived: true })).toEqual(snapshot.tasks);
            expect(reopened.store.getTask(first.id)).toEqual(snapshot.task);
            expect(reopened.store.listBodyVersions(first.id)).toEqual(snapshot.history);
            expect(reopened.store.listComments(second.id)).toEqual(snapshot.comments);
            expect(reopened.store.listDependencies(second.id)).toEqual(snapshot.dependencies);
            expect(reopened.store.listTodos()).toEqual(snapshot.todos);
            expect(reopened.store.listSavedFilters()).toEqual(snapshot.filters);
            expect(reopened.store.listEvents()).toEqual(snapshot.events);
        } finally {
            reopened.close();
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core the host cleans Arc images when it opens a store", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "arc.db");
    const images = join(directory, "arc-images");
    const staleTemp = join(images, `.${"a".repeat(64)}.png.${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}.tmp`);
    try {
        mkdirSync(images);
        writeFileSync(staleTemp, "partial");
        const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
        utimesSync(staleTemp, twoDaysAgo, twoDaysAgo);
        const opened = await openHostArcStore(path, async () => ({ account: "crow", place: "mbp" }));
        opened.close();
        expect(existsSync(staleTemp)).toBe(false);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core a failed Arc image cleanup is logged and the store still opens", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "arc.db");
    const events: { type: string; message?: string }[] = [];
    try {
        writeFileSync(join(directory, "arc-images"), "not a folder");
        const opened = await openHostArcStore(path, async () => ({ account: "crow", place: "mbp" }), event => events.push(event));
        try {
            expect(opened.store.createTask({ title: "Still works" }).title).toBe("Still works");
        } finally {
            opened.close();
        }
        expect(events.map(event => event.type)).toEqual(["arc_image_maintenance_failed"]);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core host opens a closed WAL store without sidecars", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "arc #.db");
    try {
        const store = openArcStore({ path, account: "crow", place: "mini" });
        const task = store.createTask({ title: "Map" });
        store.close();
        const db = new Database(path);
        expect(db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        db.close();
        rmSync(`${path}-wal`, { force: true });
        rmSync(`${path}-shm`, { force: true });
        const opened = await openHostArcStore(path, async () => { throw new Error("defaults were read"); });
        try {
            expect(opened.store.getTask(task.id)?.title).toBe("Map");
            expect(opened.place).toBe("mini");
        } finally {
            opened.close();
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

for (const size of [0, 32 * 1024]) {
    test(`@core host opens a store with a ${size}-byte shared-memory file and no WAL`, async () => {
        const directory = temporaryDirectory();
        const path = join(directory, "arc.db");
        try {
            const store = openArcStore({ path, account: "crow", place: "mini" });
            const task = store.createTask({ title: "Map" });
            store.close();
            const db = new Database(path);
            try {
                expect(db.query<{ busy: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy).toBe(0);
            } finally {
                db.close();
            }
            rmSync(`${path}-wal`, { force: true });
            rmSync(`${path}-shm`, { force: true });
            expect(existsSync(`${path}-wal`)).toBe(false);
            writeFileSync(`${path}-shm`, Buffer.alloc(size));
            const opened = await openHostArcStore(path, async () => { throw new Error("defaults were read"); });
            try {
                expect(opened.place).toBe("mini");
                expect(opened.store.getTask(task.id)?.title).toBe("Map");
            } finally {
                opened.close();
            }
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
}

test("@core host opens a live WAL store with uncheckpointed identity and records", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "arc.db");
    const store = openArcStore({ path, account: "crow", place: "mbp" });
    try {
        store.setPlace("mini");
        const task = store.createTask({ title: "Map in the WAL" });
        expect(existsSync(`${path}-wal`)).toBe(true);
        expect(readFileSync(`${path}-wal`).length).toBeGreaterThan(0);
        const opened = await openHostArcStore(path, async () => { throw new Error("defaults were read"); });
        try {
            expect(opened.place).toBe("mini");
            expect(opened.store.getTask(task.id)?.title).toBe("Map in the WAL");
        } finally {
            opened.close();
        }
    } finally {
        store.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core host refuses empty and foreign files without changing bytes", async () => {
    const directory = temporaryDirectory();
    try {
        const empty = join(directory, "empty.db");
        const foreign = join(directory, "foreign.db");
        const sqlite = join(directory, "foreign-sqlite.db");
        writeFileSync(empty, "");
        writeFileSync(foreign, "not a database");
        const db = new Database(sqlite);
        db.exec("CREATE TABLE unrelated (value TEXT)");
        db.close();
        for (const path of [empty, foreign, sqlite]) {
            const before = readFileSync(path);
            const owner = createHostArcOwner(path, Promise.resolve(true), openHostArcStore);
            try {
                expect(await owner.status()).toEqual({ state: "unavailable", reason: "arc.db is not an Arc store." });
            } finally {
                owner.close();
            }
            expect(readFileSync(path)).toEqual(before);
            expect(existsSync(`${path}-wal`)).toBe(false);
            expect(existsSync(`${path}-shm`)).toBe(false);
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core a foreign live WAL store and its WAL remain unchanged", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "arc.db");
    const foreign = new Database(path);
    try {
        foreign.exec("PRAGMA journal_mode = WAL; CREATE TABLE foreign_table (id INTEGER); INSERT INTO foreign_table VALUES (1)");
        const files = [path, `${path}-wal`];
        const before = files.map((file) => readFileSync(file));
        await expect(openHostArcStore(path, async () => { throw new Error("defaults were read"); })).rejects.toThrow("arc.db is not an Arc store.");
        for (let index = 0; index < files.length; index++) {
            expect(readFileSync(files[index]!)).toEqual(before[index]!);
        }
    } finally {
        foreign.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("a corrupt real store fails only the owner and can be retried", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "arc.db");
    writeFileSync(path, "not a database");
    let defaultReads = 0;
    const owner = createHostArcOwner(path, Promise.resolve(true), (file) => openHostArcStore(file, async () => {
        defaultReads++;
        return { account: "crow", place: "mbp" };
    }));
    try {
        await expect(owner.get()).rejects.toBeInstanceOf(ArcStoreUnavailableError);
        expect(defaultReads).toBe(0);
        expect(readFileSync(path, "utf8")).toBe("not a database");
        unlinkSync(path);
        expect((await owner.get()).place).toBe("mbp");
        expect(defaultReads).toBe(1);
    } finally {
        owner.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core a folder at the store path is reported without changing entries", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "arc.db");
    mkdirSync(path);
    writeFileSync(join(path, "keep"), "unchanged");
    const owner = createHostArcOwner(path, Promise.resolve(true), openHostArcStore);
    try {
        expect(await owner.status()).toEqual({ state: "unavailable", reason: "arc.db is a folder, not an Arc store." });
        expect(readdirSync(path)).toEqual(["keep"]);
        expect(readFileSync(join(path, "keep"), "utf8")).toBe("unchanged");
    } finally {
        owner.close();
        rmSync(directory, { recursive: true, force: true });
    }
});
