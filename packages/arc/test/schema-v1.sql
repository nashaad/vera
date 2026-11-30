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
