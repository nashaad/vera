import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../src/schema.ts";

function legacyStore(): Database {
    const db = new Database(":memory:");
    migrate(db, "crow", "ship");
    db.exec("PRAGMA foreign_keys = OFF");
    const table = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'tasks' AND type = 'table'").get()!.sql;
    const objects = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE tbl_name = 'tasks' AND sql IS NOT NULL AND type IN ('index', 'trigger') AND name != 'tasks_epic'").all();
    db.exec(table.replace(/^CREATE TABLE\s+"?tasks"?/i, "CREATE TABLE old_tasks")
        .replace(", epic_id INTEGER REFERENCES epics(number)", "")
        .replace(", 'needs_breakdown'", ""));
    db.exec("DROP TABLE tasks; ALTER TABLE old_tasks RENAME TO tasks; DROP TABLE epics; DELETE FROM projects; PRAGMA user_version = 6");
    for (const object of objects) db.exec(object.sql);
    db.exec("PRAGMA foreign_keys = ON");
    return db;
}

describe("Arc schema migration", () => {
    test("retains version 6 records and migrates projectless work", () => {
        const db = legacyStore();
        db.exec(`
            INSERT INTO projects (number, place, name, brief, status, target_date, created_at, updated_at, archived_at)
            VALUES (12, 'ship', 'Personal', 'keep', 'completed', '2030-01-01', 'a', 'b', 'c'),
                   (13, 'ship', 'Voyage', '', 'planned', NULL, 'a', 'b', NULL);
            INSERT INTO tasks (id, place, number, kind, title, body, status, priority, project_id, parent_id, created_at, updated_at, legacy)
            VALUES (1, 'ship', 1, 'task', 'parent', 'old', 'draft', 2, NULL, NULL, 'a', 'b', '{"id":1}'),
                   (2, 'ship', 2, 'task', 'child', 'child body', 'ready', 1, NULL, 1, 'a', 'b', NULL),
                   (3, 'ship', 3, 'task', 'other', '', 'blocked', 0, 13, NULL, 'a', 'b', NULL),
                   (4, 'ship', 4, 'task', 'other child', '', 'review', 0, NULL, 3, 'a', 'b', NULL),
                   (5, 'ship', 5, 'todo', 'todo', '', 'ready', 0, NULL, NULL, 'a', 'b', NULL),
                   (6, 'ship', 6, 'task', 'different project', '', 'draft', 0, 13, 1, 'a', 'b', NULL);
            UPDATE tasks SET body_version = 2, status_changed_at = 'changed' WHERE id = 1;
            INSERT INTO body_versions (task_id, version, body, created_at) VALUES (1, 2, 'new', 'c');
            INSERT INTO task_dependencies VALUES (1, 3, 'a', 'edge');
            INSERT INTO task_sessions VALUES (1, 'session', 'a', 'b');
            INSERT INTO aliases VALUES ('old-1', 1);
            INSERT INTO comments (task_id, kind, body, created_at, author_kind) VALUES (1, 'comment', 'note', 'a', 'user');
            INSERT INTO events (kind, task_ref, topic, payload, created_at, author_kind) VALUES ('created', 'crow/ship/1', '', '{}', 'a', 'user');
            INSERT INTO saved_filters (name, filter_json, view_json, created_at, updated_at) VALUES
                ('tasks', '{"kind":"task","project":null}', '{}', 'a', 'b'),
                ('implicit', '{"project":null}', '{}', 'a', 'b'),
                ('todos', '{"kind":"todo","project":null}', '{}', 'a', 'b'),
                ('missing', '{"kind":"task"}', '{}', 'a', 'b');
            UPDATE counters SET value = 6 WHERE place = 'ship';
        `);
        const indexes = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE tbl_name = 'tasks' AND type IN ('index', 'trigger') ORDER BY name").all();
        migrate(db, "crow", "ship");
        expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 7 });
        expect(db.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
        expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(db.query("SELECT number, brief, status, target_date, archived_at FROM projects WHERE name = 'Personal'").get()).toEqual({ number: 12, brief: 'keep', status: 'in_progress', target_date: '2030-01-01', archived_at: null });
        expect(db.query("SELECT id, project_id, epic_id FROM tasks ORDER BY id").all()).toEqual([
            { id: 1, project_id: 12, epic_id: null }, { id: 2, project_id: 12, epic_id: null },
            { id: 3, project_id: 13, epic_id: null }, { id: 4, project_id: 13, epic_id: null },
            { id: 5, project_id: null, epic_id: null }, { id: 6, project_id: 12, epic_id: null },
        ]);
        expect(db.query("SELECT body, body_version, status_changed_at, legacy FROM tasks WHERE id = 1").get()).toEqual({ body: 'old', body_version: 2, status_changed_at: 'changed', legacy: '{"id":1}' });
        for (const table of ["task_dependencies", "task_sessions", "aliases", "comments", "events"]) {
            expect(db.query(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 1 });
        }
        expect(db.query("SELECT count(*) AS n FROM body_versions WHERE task_id = 1").get()).toEqual({ n: 2 });
        expect(db.query("SELECT value FROM counters WHERE place = 'ship'").get()).toEqual({ value: 6 });
        expect(db.query("SELECT name, filter_json FROM saved_filters ORDER BY id").all()).toEqual([
            { name: 'tasks', filter_json: '{"kind":"task","project":12}' },
            { name: 'implicit', filter_json: '{"project":12}' },
            { name: 'todos', filter_json: '{"kind":"todo","project":null}' },
            { name: 'missing', filter_json: '{"kind":"task"}' },
        ]);
        const after = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE tbl_name = 'tasks' AND type IN ('index', 'trigger') ORDER BY name").all();
        expect(after.filter(row => row.name !== 'tasks_epic')).toEqual(indexes);
        db.exec("UPDATE tasks SET status = 'needs_breakdown' WHERE id = 1");
        db.exec("INSERT INTO tasks (id, place, number, kind, title, status, priority, created_at, updated_at) VALUES (7, 'ship', 7, 'task', 'new', 'draft', 0, 'a', 'b')");
        expect(db.query("SELECT count(*) AS n FROM body_versions WHERE task_id = 7").get()).toEqual({ n: 1 });
        db.close();
    });

    test("creates Personal on first open and checks identity", () => {
        const db = new Database(":memory:");
        migrate(db, "crow", "ship");
        expect(db.query("SELECT name, status FROM projects").get()).toEqual({ name: 'Personal', status: 'in_progress' });
        expect(() => migrate(db, "other", "ship")).toThrow();
        db.close();
    });

    test("preserves an existing planned Personal and rejects another identity", () => {
        const db = legacyStore();
        db.exec("INSERT INTO projects (number, place, name, status, created_at, updated_at, archived_at) VALUES (8, 'ship', 'Personal', 'planned', 'a', 'b', 'c')");
        expect(() => migrate(db, "other", "ship")).toThrow();
        expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 6 });
        migrate(db, "crow", "ship");
        expect(db.query("SELECT number, status, archived_at FROM projects WHERE name = 'Personal'").get()).toEqual({ number: 8, status: 'planned', archived_at: null });
        db.close();
    });

    test("rolls back and restores foreign key enforcement on invalid references", () => {
        const db = legacyStore();
        db.exec("PRAGMA foreign_keys = OFF; INSERT INTO aliases VALUES ('bad', 999); PRAGMA foreign_keys = ON");
        expect(() => migrate(db, "crow", "ship")).toThrow();
        expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 6 });
        expect(db.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
        expect(db.query("SELECT name FROM sqlite_master WHERE name = 'epics'").get()).toBeNull();
        expect(db.query("SELECT * FROM aliases").all()).toHaveLength(1);
        db.close();
    });
});
