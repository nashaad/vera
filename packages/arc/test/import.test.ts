import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { importArcDatabase, openArcStore } from "../src/index";

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): { source: string; target: string } {
    const dir = mkdtempSync(join(tmpdir(), "arc-import-"));
    dirs.push(dir);
    const source = join(dir, "legacy.sqlite");
    const db = new Database(source);
    db.exec(readFileSync(new URL("./legacy-schema.sql", import.meta.url), "utf8"));
    db.exec(`
        INSERT INTO projects (id, name, created_at, archived_at) VALUES
            ('active', 'Active', '2024-01-01', NULL),
            ('old', 'Old', '2024-01-02', '2024-03-01');
        INSERT INTO issues (id, title, type, project_id, status, priority, created_at, updated_at, ref, workdir, created_from, created_session, claimed_by, claimed_session, archived_at) VALUES
            ('old-10', 'Archived', 'work', 'old', 'done', 2, '2024-01-03', '2024-02-01', '', NULL, NULL, '', NULL, NULL, '2024-03-01'),
            ('old-2', 'Claimed', 'work', 'active', 'in_progress', 1, '2024-01-02', '2024-02-01', 'branch', '/work', 'old-1', 'session', 'worker', 'claim', NULL),
            ('old-11', 'Todo', 'todo', 'active', 'done', 3, '2024-01-04', '2024-02-01', '', NULL, NULL, '', NULL, NULL, NULL);
    `);
    db.close();
    return { source, target: join(dir, "store.sqlite") };
}

test("@core imports legacy records in numeric ID order and is idempotent", () => {
    const { source, target } = fixture();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    expect(importArcDatabase(store, source)).toMatchObject({
        projects: { imported: 2, skipped: 0 },
        tasks: { imported: 2, skipped: 0 },
        todos: { imported: 1, skipped: 0 },
        bodyHistoryTasks: { imported: 0, skipped: 3, skippedByReason: { missing_versions: 3 } },
        events: { imported: 3, skipped: 0 },
    });
    const active = store.getProject("Active");
    const old = store.getProject("Old");
    expect(active).toMatchObject({ status: "in_progress", archivedAt: null });
    expect(old).toMatchObject({ status: "completed" });
    expect(old?.archivedAt).not.toBeNull();
    expect(store.resolveTaskRef("old-2")).toBe("nash/mbp/1");
    expect(store.resolveTaskRef("old-10")).toBe("nash/mbp/2");
    expect(store.resolveTaskRef("old-11")).toBe("nash/mbp/3");
    expect(store.getTask("old-2")).toMatchObject({ title: "Claimed", status: "in_progress", priority: 1, project: active?.key, createdSession: "session" });
    expect(store.getTask("old-10")).toMatchObject({ status: "done", project: old?.key });
    expect(store.getTask("old-10")?.archivedAt).not.toBeNull();
    expect(store.getTodo("old-11")).toMatchObject({ status: "done", priority: 3, project: null, parent: null });
    expect(importArcDatabase(store, source)).toMatchObject({
        projects: { imported: 0, skipped: 2, skippedByReason: { already_present: 2 } },
        tasks: { imported: 0, skipped: 2, skippedByReason: { already_imported: 2 } },
        todos: { imported: 0, skipped: 1, skippedByReason: { already_imported: 1 } },
        events: { imported: 0, skipped: 3, skippedByReason: { already_present: 3 } },
    });
    expect(store.createTask({ title: "next" }).number).toBe(4);
    store.close();
});

test("@core importing a WAL source leaves no sidecars beside a checkpointed source", () => {
    const { source, target } = fixture();
    const db = new Database(source);
    db.exec("PRAGMA journal_mode = WAL");
    db.close();
    expect(existsSync(`${source}-wal`)).toBe(false);
    expect(existsSync(`${source}-shm`)).toBe(false);
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    try {
        expect(importArcDatabase(store, source).tasks.imported).toBe(2);
        expect(store.getTask("old-2")?.title).toBe("Claimed");
        expect(existsSync(`${source}-wal`)).toBe(false);
        expect(existsSync(`${source}-shm`)).toBe(false);
    } finally {
        store.close();
    }
});

