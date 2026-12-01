import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importArcDatabase, openArcStore } from "../src/index";

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): { source: string; target: string; db: Database } {
    const dir = mkdtempSync(join(tmpdir(), "arc-import-caps-"));
    dirs.push(dir);
    const source = join(dir, "legacy.sqlite");
    const db = new Database(source);
    db.exec(readFileSync(new URL("./legacy-schema.sql", import.meta.url), "utf8"));
    db.exec(`INSERT INTO projects (id, name, created_at) VALUES ('p', 'Project', '2024-01-01');
        INSERT INTO issues (id, title, created_at, updated_at) VALUES
        ('old-1', 'First', '2024-01-01', '2024-01-01'),
        ('old-2', 'Second', '2024-01-02', '2024-01-02');`);
    return { source, target: join(dir, "store.sqlite"), db };
}

test("@core native comments enforce the UTF-8 cap without writing on failure", () => {
    const { target, db } = fixture();
    db.close();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "Task" });
        const body = "é".repeat(32768);
        store.addComment(task.id, { body });
        expect(() => store.addComment(task.id, { body: body + "x" })).toThrow("comment exceeds 65536 UTF-8 bytes");
        expect(store.listComments(task.id).items.map(item => item.body)).toEqual([body]);
    } finally {
        store.close();
    }
});

test("@core transition comments enforce the UTF-8 cap without changing status on failure", () => {
    const { target, db } = fixture();
    db.close();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "Task", status: "in_progress" });
        const reason = "é".repeat(32768);
        expect(() => store.transitionTask(task.id, "block", { reason: reason + "x" })).toThrow("comment exceeds 65536 UTF-8 bytes");
        expect(store.getTask(task.id)?.status).toBe("in_progress");
        expect(store.listComments(task.id).items).toEqual([]);
        expect(store.listEvents({ task: task.id }).items.map(event => event.kind)).toEqual(["create"]);
        store.transitionTask(task.id, "block", { reason });
        expect(store.listComments(task.id).items[0]?.body).toBe(reason);
    } finally {
        store.close();
    }
});

test("@core an oversized existing head cannot become an imported body version", () => {
    const { source, target, db } = fixture();
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    try {
        importArcDatabase(store, source);
        const targetDb = new Database(target);
        targetDb.query("UPDATE tasks SET body = ? WHERE number = 1").run("é".repeat(131072) + "x");
        targetDb.query("DELETE FROM legacy_import_empty_histories WHERE task_id = (SELECT id FROM tasks WHERE number = 1)").run();
        targetDb.close();
        db.query("INSERT INTO body_versions (issue_id, version, body) VALUES ('old-1', 2, 'old body')").run();
        expect(() => importArcDatabase(store, source)).toThrow("Legacy record old-1 current body: body exceeds 262144 UTF-8 bytes");
        expect(store.listBodyVersions("old-1").items.map(row => row.version)).toEqual([1]);
        expect(store.getBodyVersion("old-1", 1)?.body).toBe("");
    } finally {
        store.close();
        db.close();
    }
});

test("@core imported comments and body versions enforce UTF-8 caps atomically", () => {
    const { source, target, db } = fixture();
    const version = "é".repeat(131072);
    const comment = "é".repeat(32768);
    db.query("INSERT INTO body_versions (issue_id, version, body) VALUES ('old-2', 3, ?)").run(version + "x");
    db.query("INSERT INTO board_entries (id, issue_id, node_id, kind, message) VALUES (42, 'old-2', 'node', 'comment', ?)").run(comment + "x");
    const store = openArcStore({ path: target, account: "nash", place: "mbp" });
    try {
        expect(() => importArcDatabase(store, source)).toThrow("Legacy record old-2 body version 3: body exceeds 262144 UTF-8 bytes");
        expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
        expect(store.listTasks().items).toHaveLength(0);
        expect(store.resolveTaskRef("old-1")).toBeNull();
        db.query("UPDATE body_versions SET body = ? WHERE issue_id = 'old-2'").run(version);
        expect(() => importArcDatabase(store, source)).toThrow("Legacy record board entry 42 (old-2): comment exceeds 65536 UTF-8 bytes");
        expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
        expect(store.listTasks().items).toHaveLength(0);
        expect(store.resolveTaskRef("old-1")).toBeNull();
        db.query("UPDATE board_entries SET message = ? WHERE id = 42").run(comment);
        importArcDatabase(store, source);
        const targetDb = new Database(target, { readonly: true });
        try {
            const row = targetDb.query<{ body: string }, []>("SELECT body FROM body_versions WHERE json_extract(legacy, '$.version') = 3").get();
            expect(row?.body === version).toBe(true);
        } finally {
            targetDb.close();
        }
        expect(store.listComments("old-2").items.map(item => item.body)).toEqual([comment]);
    } finally {
        store.close();
        db.close();
    }
});
