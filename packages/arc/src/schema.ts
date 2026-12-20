import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { DEFAULT_PROJECT_NAME } from "./default-project.ts";
import { ArcStoreError } from "./errors.ts";
import { rebuildImageRefs } from "./image-refs.ts";

export const VERSION = 12;

const MIGRATION_1 = `
CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK (id = 1), account TEXT NOT NULL, place TEXT NOT NULL);
CREATE TABLE counters (place TEXT PRIMARY KEY, value INTEGER NOT NULL CHECK (value >= 0));
CREATE TABLE projects (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    place TEXT NOT NULL,
    name TEXT NOT NULL,
    brief TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('planned', 'in_progress', 'completed')),
    target_date TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT,
    legacy TEXT,
    UNIQUE (place, number),
    UNIQUE (place, name)
);
CREATE TABLE tasks (
    id INTEGER PRIMARY KEY,
    place TEXT NOT NULL,
    number INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('task', 'todo')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('draft', 'ready', 'in_progress', 'blocked', 'review', 'done', 'failed')),
    priority INTEGER NOT NULL CHECK (priority BETWEEN 0 AND 5),
    topic TEXT NOT NULL DEFAULT '',
    project_id INTEGER REFERENCES projects(number),
    parent_id INTEGER REFERENCES tasks(id),
    assignee TEXT,
    due_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    created_session TEXT,
    archived_at TEXT,
    legacy TEXT,
    UNIQUE (place, number),
    CHECK (kind != 'todo' OR (project_id IS NULL AND parent_id IS NULL AND status IN ('ready', 'done')))
);
CREATE TABLE task_sessions (
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    session_id TEXT NOT NULL,
    first_at TEXT NOT NULL,
    last_at TEXT NOT NULL,
    PRIMARY KEY (task_id, session_id)
);
CREATE TABLE aliases (old_id TEXT PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id));
CREATE INDEX tasks_updated ON tasks(updated_at, id);
CREATE INDEX tasks_created ON tasks(created_at, id);
CREATE INDEX tasks_parent ON tasks(parent_id);
CREATE INDEX tasks_project ON tasks(project_id);
CREATE INDEX projects_updated ON projects(updated_at, number);
CREATE INDEX projects_created ON projects(created_at, number);
`;

