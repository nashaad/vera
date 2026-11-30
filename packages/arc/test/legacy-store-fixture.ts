import type { Database } from "bun:sqlite";

export function restoreVersion6Schema(db: Database): void {
    db.exec("PRAGMA foreign_keys = OFF");
    const table = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'tasks' AND type = 'table'").get()!.sql;
    const objects = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE tbl_name = 'tasks' AND sql IS NOT NULL AND type IN ('index', 'trigger') AND name != 'tasks_epic'").all();
    const columns = db.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().map(column => column.name).filter(name => name !== "epic_id");
    db.exec(table.replace(/^CREATE TABLE\s+\"?tasks\"?/i, "CREATE TABLE old_tasks")
        .replace(", epic_id INTEGER REFERENCES epics(number)", "")
        .replace(", 'needs_breakdown'", ""));
    db.exec(`INSERT INTO old_tasks (${columns.join(", ")}) SELECT ${columns.join(", ")} FROM tasks`);
    db.exec("DROP TABLE tasks; ALTER TABLE old_tasks RENAME TO tasks; DROP TABLE epics; PRAGMA user_version = 6");
    for (const object of objects) db.exec(object.sql);
    db.exec("PRAGMA foreign_keys = ON");
}
