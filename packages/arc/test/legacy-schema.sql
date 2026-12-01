CREATE TABLE IF NOT EXISTS counters (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL DEFAULT 0
);
INSERT INTO counters (name, value) VALUES ('priority_scale', 2), ('status_ready', 1);
CREATE TABLE IF NOT EXISTS projects (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    archived_at DATETIME
);
CREATE UNIQUE INDEX IF NOT EXISTS projects_name ON projects (name);
CREATE TABLE IF NOT EXISTS issues (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL DEFAULT '',
    body_version INTEGER NOT NULL DEFAULT 1,
    topic       TEXT NOT NULL DEFAULT '',
    ref         TEXT NOT NULL DEFAULT '',
    type        TEXT NOT NULL DEFAULT 'work',
    project_id  TEXT REFERENCES projects(id),
    assigned_to TEXT,
    status      TEXT NOT NULL DEFAULT 'draft',
    priority    INTEGER NOT NULL DEFAULT 0,
    due_at      DATETIME,
    attempt     INTEGER NOT NULL DEFAULT 0,
    claimed_by  TEXT,
    claimed_session TEXT,
    claimed_at  DATETIME,
    last_heartbeat_at DATETIME,
    workdir     TEXT,
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_by  INTEGER,
    created_session TEXT NOT NULL DEFAULT '',
    created_from TEXT,
    archived_at DATETIME
);
CREATE TABLE IF NOT EXISTS body_versions (
    issue_id TEXT NOT NULL REFERENCES issues(id),
    version INTEGER NOT NULL,
    body TEXT NOT NULL,
    node_id TEXT NOT NULL DEFAULT '',
    session TEXT NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (issue_id, version)
);
CREATE TABLE IF NOT EXISTS board_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id TEXT NOT NULL REFERENCES issues(id),
    node_id TEXT NOT NULL,
    session TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    comment_kind TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS issue_deps (
    issue_id TEXT NOT NULL REFERENCES issues(id),
    depends_on_id TEXT NOT NULL REFERENCES issues(id),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (issue_id, depends_on_id)
);
CREATE TABLE IF NOT EXISTS saved_filters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    issue_id TEXT,
    topic TEXT,
    actor TEXT,
    session TEXT,
    payload TEXT,
    ts TEXT NOT NULL
);
