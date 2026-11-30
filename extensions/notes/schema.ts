import type { Database } from "bun:sqlite";
import { indexTitle, reindexRefs, pruneDeletedIds } from "./store/refs.ts";

export const NOTES_SCHEMA_VERSION = 3;

export function migrateNotes(database: Database): void {
    if (schemaVersion(database) === NOTES_SCHEMA_VERSION) return;
    const migrate = database.transaction(() => {
        const version = schemaVersion(database);
        if (version === NOTES_SCHEMA_VERSION) return;

        if (version < 1) database.exec(`
            CREATE TABLE documents (
                seq INTEGER PRIMARY KEY,
                id TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                kind TEXT NOT NULL CHECK (kind = 'markdown'),
                head_rev INTEGER NOT NULL,
                text TEXT NOT NULL,
                bytes INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            );
            CREATE INDEX documents_active_updated
                ON documents (updated_at DESC, id DESC) WHERE deleted_at IS NULL;
            CREATE INDEX documents_deleted_at
                ON documents (deleted_at, id) WHERE deleted_at IS NOT NULL;

            CREATE TABLE revisions (
                doc TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                rev INTEGER NOT NULL,
                base_rev INTEGER NOT NULL,
                author TEXT NOT NULL,
                kind TEXT NOT NULL CHECK (kind IN ('create', 'save', 'merge', 'patch', 'restore')),
                reverse_patch TEXT,
                snapshot TEXT,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (doc, rev)
            );

            CREATE TABLE conflicts (
                id INTEGER PRIMARY KEY,
                doc TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                rev INTEGER NOT NULL,
                kept TEXT NOT NULL,
                base TEXT NOT NULL,
                mine TEXT NOT NULL,
                suggested TEXT,
                author TEXT NOT NULL,
                state TEXT NOT NULL CHECK (state IN ('open', 'theirs', 'mine', 'suggested', 'edited')),
                created_at INTEGER NOT NULL
            );
            CREATE INDEX conflicts_doc_state ON conflicts (doc, state, id);

            CREATE TABLE block_ids (
                doc TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                id TEXT NOT NULL,
                kind TEXT NOT NULL CHECK (kind IN ('alias', 'deleted')),
                target TEXT,
                rev INTEGER,
                PRIMARY KEY (doc, id)
            );

            CREATE VIRTUAL TABLE notes_fts USING fts5(title, text, content='documents', content_rowid='seq');
            CREATE TRIGGER documents_fts_insert AFTER INSERT ON documents BEGIN
                INSERT INTO notes_fts(rowid, title, text) VALUES (new.seq, new.title, new.text);
            END;
            CREATE TRIGGER documents_fts_delete AFTER DELETE ON documents BEGIN
                INSERT INTO notes_fts(notes_fts, rowid, title, text)
                VALUES ('delete', old.seq, old.title, old.text);
            END;
            CREATE TRIGGER documents_fts_update AFTER UPDATE OF title, text ON documents BEGIN
                INSERT INTO notes_fts(notes_fts, rowid, title, text)
                VALUES ('delete', old.seq, old.title, old.text);
                INSERT INTO notes_fts(rowid, title, text) VALUES (new.seq, new.title, new.text);
            END;
        `);
        if (version < 2) {
            database.exec("ALTER TABLE conflicts ADD COLUMN at INTEGER");
            database.exec("ALTER TABLE conflicts ADD COLUMN block_id TEXT");
        }
        if (version < 3) {
            database.exec(`
                CREATE TABLE ref_targets (
                    id INTEGER PRIMARY KEY,
                    from_doc TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                    from_id TEXT,
                    from_line INTEGER NOT NULL,
                    ordinal INTEGER NOT NULL,
                    to_id TEXT,
                    target_title TEXT NOT NULL,
                    UNIQUE (from_doc, from_line, ordinal)
                );
                CREATE TABLE refs (
                    source_ref INTEGER PRIMARY KEY REFERENCES ref_targets(id) ON DELETE CASCADE,
                    from_doc TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                    from_id TEXT,
                    from_line INTEGER NOT NULL,
                    ordinal INTEGER NOT NULL,
                    to_doc TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                    to_id TEXT
                );
                CREATE TABLE note_titles (
                    doc TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
                    title_key TEXT NOT NULL
                );
                CREATE INDEX note_titles_key ON note_titles (title_key);
                CREATE INDEX refs_target ON refs (to_doc, to_id);
                CREATE INDEX refs_target_order ON refs (to_doc, from_doc, from_line, ordinal);
                CREATE INDEX refs_source ON refs (from_doc);
                CREATE INDEX ref_targets_title ON ref_targets (target_title);
            `);
            const titles = database.query<{ id: string; title: string }, []>("SELECT id, title FROM documents WHERE deleted_at IS NULL");
            for (const note of titles.iterate()) indexTitle(database, note.id, note.title);
            reindexRefs(database);
            pruneDeletedIds(database);
        }
        database.exec(`PRAGMA user_version = ${NOTES_SCHEMA_VERSION}`);
    });
    migrate.immediate();
}

function schemaVersion(database: Database): number {
    const version = database.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
    if (version > NOTES_SCHEMA_VERSION) {
        throw new Error(`notes database schema ${version} is newer than supported schema ${NOTES_SCHEMA_VERSION}`);
    }
    return version;
}
