import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcStoreError } from "../src/errors";
import type { ArcStoreErrorCode } from "../src/errors";
import { importArcDatabase, openArcStore } from "../src/index";
import { copyImportSource } from "../src/import-copy.ts";

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "arc-import-errors-"));
    dirs.push(dir);
    const source = join(dir, "source.sqlite");
    const db = new Database(source);
    db.exec(readFileSync(new URL("./legacy-schema.sql", import.meta.url), "utf8"));
    db.exec(`INSERT INTO projects (id, name, created_at) VALUES ('p', 'Project', '2024-01-01');
        INSERT INTO issues (id, title, created_at, updated_at) VALUES
        ('old-1', 'First', '2024-01-01', '2024-01-01'),
        ('old-2', 'Second', '2024-01-02', '2024-01-02');`);
    const store = openArcStore({ path: join(dir, "target.sqlite"), account: "nash", place: "mbp" });
    return { dir, source, db, store };
}

function expectError(action: () => unknown, code: ArcStoreErrorCode, message: string) {
    try {
        action();
        throw new Error("Expected import to fail");
    } catch (error) {
        expect(error).toBeInstanceOf(ArcStoreError);
        expect((error as ArcStoreError).code).toBe(code);
        expect((error as Error).message).toContain(message);
    }
}

test("@core missing source has a not_found error", () => {
    const { dir, db, store } = fixture();
    try {
        expectError(() => importArcDatabase(store, join(dir, "missing.sqlite")), "not_found", "missing.sqlite");
    } finally { db.close(); store.close(); }
});

test("@core malformed source has an invalid_request error", () => {
    const { dir, db, store } = fixture();
    const path = join(dir, "bad.sqlite");
    writeFileSync(path, "not a sqlite database");
    try {
        expectError(() => importArcDatabase(store, path), "invalid_request", `${path} is not an Arc database this version can import.`);
    } finally { db.close(); store.close(); }
});

test("@core source without the legacy schema is invalid", () => {
    const { dir, db, store } = fixture();
    const path = join(dir, "empty.sqlite");
    new Database(path).close();
    try {
        expectError(() => importArcDatabase(store, path), "invalid_request", `${path} is not an Arc database this version can import.`);
    } finally { db.close(); store.close(); }
});

test("@core missing source tables fail at their reads and roll back the import", () => {
    for (const table of ["body_versions", "issue_deps", "board_entries", "saved_filters"]) {
        const { source, db, store } = fixture();
        try {
            db.exec(`DROP TABLE ${table}`);
            expectError(() => importArcDatabase(store, source), "invalid_request", `${source} is not an Arc database this version can import.`);
            expect(store.listTasks().items).toHaveLength(0);
            expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
        } finally { db.close(); store.close(); }
    }
});

test("@core an empty source cannot establish an identity", () => {
    const { source, db, store } = fixture();
    db.exec("DELETE FROM issues");
    try {
        expectError(() => importArcDatabase(store, source), "invalid_request", "Cannot identify an empty Arc source");
    } finally { db.close(); store.close(); }
});

test("@core a different source identity conflicts without changing imported records", () => {
    const { source, db, store } = fixture();
    try {
        importArcDatabase(store, source);
        db.exec("UPDATE issues SET created_at = '2025-01-01' WHERE id = 'old-1'");
        expectError(() => importArcDatabase(store, source), "conflict", "expected old-1 at 2024-01-01");
        expect(store.listTasks().items).toHaveLength(2);
    } finally { db.close(); store.close(); }
});

test("@core an alias colliding with a local task ID is a conflict and rolls back", () => {
    const { source, db, store } = fixture();
    db.exec("UPDATE issues SET id = 'mbp-2' WHERE id = 'old-1'");
    try {
        expectError(() => importArcDatabase(store, source), "conflict", "Source task mbp-2 collides with local task nash/mbp/2");
        expect(store.listTasks().items).toHaveLength(0);
        expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
    } finally { db.close(); store.close(); }
});

test("@core invalid legacy data identifies the task and rolls back", () => {
    const { source, db, store } = fixture();
    db.exec("UPDATE issues SET priority = 9 WHERE id = 'old-2'");
    try {
        expectError(() => importArcDatabase(store, source), "invalid_request", "9 (old-2)");
        expect(store.listTasks().items).toHaveLength(0);
        expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
    } finally { db.close(); store.close(); }
});