const MIGRATION_2 = `
ALTER TABLE tasks ADD COLUMN body_version INTEGER NOT NULL DEFAULT 1 CHECK (body_version > 0);
ALTER TABLE tasks ADD COLUMN status_changed_at TEXT NOT NULL DEFAULT '';
UPDATE tasks SET status_changed_at = updated_at;
CREATE TABLE task_dependencies (
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    dependency_id INTEGER NOT NULL REFERENCES tasks(id),
    created_at TEXT NOT NULL,
    legacy TEXT,
    PRIMARY KEY (task_id, dependency_id),
    CHECK (task_id <> dependency_id)
);
CREATE INDEX task_dependencies_reverse ON task_dependencies(dependency_id, task_id);
CREATE TABLE comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    kind TEXT NOT NULL CHECK (kind IN ('block', 'comment', 'unblock', 'close', 'edit')),
    comment_kind TEXT NOT NULL DEFAULT '' CHECK (comment_kind IN ('', 'decided', 'accepted', 'sent_back', 'finding', 'status')),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'session', 'import')),
    author_session_id TEXT,
    legacy TEXT,
    CHECK ((author_kind = 'session' AND author_session_id IS NOT NULL AND length(trim(author_session_id)) > 0)
        OR (author_kind IN ('user', 'import') AND author_session_id IS NULL))
);
CREATE INDEX comments_task_order ON comments(task_id, created_at, id);
CREATE INDEX comments_task_kind ON comments(task_id, kind, comment_kind);
CREATE TABLE body_versions (
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    version INTEGER NOT NULL CHECK (version > 0),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    author_kind TEXT CHECK (author_kind IN ('user', 'session', 'import')),
    author_session_id TEXT,
    legacy TEXT,
    PRIMARY KEY (task_id, version),
    CHECK ((author_kind = 'session' AND author_session_id IS NOT NULL AND length(trim(author_session_id)) > 0)
        OR (author_kind IS NOT 'session' AND author_session_id IS NULL))
);
INSERT INTO body_versions (task_id, version, body, created_at, author_kind)
    SELECT id, 1, body, updated_at, CASE WHEN legacy IS NOT NULL THEN 'import' ELSE NULL END FROM tasks;
CREATE TRIGGER tasks_initial_metadata AFTER INSERT ON tasks BEGIN
    UPDATE tasks SET status_changed_at = NEW.updated_at WHERE id = NEW.id;
    INSERT INTO body_versions (task_id, version, body, created_at, author_kind)
        VALUES (NEW.id, 1, NEW.body, NEW.updated_at, CASE WHEN NEW.legacy IS NOT NULL THEN 'import' ELSE NULL END);
END;
CREATE INDEX task_sessions_activity ON task_sessions(task_id, last_at DESC);
CREATE INDEX tasks_status_activity ON tasks(status, status_changed_at, id);
CREATE INDEX tasks_priority_order ON tasks(place, (CASE WHEN priority = 0 THEN 6 ELSE priority END), created_at, id);
CREATE INDEX tasks_ready_order ON tasks(place, kind, status, (CASE WHEN priority = 0 THEN 6 ELSE priority END), created_at, id)
    WHERE archived_at IS NULL;
CREATE TABLE saved_filters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    filter_json TEXT NOT NULL,
    view_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    legacy TEXT
);
CREATE INDEX saved_filters_name ON saved_filters(name COLLATE NOCASE, id);
CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    task_ref TEXT NOT NULL,
    topic TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'session', 'import')),
    author_session_id TEXT,
    CHECK ((author_kind = 'session' AND author_session_id IS NOT NULL AND length(trim(author_session_id)) > 0)
        OR (author_kind IN ('user', 'import') AND author_session_id IS NULL))
);
CREATE INDEX events_task ON events(task_ref, seq);
CREATE INDEX events_topic ON events(topic, seq);
CREATE INDEX events_kind ON events(kind, seq);
`;

const MIGRATION_3 = `
CREATE TABLE legacy_import_sources (
    place TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE legacy_import_empty_histories (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id)
);
CREATE INDEX comments_legacy_id ON comments(json_extract(legacy, '$.id')) WHERE json_valid(legacy);
CREATE INDEX body_versions_legacy_id ON body_versions(task_id, json_extract(legacy, '$.version')) WHERE json_valid(legacy);
CREATE INDEX saved_filters_legacy_id ON saved_filters(json_extract(legacy, '$.id')) WHERE json_valid(legacy);
`;

const MIGRATION_4 = `
CREATE INDEX tasks_due_order ON tasks(place, (due_at IS NULL), due_at, id);
CREATE INDEX projects_target_order ON projects(place, (target_date IS NULL), target_date, number);
`;

const MIGRATION_5 = `
CREATE TABLE idempotency_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    watermark INTEGER NOT NULL DEFAULT 0,
    record_count INTEGER NOT NULL DEFAULT 0 CHECK (record_count >= 0),
    encoded_bytes INTEGER NOT NULL DEFAULT 0 CHECK (encoded_bytes >= 0)
);
INSERT INTO idempotency_meta (id) VALUES (1);
CREATE TABLE idempotent_writes (
    id INTEGER PRIMARY KEY,
    subject TEXT NOT NULL,
    key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response_json TEXT NOT NULL,
    record_size INTEGER NOT NULL CHECK (record_size > 0),
    expires_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idempotent_writes_subject_key ON idempotent_writes(subject, key);
CREATE INDEX idempotent_writes_expiry ON idempotent_writes(expires_at, id);
CREATE TRIGGER idempotent_writes_insert AFTER INSERT ON idempotent_writes BEGIN
    UPDATE idempotency_meta SET record_count = record_count + 1, encoded_bytes = encoded_bytes + NEW.record_size WHERE id = 1;
END;
CREATE TRIGGER idempotent_writes_delete AFTER DELETE ON idempotent_writes BEGIN
    UPDATE idempotency_meta SET record_count = record_count - 1, encoded_bytes = encoded_bytes - OLD.record_size WHERE id = 1;
END;
`;

