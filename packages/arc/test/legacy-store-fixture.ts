import type { Database } from "bun:sqlite";

export function restoreVersion6Schema(db: Database): void {
    db.exec("PRAGMA foreign_keys = OFF; DROP TRIGGER IF EXISTS task_queue_project_update; DROP TABLE IF EXISTS task_queue");
    const table = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'tasks' AND type = 'table'").get()!.sql;
    const objects = db.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE tbl_name = 'tasks' AND sql IS NOT NULL
        AND type IN ('index', 'trigger') AND name NOT IN ('tasks_epic', 'tasks_epic_progress', 'tasks_project_progress', 'tasks_updated', 'tasks_created',
            'tasks_kind_filter', 'tasks_status_filter', 'tasks_topic_filter', 'tasks_assignee_filter')`).all();
    const columns = db.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().map(column => column.name).filter(name => name !== "epic_id");
    db.exec(table.replace(/^CREATE TABLE\s+\"?tasks\"?/i, "CREATE TABLE old_tasks")
        .replace(", epic_id INTEGER REFERENCES epics(number)", "")
        .replace(", 'needs_breakdown'", ""));
    db.exec(`INSERT INTO old_tasks (${columns.join(", ")}) SELECT ${columns.join(", ")} FROM tasks`);
    db.exec("DROP TABLE tasks; ALTER TABLE old_tasks RENAME TO tasks; DROP TABLE epics; DROP TABLE IF EXISTS health_marks; DROP TABLE IF EXISTS health_report; DROP TABLE IF EXISTS image_refs; DROP TABLE IF EXISTS images; PRAGMA user_version = 6");
    for (const object of objects) db.exec(object.sql);
    db.exec(`DROP INDEX IF EXISTS events_create_task;
        DROP INDEX IF EXISTS events_create_author;
        DROP INDEX IF EXISTS task_sessions_session;
        DROP INDEX IF EXISTS comments_kind_task;
        DROP INDEX IF EXISTS projects_updated;
        DROP INDEX IF EXISTS projects_created;
        CREATE INDEX tasks_updated ON tasks(updated_at, id);
        CREATE INDEX tasks_created ON tasks(created_at, id);
        CREATE INDEX projects_updated ON projects(updated_at, number);
        CREATE INDEX projects_created ON projects(created_at, number);
        PRAGMA foreign_keys = ON`);
}
