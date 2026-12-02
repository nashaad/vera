import type { Database } from "bun:sqlite";
import { NotesRefusal } from "./store/refusal.ts";

export function installLibrary(db: Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS discovery_preference(id INTEGER PRIMARY KEY CHECK(id=1),sort TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS note_folders(id TEXT PRIMARY KEY,parent TEXT REFERENCES note_folders(id),title TEXT NOT NULL COLLATE NOCASE,introduction TEXT NOT NULL DEFAULT '');
        CREATE UNIQUE INDEX IF NOT EXISTS note_folder_siblings ON note_folders(coalesce(parent,''),title);
        CREATE TABLE IF NOT EXISTS note_membership(doc TEXT PRIMARY KEY REFERENCES documents(id),folder TEXT NOT NULL REFERENCES note_folders(id));
        CREATE INDEX IF NOT EXISTS note_membership_folder ON note_membership(folder,doc);
        CREATE TABLE IF NOT EXISTS note_tags(doc TEXT REFERENCES documents(id),tag TEXT COLLATE NOCASE,PRIMARY KEY(doc,tag));
        CREATE INDEX IF NOT EXISTS note_tags_name ON note_tags(tag,doc);
        CREATE TABLE IF NOT EXISTS note_pins(id TEXT PRIMARY KEY,label TEXT NOT NULL,kind TEXT NOT NULL,value TEXT NOT NULL);
    `);
}

const invalid = (message: string) => new NotesRefusal(message, 400);
function text(input: Record<string, unknown>, key: string, limit = 240): string {
    const value = input[key];
    if (typeof value !== "string" || !value.trim() || value.length > limit) throw invalid("Invalid " + key);
    return value.trim();
}

export function libraryRequest(db: Database, input: Record<string, unknown>) {
    const page = input.offset ?? 0;
    if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0) throw invalid("Invalid page");
    const folder = input.folder || null;
    if (
        folder !== null &&
        (typeof folder !== "string" || !db.query("SELECT 1 FROM note_folders WHERE id=?").get(folder))
    )
        throw invalid("Folder unavailable");
    switch (input.action) {
        case "folders":
            return db
                .query("SELECT id,title FROM note_folders WHERE parent IS ? ORDER BY title,id LIMIT 51 OFFSET ?")
                .all(folder, page);
        case "folder":
            return db.query("SELECT id,title,parent,introduction FROM note_folders WHERE id=?").get(folder);
        case "createFolder": {
            const id = crypto.randomUUID();
            db.query("INSERT INTO note_folders(id,parent,title) VALUES(?,?,?)").run(
                id,
                folder,
                text(input, "title"),
            );
            return { id };
        }
        case "renameFolder":
            db.query("UPDATE note_folders SET title=? WHERE id=?").run(text(input, "title"), folder);
            return {};
        case "intro":
            if (typeof input.value !== "string" || input.value.length > 8192)
                throw invalid("Introduction exceeds 8192 characters");
            db.query("UPDATE note_folders SET introduction=? WHERE id=?").run(input.value, folder);
            return {};
        case "moveNote": {
            const id = text(input, "id");
            if (!db.query("SELECT 1 FROM documents WHERE id=? AND deleted_at IS NULL").get(id))
                throw invalid("Note unavailable");
            if (folder === null) db.query("DELETE FROM note_membership WHERE doc=?").run(id);
            else
                db.query(
                    "INSERT INTO note_membership VALUES(?,?) ON CONFLICT(doc) DO UPDATE SET folder=excluded.folder",
                ).run(id, folder);
            return {};
        }
        case "tags":
            return db
                .query(
                    "SELECT tag AS title,count(*) AS total FROM note_tags JOIN documents ON documents.id=doc WHERE deleted_at IS NULL GROUP BY tag ORDER BY tag LIMIT 51 OFFSET ?",
                )
                .all(page);
        case "tag":
            db.query("INSERT OR IGNORE INTO note_tags VALUES(?,?)").run(
                text(input, "id"),
                text(input, "tag", 120),
            );
            return {};
        case "pins":
            return db
                .query(
                    "SELECT id,coalesce(d.title,p.label) title,p.kind,p.value FROM note_pins p LEFT JOIN (SELECT id doc,title FROM documents WHERE deleted_at IS NULL)d ON d.doc=p.id ORDER BY title,p.id LIMIT 51 OFFSET ?",
                )
                .all(page);
        case "pin": {
            const id = text(input, "id"),
                label = text(input, "title"),
                value = text(input, "value", 8192);
            if (input.kind !== "note" && input.kind !== "search") throw invalid("Invalid pin");
            db.query(
                "INSERT INTO note_pins VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,value=excluded.value",
            ).run(id, label, input.kind, value);
            return {};
        }
        case "unpin":
            db.query("DELETE FROM note_pins WHERE id=?").run(text(input, "id"));
            return {};
        default:
            throw invalid("Unknown library action");
    }
}