const MIGRATION_8 = `
DROP INDEX IF EXISTS tasks_updated;
DROP INDEX IF EXISTS tasks_created;
DROP INDEX IF EXISTS projects_updated;
DROP INDEX IF EXISTS projects_created;
CREATE INDEX tasks_updated ON tasks(place, updated_at, id);
CREATE INDEX tasks_created ON tasks(place, created_at, id);
CREATE INDEX projects_updated ON projects(place, updated_at, number);
CREATE INDEX projects_created ON projects(place, created_at, number);
CREATE INDEX epics_target_order ON epics(place, (target_date IS NULL), target_date, number);
CREATE INDEX events_create_task ON events(task_ref, author_kind) WHERE kind = 'create';
CREATE INDEX events_create_author ON events(author_kind, task_ref) WHERE kind = 'create';
CREATE INDEX tasks_project_progress ON tasks(place, project_id, kind, archived_at, status);
CREATE INDEX tasks_epic_progress ON tasks(epic_id, kind, archived_at, status);
CREATE INDEX epics_name ON epics(place, name, number);
CREATE INDEX tasks_kind_filter ON tasks(place, kind, archived_at, id);
CREATE INDEX tasks_status_filter ON tasks(place, kind, status, archived_at, id);
CREATE INDEX tasks_topic_filter ON tasks(place, kind, topic COLLATE NOCASE, archived_at, id);
CREATE INDEX tasks_assignee_filter ON tasks(place, kind, assignee, archived_at, id);
CREATE INDEX task_sessions_session ON task_sessions(session_id, task_id);
CREATE INDEX comments_kind_task ON comments(comment_kind, task_id) WHERE kind = 'comment';
`;

const MIGRATION_9 = `
CREATE TABLE task_queue (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(number),
    position INTEGER NOT NULL UNIQUE CHECK (position > 0)
);
CREATE INDEX task_queue_project_position ON task_queue(project_id, position);
CREATE TRIGGER task_queue_project_update AFTER UPDATE OF project_id ON tasks
WHEN NEW.project_id IS NOT OLD.project_id BEGIN
    UPDATE task_queue SET project_id = NEW.project_id WHERE task_id = NEW.id;
END;
`;

const MIGRATION_10 = `
CREATE TABLE images (name TEXT PRIMARY KEY, unused_since TEXT) WITHOUT ROWID;
CREATE INDEX images_unused ON images(unused_since) WHERE unused_since IS NOT NULL;
CREATE TABLE image_refs (owner TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (owner, name)) WITHOUT ROWID;
CREATE INDEX image_refs_name ON image_refs(name);
`;

const MIGRATION_12 = `
CREATE TABLE health_report (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    report_json TEXT NOT NULL,
    saved_at TEXT NOT NULL
);
CREATE TABLE health_marks (
    kind TEXT NOT NULL CHECK (kind IN ('warning', 'task')),
    key TEXT NOT NULL,
    until TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (kind, key)
) WITHOUT ROWID;
CREATE INDEX health_marks_until ON health_marks(until) WHERE until IS NOT NULL;
`;