test("@core invalid update and due dates identify the task and roll back", () => {
    for (const [field, label] of [["updated_at", "update time"], ["due_at", "due date"]]) {
        const { source, db, store } = fixture();
        try {
            db.query(`UPDATE issues SET ${field} = ? WHERE id = 'old-2'`).run("bad-date");
            expectError(() => importArcDatabase(store, source), "invalid_request", `Invalid task ${label} (old-2): bad-date`);
            expect(store.listTasks().items).toHaveLength(0);
            expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
            db.query(`UPDATE issues SET ${field} = ? WHERE id = 'old-2'`).run("2024-01-02");
            expect(importArcDatabase(store, source).tasks.imported).toBe(2);
        } finally { db.close(); store.close(); }
    }
});

test("@core legacy field caps report the record and roll back", () => {
    const { source, db, store } = fixture();
    db.query("UPDATE issues SET title = ? WHERE id = 'old-2'").run("x".repeat(501));
    try {
        expectError(() => importArcDatabase(store, source), "too_large", "Legacy record old-2: title exceeds 500");
        expect(store.listTasks().items).toHaveLength(0);
        expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
    } finally { db.close(); store.close(); }
});

test("@core invalid source body versions identify their task", () => {
    const { source, db, store } = fixture();
    db.exec("INSERT INTO body_versions (issue_id, version, body) VALUES ('old-2', 0, 'body')");
    try {
        expectError(() => importArcDatabase(store, source), "invalid_request", "Invalid source body version: old-2");
        expect(store.listTasks().items).toHaveLength(0);
    } finally { db.close(); store.close(); }
});

test("@core import skip reason limits report too_large and roll back", () => {
    const { source, db, store } = fixture();
    try {
        db.query("INSERT INTO board_entries (issue_id, node_id, kind) VALUES ('old-1', 'node', ?)").run("x".repeat(252));
        expectError(() => importArcDatabase(store, source), "too_large", "Import skip reason is too long");
        expect(store.listTasks().items).toHaveLength(0);
        db.exec("DELETE FROM board_entries");
        const insert = db.query("INSERT INTO board_entries (issue_id, node_id, kind) VALUES ('old-1', 'node', ?)");
        for (let index = 0; index < 201; index++) insert.run(`kind-${index}`);
        expectError(() => importArcDatabase(store, source), "too_large", "Too many import skip reasons");
        expect(store.listTasks().items).toHaveLength(0);
        expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
    } finally { db.close(); store.close(); }
});

test("@core invalid board and filter identifiers are typed", () => {
    const { source, db, store } = fixture();
    db.exec("INSERT INTO board_entries (id, issue_id, node_id, kind) VALUES (0, 'old-2', 'node', 'comment')");
    try {
        expectError(() => importArcDatabase(store, source), "invalid_request", "Invalid source board entry ID: 0");
        db.exec("DELETE FROM board_entries; INSERT INTO saved_filters (id, name, path) VALUES (0, 'filter', '/ui')");
        expectError(() => importArcDatabase(store, source), "invalid_request", "Invalid source saved filter ID: 0");
        expect(store.listTasks().items).toHaveLength(0);
    } finally { db.close(); store.close(); }
});

test("@core unreadable source database and WAL leave the destination unchanged", () => {
    for (const part of ["database", "wal"]) {
        const { source, db, store } = fixture();
        try {
            db.exec("PRAGMA journal_mode = WAL; INSERT INTO issues (id, title, created_at, updated_at) VALUES ('old-3', 'Third', '2024-01-03', '2024-01-03')");
            const path = part === "database" ? source : `${source}-wal`;
            chmodSync(path, 0);
            try {
                expectError(() => importArcDatabase(store, source), "invalid_request", `Cannot read Arc source: ${path}`);
                expect(store.listTasks().items).toHaveLength(0);
                expect(store.listProjects().items.map(project => project.name)).toEqual(["Personal"]);
            } finally {
                chmodSync(path, 0o600);
            }
        } finally {
            db.close();
            store.close();
        }
    }
});

test("@core an unreadable source reports the path supplied through a symlink", () => {
    const { dir, source, db, store } = fixture();
    const link = join(dir, "alias.sqlite");
    symlinkSync(source, link);
    chmodSync(source, 0);
    try {
        expectError(() => importArcDatabase(store, link), "invalid_request", `Cannot read Arc source: ${link}`);
        expect(store.listTasks().items).toHaveLength(0);
    } finally {
        chmodSync(source, 0o600);
        db.close();
        store.close();
    }
});

test("@core source copy does not mask destination permission errors", () => {
    const { dir, source, db, store } = fixture();
    try {
        const failure = Object.assign(new Error("destination denied"), { code: "EACCES", path: join(dir, "destination") });
        expect(() => copyImportSource(source, join(dir, "destination"), () => { throw failure; })).toThrow(failure);
        expect(store.listTasks().items).toHaveLength(0);
    } finally {
        db.close();
        store.close();
    }
});
