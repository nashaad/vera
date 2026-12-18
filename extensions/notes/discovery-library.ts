import type { Database } from "bun:sqlite";
import { memberCondition } from "./discovery-members.ts";
import { isDiscoverySort, noteOrder, pinOrder, tagOrder, type DiscoverySort } from "./discovery-sort.ts";
import { NotesRefusal } from "./store/refusal.ts";

export function installLibrary(db: Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS discovery_preference(id INTEGER PRIMARY KEY CHECK(id=1),sort TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS note_folders(id TEXT PRIMARY KEY,parent TEXT REFERENCES note_folders(id),title TEXT NOT NULL COLLATE NOCASE,introduction TEXT NOT NULL DEFAULT '');
        CREATE UNIQUE INDEX IF NOT EXISTS note_folder_siblings ON note_folders(coalesce(parent,''),title);
        CREATE INDEX IF NOT EXISTS note_folder_parent ON note_folders(parent,title,id);
        CREATE INDEX IF NOT EXISTS documents_active_title ON documents(title COLLATE NOCASE,id) WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS documents_active_bytes ON documents(bytes,id) WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS documents_active_updated ON documents(updated_at,id) WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS documents_active_created ON documents(created_at,id) WHERE deleted_at IS NULL;
        CREATE TABLE IF NOT EXISTS note_membership(doc TEXT PRIMARY KEY REFERENCES documents(id),folder TEXT NOT NULL REFERENCES note_folders(id));
        CREATE INDEX IF NOT EXISTS note_membership_folder ON note_membership(folder,doc);
        CREATE TABLE IF NOT EXISTS note_tags(doc TEXT REFERENCES documents(id),tag TEXT COLLATE NOCASE,PRIMARY KEY(doc,tag));
        CREATE INDEX IF NOT EXISTS note_tags_name ON note_tags(tag,doc);
        CREATE TABLE IF NOT EXISTS note_pins(id TEXT PRIMARY KEY,label TEXT NOT NULL,kind TEXT NOT NULL,value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS library_marker(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL);
    `);
    // Seeding only when absent keeps an up-to-date open from needing the write lock.
    if (db.query("SELECT 1 FROM library_marker WHERE id=1").get() === null) db.query("INSERT OR IGNORE INTO library_marker(id,version) VALUES(1,0)").run();
    // Every write that changes what the library lists bumps one counter, whichever connection made it.
    const marked = [
        ["documents", "INSERT"],
        ["documents", "DELETE"],
        ["documents", "UPDATE OF title,deleted_at,updated_at,bytes"],
        ["note_folders", "INSERT"],
        ["note_folders", "DELETE"],
        ["note_folders", "UPDATE OF title,parent,introduction"],
        ["note_membership", "INSERT"],
        ["note_membership", "DELETE"],
        ["note_membership", "UPDATE"],
        ["note_tags", "INSERT"],
        ["note_tags", "DELETE"],
        ["note_pins", "INSERT"],
        ["note_pins", "DELETE"],
        ["note_pins", "UPDATE"],
    ] as const;
    for (const [table, event] of marked) {
        const name = `library_marker_${table}_${event.split(" ")[0]!.toLowerCase()}_${event.includes("OF") ? "fields" : "all"}`;
        if (db.query("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(name) !== null) continue;
        db.exec(`CREATE TRIGGER IF NOT EXISTS ${name} AFTER ${event} ON ${table} BEGIN UPDATE library_marker SET version=version+1 WHERE id=1; END;`);
    }
}

// The order the list and the tree use for notes. Relevance without a query is the list's recent-first order.
export function sortPreference(db: Database): DiscoverySort {
    const saved = db.query<{ sort: string }, []>("SELECT sort FROM discovery_preference WHERE id=1").get()?.sort;
    return isDiscoverySort(saved) ? saved : "relevance";
}

// The tree keeps its title order when no sort is chosen, so a folder reads the same as before.
function treeOrder(sort: DiscoverySort): string {
    return noteOrder[sort === "relevance" ? "titleAsc" : sort];
}

// Only `true` opts into the saved sort; a missing flag keeps the order the Notes home cards use.
function sortRequested(input: Record<string, unknown>): boolean {
    if (input.sorted === undefined) return false;
    if (input.sorted !== true) throw invalid("Invalid sorted");
    return true;
}

function listTags(db: Database, page: number, sorted: boolean) {
    const order = sorted ? tagOrder[sortPreference(db)] : "tag ASC";
    return db
        .query(
            `SELECT tag AS title,count(*) AS total FROM note_tags JOIN documents ON documents.id=doc WHERE documents.deleted_at IS NULL GROUP BY tag ORDER BY ${order} LIMIT 51 OFFSET ?`,
        )
        .all(page);
}

function listPins(db: Database, page: number, sorted: boolean) {
    const order = sorted ? pinOrder[sortPreference(db)] : pinOrder.relevance;
    return db
        .query(
            `SELECT p.id,coalesce(d.title,f.title,p.label) title,p.kind,p.value,coalesce(substr(d.text,1,126),substr(f.introduction,1,126),'') snippet FROM note_pins p LEFT JOIN documents d ON p.kind='note' AND d.id=p.id AND d.deleted_at IS NULL LEFT JOIN note_folders f ON p.kind='folder' AND f.id=p.id ORDER BY ${order} LIMIT 51 OFFSET ?`,
        )
        .all(page)
        .map(pin => ({ ...(pin as Record<string, unknown>), snippet: pinSnippet(String((pin as { snippet: unknown }).snippet)) }));
}

const invalid = (message: string) => new NotesRefusal(message, 400);
const MAX_DEPTH = 64;
const HAS_CHILDREN = `(EXISTS(SELECT 1 FROM note_folders c WHERE c.parent=f.id)
    OR EXISTS(SELECT 1 FROM note_membership m JOIN documents d ON d.id=m.doc WHERE m.folder=f.id AND d.deleted_at IS NULL)) AS hasChildren`;

export interface FolderStep {
    readonly id: string;
    readonly title: string;
    readonly parent: string | null;
}

export function folderPath(db: Database, folder: string): FolderStep[] {
    return db
        .query<FolderStep, [string, number]>(
            `WITH RECURSIVE chain(id,title,parent,depth) AS (
                SELECT id,title,parent,0 FROM note_folders WHERE id=?
                UNION ALL SELECT f.id,f.title,f.parent,c.depth+1 FROM note_folders f JOIN chain c ON f.id=c.parent WHERE c.depth<?
            ) SELECT id,title,parent FROM chain ORDER BY depth DESC`,
        )
        .all(folder, MAX_DEPTH);
}

function sibling<T>(write: () => T): T {
    try {
        return write();
    } catch (error) {
        if (error instanceof Error && /UNIQUE constraint failed/.test(error.message))
            throw new NotesRefusal("A folder with that name already exists here", 409);
        throw error;
    }
}

function destination(db: Database, input: Record<string, unknown>, key: string): string | null {
    const value = input[key] ?? null;
    if (value !== null && (typeof value !== "string" || !db.query("SELECT 1 FROM note_folders WHERE id=?").get(value)))
        throw invalid("Folder unavailable");
    return value;
}
function text(input: Record<string, unknown>, key: string, limit = 240): string {
    const value = input[key];
    if (typeof value !== "string" || !value.trim() || value.length > limit) throw invalid("Invalid " + key);
    return value.trim();
}

export const MAX_NOTE_TAGS = 32;
const MAX_TAG_LENGTH = 120;

function activeNote(db: Database, input: Record<string, unknown>): string {
    const id = text(input, "id");
    if (!db.query("SELECT 1 FROM documents WHERE id=? AND deleted_at IS NULL").get(id))
        throw invalid("Note unavailable");
    return id;
}

// Tags are compared without case by the table, so "Chart" and "chart" name one tag.
function tagName(input: Record<string, unknown>): string {
    const value = typeof input.tag === "string" ? input.tag.trim() : "";
    if (!value || value.length > MAX_TAG_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) throw invalid("Invalid tag");
    return value;
}

function withChildren(row: unknown, includePinned: boolean) {
    const entry = row as { hasChildren: number; pinned?: number };
    return {
        ...entry,
        hasChildren: entry.hasChildren === 1,
        ...(includePinned ? { pinned: entry.pinned === 1 } : {}),
    };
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
        case "folders": {
            const pinned = input.pinned === true;
            const pin = pinned ? ",EXISTS(SELECT 1 FROM note_pins p WHERE p.kind='folder' AND p.id=f.id) AS pinned" : "";
            return db
                .query(`SELECT f.id,f.title,${HAS_CHILDREN}${pin} FROM note_folders f WHERE f.parent IS ? ORDER BY f.title,f.id LIMIT 51 OFFSET ?`)
                .all(folder, page)
                .map(row => withChildren(row, pinned));
        }
        case "entries": {
            const pinned = input.pinned === true;
            const folderPin = pinned ? ",EXISTS(SELECT 1 FROM note_pins p WHERE p.kind='folder' AND p.id=f.id) AS pinned" : "";
            const notePin = pinned ? ",EXISTS(SELECT 1 FROM note_pins p WHERE p.kind='note' AND p.id=d.id) AS pinned" : "";
            const folders = db
                .query(`SELECT f.id,f.title,'folder' AS kind,${HAS_CHILDREN}${folderPin} FROM note_folders f WHERE f.parent IS ? ORDER BY f.title,f.id LIMIT 51 OFFSET ?`)
                .all(folder, page);
            if (folders.length > 50) return folders.map(row => withChildren(row, pinned));
            const skip = folders.length > 0 ? 0 : page - db.query<{ total: number }, [string | null]>("SELECT count(*) AS total FROM note_folders WHERE parent IS ?").get(folder)!.total;
            const member = folder === null
                ? "NOT EXISTS(SELECT 1 FROM note_membership m WHERE m.doc=d.id)"
                : memberCondition(db, folder, false, Math.max(0, skip));
            const notes = db
                .query(`SELECT d.id,d.title,'note' AS kind,0 AS hasChildren${notePin} FROM documents d WHERE d.deleted_at IS NULL AND ${member} ORDER BY ${treeOrder(sortPreference(db))} LIMIT ? OFFSET ?`)
                .all(...(folder === null ? [] : [folder]), 51 - folders.length, Math.max(0, skip));
            return [...folders, ...notes].map(row => withChildren(row, pinned));
        }
        case "marker":
            return db.query<{ version: number }, []>("SELECT version FROM library_marker WHERE id=1").get()!.version;
        case "path":
            return folder === null ? [] : folderPath(db, folder);
        case "notePath": {
            const id = text(input, "id");
            const member = db
                .query<{ folder: string }, [string]>("SELECT m.folder FROM note_membership m JOIN documents d ON d.id=m.doc WHERE m.doc=? AND d.deleted_at IS NULL")
                .get(id);
            return member ? folderPath(db, member.folder) : [];
        }
        case "folder":
            return db.query("SELECT id,title,parent,introduction FROM note_folders WHERE id=?").get(folder);
        case "createFolder": {
            const id = crypto.randomUUID();
            const title = text(input, "title");
            sibling(() => db.query("INSERT INTO note_folders(id,parent,title) VALUES(?,?,?)").run(id, folder, title));
            return { id };
        }
        case "renameFolder": {
            const title = text(input, "title");
            sibling(() => db.query("UPDATE note_folders SET title=? WHERE id=?").run(title, folder));
            return {};
        }
        case "moveFolder": {
            if (folder === null) throw invalid("Folder unavailable");
            const parent = destination(db, input, "parent");
            const current = db.query<{ parent: string | null }, [string]>("SELECT parent FROM note_folders WHERE id=?").get(folder)!;
            if (input.from !== undefined && (input.from || null) !== current.parent)
                throw new NotesRefusal("Folder moved elsewhere. Reopen it to see its current location.", 409);
            if (parent !== null && folderPath(db, parent).some((step) => step.id === folder))
                throw invalid("A folder cannot move into itself");
            sibling(() => db.query("UPDATE note_folders SET parent=? WHERE id=?").run(parent, folder));
            return {};
        }
        case "intro":
            if (typeof input.value !== "string" || input.value.length > 8192)
                throw invalid("Introduction exceeds 8192 characters");
            db.query("UPDATE note_folders SET introduction=? WHERE id=?").run(input.value, folder);
            return {};
        case "moveNote": {
            const id = text(input, "id");
            if (!db.query("SELECT 1 FROM documents WHERE id=? AND deleted_at IS NULL").get(id))
                throw invalid("Note unavailable");
            const current = db.query<{ folder: string }, [string]>("SELECT folder FROM note_membership WHERE doc=?").get(id);
            if (input.from !== undefined && (input.from || null) !== (current?.folder ?? null))
                throw new NotesRefusal("Note moved elsewhere. Reopen it to see its current location.", 409);
            if (folder === null) db.query("DELETE FROM note_membership WHERE doc=?").run(id);
            else
                db.query(
                    "INSERT INTO note_membership VALUES(?,?) ON CONFLICT(doc) DO UPDATE SET folder=excluded.folder",
                ).run(id, folder);
            return {};
        }
        case "tags":
            return listTags(db, page, sortRequested(input));
        case "noteTags": {
            const id = activeNote(db, input);
            return db
                .query<{ tag: string }, [string]>(`SELECT tag FROM note_tags WHERE doc=? ORDER BY tag LIMIT ${MAX_NOTE_TAGS}`)
                .all(id)
                .map(row => row.tag);
        }
        case "tag": {
            const id = activeNote(db, input);
            const tag = tagName(input);
            if (db.query("SELECT 1 FROM note_tags WHERE doc=? AND tag=?").get(id, tag)) return {};
            const count = db.query<{ total: number }, [string]>("SELECT count(*) AS total FROM note_tags WHERE doc=?").get(id)!.total;
            if (count >= MAX_NOTE_TAGS) throw invalid(`A note can have at most ${MAX_NOTE_TAGS} tags`);
            db.query("INSERT INTO note_tags VALUES(?,?)").run(id, tag);
            return {};
        }
        case "untag": {
            const id = activeNote(db, input);
            db.query("DELETE FROM note_tags WHERE doc=? AND tag=?").run(id, tagName(input));
            return {};
        }
        case "pins":
            return listPins(db, page, sortRequested(input));
        case "pin": {
            const id = text(input, "id"),
                label = text(input, "title"),
                value = text(input, "value", 8192);
            if (input.kind !== "note" && input.kind !== "folder" && input.kind !== "search") throw invalid("Invalid pin");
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

// Pin cards show the start of the text; a longer text ends at a word with an ellipsis.
function pinSnippet(text: string): string {
    if (text.length <= 125) return text;
    const cut = text.slice(0, 125);
    const space = cut.search(/\s\S*$/);
    return `${(space > 60 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