function migrateEpics(db: Database, place: string): void {
    db.exec(`
        CREATE TABLE epics (
            number INTEGER PRIMARY KEY AUTOINCREMENT,
            place TEXT NOT NULL,
            project_id INTEGER NOT NULL REFERENCES projects(number),
            name TEXT NOT NULL,
            brief TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL CHECK (status IN ('planned', 'in_progress', 'completed')),
            target_date TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            archived_at TEXT,
            UNIQUE (place, number),
            UNIQUE (place, project_id, name)
        );
        CREATE INDEX epics_updated ON epics(place, updated_at, number);
        CREATE INDEX epics_created ON epics(place, created_at, number);
        CREATE INDEX epics_project ON epics(place, project_id, updated_at, number);
    `);
    const table = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get()!;
    const objects = db.query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_master WHERE tbl_name = 'tasks' AND type IN ('index', 'trigger') AND sql IS NOT NULL",
    ).all();
    const originalStatus = "'draft', 'ready', 'in_progress', 'blocked', 'review', 'done', 'failed'";
    if (!table.sql.includes(originalStatus)) throw new ArcStoreError("conflict", "Arc task status schema is unexpected");
    const newTable = table.sql
        .replace(/^CREATE TABLE\s+(?:"tasks"|tasks)/i, "CREATE TABLE tasks_new")
        .replace(originalStatus, `${originalStatus}, 'needs_breakdown'`)
        .replace("project_id INTEGER REFERENCES projects(number)", "project_id INTEGER REFERENCES projects(number), epic_id INTEGER REFERENCES epics(number)");
    if (newTable === table.sql || !newTable.includes("epic_id INTEGER REFERENCES epics(number)")) {
        throw new ArcStoreError("conflict", "Arc task schema is unexpected");
    }
    db.exec(newTable);
    const columns = db.query<{ name: string }, []>("PRAGMA table_info(tasks)").all()
        .map(column => `"${column.name.replaceAll('"', '""')}"`).join(", ");
    db.exec(`INSERT INTO tasks_new (${columns}) SELECT ${columns} FROM tasks`);
    db.exec("DROP TABLE tasks; ALTER TABLE tasks_new RENAME TO tasks");
    for (const object of objects) db.exec(object.sql);
    db.exec("CREATE INDEX tasks_epic ON tasks(place, epic_id, updated_at, id)");
    const now = new Date().toISOString();
    db.query(`INSERT INTO projects (place, name, status, created_at, updated_at)
        VALUES (?, 'Personal', 'in_progress', ?, ?) ON CONFLICT(place, name) DO NOTHING`).run(place, now, now);
    db.query(`UPDATE projects SET archived_at = NULL,
        status = CASE WHEN status = 'completed' THEN 'in_progress' ELSE status END
        WHERE place = ? AND name = 'Personal'`).run(place);
    const personal = db.query<{ number: number }, [string]>("SELECT number FROM projects WHERE place = ? AND name = 'Personal'").get(place)!.number;
    db.query("UPDATE tasks SET project_id = ? WHERE place = ? AND kind = 'task' AND parent_id IS NULL AND project_id IS NULL").run(personal, place);
    db.query(`UPDATE tasks SET project_id = (SELECT parent.project_id FROM tasks parent WHERE parent.id = tasks.parent_id)
        WHERE place = ? AND kind = 'task' AND parent_id IS NOT NULL`).run(place);
    db.query(`UPDATE saved_filters SET filter_json = json_set(filter_json, '$.project', ?)
        WHERE json_valid(filter_json) AND json_type(filter_json, '$.project') = 'null'
        AND (json_type(filter_json, '$.kind') IS NULL OR json_extract(filter_json, '$.kind') = 'task')`).run(personal);
    if (db.query("PRAGMA foreign_key_check").get()) throw new ArcStoreError("conflict", "Arc migration found invalid foreign keys");
}