test("@core import temporary files stay beside the destination and are removed", () => {
    const { source, target } = fixture();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = join(target, "missing");
    try {
        expect(importArcDatabase(store, source).tasks.imported).toBe(2);
        const invalid = join(dirname(target), "invalid.sqlite");
        writeFileSync(invalid, "not a database");
        expect(() => importArcDatabase(store, invalid)).toThrow();
        expect(readdirSync(dirname(target)).filter((name) => name.startsWith(".arc-import-"))).toEqual([]);
    } finally {
        if (previous === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = previous;
        store.close();
    }
});

test("@core importing a WAL source includes committed uncheckpointed records", () => {
    const { source, target } = fixture();
    const db = new Database(source);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("INSERT INTO issues (id, title, created_at, updated_at) VALUES ('old-12', 'Crow', '2024-01-05', '2024-01-05')");
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    try {
        expect(existsSync(`${source}-wal`)).toBe(true);
        expect(importArcDatabase(store, source).tasks.imported).toBe(3);
        expect(store.getTask("old-12")?.title).toBe("Crow");
    } finally {
        store.close();
        db.close();
    }
});

test("@core import follows a source link to its existing WAL", () => {
    const { source, target } = fixture();
    const sourceDb = new Database(source);
    sourceDb.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
    sourceDb.exec("INSERT INTO issues (id, title, created_at, updated_at) VALUES ('old-node-wal-link', 'linked WAL task', '2024-01-05', '2024-01-05')");
    const link = join(dirname(source), "source-link.sqlite");
    symlinkSync(source, link);
    expect(existsSync(`${source}-wal`)).toBe(true);
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    try {
        expect(importArcDatabase(store, link).tasks.imported).toBe(3);
        expect(store.getTask("old-node-wal-link")?.title).toBe("linked WAL task");
        expect(existsSync(`${link}-wal`)).toBe(false);
        expect(existsSync(`${link}-shm`)).toBe(false);
    } finally {
        store.close();
        sourceDb.close();
    }
});

test("@core import preserves legacy metadata and maps claimed and failed records", () => {
    const { source, target } = fixture();
    let db = new Database(source);
    db.exec(`
        UPDATE issues SET status = 'ready' WHERE id = 'old-2';
        INSERT INTO issues (id, title, type, project_id, status, priority, created_at, updated_at)
        VALUES ('old-12', 'Failed todo', 'todo', 'active', 'failed', 0, '2024-01-05', '2024-02-01');
    `);
    db.close();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    importArcDatabase(store, source);
    expect(store.getTask("old-2")?.status).toBe("in_progress");
    expect(store.getTodo("old-12")).toMatchObject({ status: "ready", project: null });
    store.createTask({ title: "Native" });
    store.close();
    db = new Database(target, { readonly: true });
    const todo = db.query<{ legacy: string }, [string]>(
        "SELECT t.legacy FROM tasks t JOIN aliases a ON a.task_id = t.id WHERE a.old_id = ?",
    ).get("old-12")!;
    expect(JSON.parse(todo.legacy)).toMatchObject({ status: "failed", project_id: "active" });
    const claimed = db.query<{ legacy: string }, [string]>(
        "SELECT t.legacy FROM tasks t JOIN aliases a ON a.task_id = t.id WHERE a.old_id = ?",
    ).get("old-2")!;
    expect(JSON.parse(claimed.legacy)).toMatchObject({ status: "ready", ref: "branch", workdir: "/work", created_from: "old-1" });
    expect(db.query("SELECT legacy FROM tasks WHERE title = 'Native'").get()).toEqual({ legacy: null });
    expect(JSON.parse(db.query<{ legacy: string }, []>("SELECT legacy FROM projects WHERE name = 'Active'").get()!.legacy)).toMatchObject({ id: "active", created_at: "2024-01-01" });
    db.close();
});

test("@core import preserves claimed work statuses and completed dependencies", () => {
    const { source, target } = fixture();
    const db = new Database(source);
    db.exec(`
        INSERT INTO issues (id, title, type, status, claimed_by, created_at, updated_at) VALUES
            ('old-12', 'Completed', 'work', 'done', 'worker', '2024-01-05', '2024-02-01'),
            ('old-13', 'Review', 'work', 'review', 'worker', '2024-01-05', '2024-02-01'),
            ('old-14', 'Blocked', 'work', 'blocked', 'worker', '2024-01-05', '2024-02-01'),
            ('old-15', 'Failed', 'work', 'failed', 'worker', '2024-01-05', '2024-02-01'),
            ('old-16', 'Dependent', 'work', 'ready', NULL, '2024-01-05', '2024-02-01'),
            ('old-17', 'Draft', 'work', 'draft', 'worker', '2024-01-05', '2024-02-01');
        INSERT INTO issue_deps (issue_id, depends_on_id) VALUES ('old-16', 'old-12');
    `);
    db.close();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    expect(importArcDatabase(store, source).dependencies.imported).toBe(1);
    expect(store.getTask("old-12")?.status).toBe("done");
    expect(store.getTask("old-13")?.status).toBe("review");
    expect(store.getTask("old-14")?.status).toBe("blocked");
    expect(store.getTask("old-15")?.status).toBe("failed");
    expect(store.getTask("old-17")?.status).toBe("draft");
    expect(store.transitionTask("old-16", "start").status).toBe("in_progress");
    store.close();
});

test("@core numeric ties use creation times across legacy timestamp formats", () => {
    const { source, target } = fixture();
    const db = new Database(source);
    db.exec(`INSERT INTO issues (id, title, created_at, updated_at, due_at)
        VALUES ('east-2', 'Earlier', '2024-01-02 00:30:00 +0200 EET',
            '2024-01-02 00:30:00 +0200 EET', '2026-11-29 14:02:03.123456789 -0500 EST')`);
    db.close();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    importArcDatabase(store, source);
    expect(store.resolveTaskRef("east-2")).toBe("nash/mbp/1");
    expect(store.resolveTaskRef("old-2")).toBe("nash/mbp/2");
    expect(store.getTask("east-2")?.dueAt).toBe("2026-11-29T19:02:03.123Z");
    store.close();
    const result = new Database(target, { readonly: true });
    const row = result.query<{ legacy: string }, []>("SELECT legacy FROM tasks WHERE title = 'Earlier'").get()!;
    expect(JSON.parse(row.legacy).due_at).toBe("2026-11-29 14:02:03.123456789 -0500 EST");
    result.close();
});

test("@core import orders historical IDs by creation time", () => {
    const { source, target } = fixture();
    const db = new Database(source);
    db.exec(`INSERT INTO issues (id, title, created_at, updated_at)
        VALUES ('is_a1b2c3d4e5f67890', 'Earlier', '2023-12-31', '2023-12-31')`);
    db.close();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    importArcDatabase(store, source);
    expect(store.resolveTaskRef("is_a1b2c3d4e5f67890")).toBe("nash/mbp/1");
    expect(store.resolveTaskRef("old-2")).toBe("nash/mbp/2");
    expect(store.resolveTaskRef("old-10")).toBe("nash/mbp/3");
    store.close();
});

test("@core unsupported source migrations or records fail without partial imports", () => {
    const { source, target } = fixture();
    let db = new Database(source);
    db.exec("DELETE FROM counters WHERE name = 'priority_scale'");
    db.close();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    expect(() => importArcDatabase(store, source)).toThrow("migrations");
    expect(store.listProjects({ includeArchived: true }).items.map(project => project.name)).toEqual(["Personal"]);
    db = new Database(source);
    db.exec("INSERT INTO counters (name, value) VALUES ('priority_scale', 2)");
    db.exec("UPDATE issues SET priority = 9 WHERE id = 'old-11'");
    db.close();
    expect(() => importArcDatabase(store, source)).toThrow("priority");
    expect(store.listProjects({ includeArchived: true }).items.map(project => project.name)).toEqual(["Personal"]);
    expect(store.listTasks({ includeArchived: true }).items).toHaveLength(0);
    expect(store.createTask({ title: "next" }).number).toBe(1);
    store.close();
});

test("@core an alias collision leaves an import atomic", () => {
    const { source, target } = fixture();
    const store = openArcStore({ path: target, account: "nash", place: "old" });
    expect(() => importArcDatabase(store, source)).toThrow();
    expect(store.listProjects({ includeArchived: true }).items.map(project => project.name)).toEqual(["Personal"]);
    expect(store.listTasks({ includeArchived: true }).items).toHaveLength(0);
    expect(store.resolveTaskRef("old-2")).toBeNull();
    expect(store.createTask({ title: "next" }).number).toBe(1);
    store.close();
});