export function renameDefaultProject(db: Database, place: string): void {
    const now = new Date().toISOString();
    const general = db.query<{ number: number }, [string, string]>("SELECT number FROM projects WHERE place = ? AND name = ?").get(place, DEFAULT_PROJECT_NAME);
    if (general) {
        db.query(`UPDATE projects SET archived_at = NULL, updated_at = ?,
            status = CASE WHEN status = 'completed' THEN 'in_progress' ELSE status END
            WHERE place = ? AND name = ?`).run(now, place, DEFAULT_PROJECT_NAME);
        return;
    }
    db.query("UPDATE projects SET name = ?, updated_at = ? WHERE place = ? AND name = 'Personal'").run(DEFAULT_PROJECT_NAME, now, place);
}

export function validIncarnation(value: unknown): value is string {
    return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function verifyArcIdentity(db: Database, account: string, place: string, expectedIncarnation?: string): string {
    const saved = db.query<{ account: string; place: string; incarnation: string }, []>(
        "SELECT account, place, incarnation FROM meta WHERE id = 1",
    ).get();
    if (!saved) throw new ArcStoreError("not_found", "Arc store identity is missing");
    if (saved.account !== account || saved.place !== place) {
        throw new ArcStoreError("conflict", `Arc store belongs to ${saved.account}/${saved.place}, not ${account}/${place}`);
    }
    if (!validIncarnation(saved.incarnation)) throw new ArcStoreError("conflict", "Arc store incarnation is missing or invalid");
    if (expectedIncarnation !== undefined && saved.incarnation !== expectedIncarnation) {
        throw new ArcStoreError("conflict", "Arc store incarnation does not match");
    }
    return saved.incarnation;
}

export function migrate(db: Database, account: string, place: string, expectedIncarnation?: string): string {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA foreign_keys = OFF");
    try {
        return db.transaction(() => {
        const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
        if (version > VERSION) throw new ArcStoreError("conflict", `Arc schema version ${version} is newer than supported version ${VERSION}`);
        if (version === 0) {
            db.exec(MIGRATION_1);
            db.query("INSERT INTO meta (id, account, place) VALUES (1, ?, ?)").run(account, place);
            db.query("INSERT INTO counters (place, value) VALUES (?, 0)").run(place);
            db.exec("PRAGMA user_version = 1");
        }
        if (version < 2) {
            db.exec(MIGRATION_2);
            db.exec("PRAGMA user_version = 2");
        }
        if (version < 3) {
            db.exec(MIGRATION_3);
            db.exec("PRAGMA user_version = 3");
        }
        if (version < 4) {
            db.exec(MIGRATION_4);
            db.exec("PRAGMA user_version = 4");
        }
        if (version < 5) {
            db.exec(MIGRATION_5);
            db.exec("PRAGMA user_version = 5");
        }
        if (version < 6) {
            db.exec("ALTER TABLE meta ADD COLUMN incarnation TEXT");
            db.query("UPDATE meta SET incarnation = ? WHERE id = 1").run(randomUUID());
            db.exec("PRAGMA user_version = 6");
        }
        const incarnation = verifyArcIdentity(db, account, place, expectedIncarnation);
        if (!db.query("SELECT 1 FROM counters WHERE place = ?").get(place)) throw new ArcStoreError("not_found", "Arc store counter is missing");
        if (version < 7) {
            migrateEpics(db, place);
            db.exec("PRAGMA user_version = 7");
        }
        if (version < 8) {
            db.exec(MIGRATION_8);
            db.exec("PRAGMA user_version = 8");
        }
        if (version < 9) {
            db.exec(MIGRATION_9);
            db.exec("PRAGMA user_version = 9");
        }
        if (version < 10) {
            db.exec(MIGRATION_10);
            rebuildImageRefs(db, new Date().toISOString());
            db.exec("PRAGMA user_version = 10");
        }
        if (version < 11) {
            renameDefaultProject(db, place);
            db.exec("PRAGMA user_version = 11");
        }
        if (version < 12) {
            db.exec(MIGRATION_12);
            db.exec("PRAGMA user_version = 12");
        }
        return incarnation;
        }).immediate();
    } finally {
        db.exec("PRAGMA foreign_keys = ON");
    }
}
