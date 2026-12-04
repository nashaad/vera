import type { Database } from "bun:sqlite";
import { NotesRefusal } from "./store/refusal.ts";
import { SEARCH_LIMIT_MESSAGE, searchWords } from "./search-query.ts";
import type {
    NoteCursor,
    NoteDocument,
    NotePage,
    NotePageOptions,
    NoteRevision,
    NoteSearchHit,
    NoteSummary,
    RevisionPage,
} from "./types.ts";

export const NOTE_PAGE_SIZE = 50;
export const FIND_DEFAULT_LIMIT = 20;
export const FIND_MAX_LIMIT = 100;

const SUMMARY_COLUMNS = `d.id, d.title, d.kind, d.head_rev AS headRev, d.bytes,
    d.created_at AS createdAt, d.updated_at AS updatedAt, d.deleted_at AS deletedAt`;

type Bindings = (string | number)[];

export function readNote(database: Database, id: string, includeDeleted: boolean): NoteDocument | undefined {
    return database.query<NoteDocument, [string]>(
        `SELECT ${SUMMARY_COLUMNS}, d.text FROM documents d
         WHERE d.id = ? ${includeDeleted ? "" : "AND d.deleted_at IS NULL"}`,
    ).get(id) ?? undefined;
}

export function listNotes(database: Database, options: NotePageOptions = {}): NotePage<NoteSummary> {
    const limit = pageLimit(options.limit, NOTE_PAGE_SIZE, NOTE_PAGE_SIZE);
    const parameters: Bindings = [];
    const cursor = cursorClause(options.cursor, parameters);
    parameters.push(limit + 1);
    const rows = database.query<NoteSummary, Bindings>(
        `SELECT ${SUMMARY_COLUMNS} FROM documents d
         WHERE d.deleted_at IS NULL ${cursor}
         ORDER BY d.updated_at DESC, d.id DESC LIMIT ?`,
    ).all(...parameters);
    return notePage(rows, limit);
}

export function searchNotes(
    database: Database,
    query: string,
    options: NotePageOptions,
    defaultLimit: number,
    maxLimit: number,
): NotePage<NoteSearchHit> {
    const words = searchWords(query);
    if (words === undefined) throw new NotesRefusal(SEARCH_LIMIT_MESSAGE, 400);
    const limit = pageLimit(options.limit, defaultLimit, maxLimit);
    if (words.length === 0) return { notes: [], nextCursor: null };
    const expression = words.map((term) => `"${term.replaceAll('"', '""')}"*`).join(" AND ");
    const parameters: Bindings = [expression];
    const cursor = cursorClause(options.cursor, parameters);
    parameters.push(limit + 1);
    const rows = database.query<NoteSearchHit, Bindings>(
        `SELECT ${SUMMARY_COLUMNS}, substr(snippet(notes_fts, -1, '', '', '...', 16), 1, 200) AS snippet
         FROM notes_fts JOIN documents d ON d.seq = notes_fts.rowid
         WHERE notes_fts MATCH ? AND d.deleted_at IS NULL ${cursor}
         ORDER BY d.updated_at DESC, d.id DESC LIMIT ?`,
    ).all(...parameters);
    return notePage(rows, limit);
}

export function listHistory(
    database: Database,
    id: string,
    options: { readonly before?: number; readonly limit?: number } = {},
): RevisionPage {
    const limit = pageLimit(options.limit, NOTE_PAGE_SIZE, NOTE_PAGE_SIZE);
    const parameters: Bindings = [id];
    let before = "";
    if (options.before !== undefined) {
        if (!Number.isSafeInteger(options.before) || options.before <= 0) {
            throw new NotesRefusal("history cursor must be a positive revision", 400);
        }
        before = "AND rev < ?";
        parameters.push(options.before);
    }
    parameters.push(limit + 1);
    const rows = database.query<NoteRevision, Bindings>(
        `SELECT doc, rev, base_rev AS baseRev, author, kind, created_at AS createdAt
         FROM revisions WHERE doc = ? ${before} ORDER BY rev DESC LIMIT ?`,
    ).all(...parameters);
    const revisions = rows.slice(0, limit);
    return {
        revisions,
        nextBefore: rows.length > limit ? revisions[revisions.length - 1]!.rev : null,
    };
}

function pageLimit(value: number | undefined, defaultLimit: number, maxLimit: number): number {
    if (value === undefined) return defaultLimit;
    if (!Number.isSafeInteger(value) || value <= 0) throw new NotesRefusal("page limit must be a positive integer", 400);
    return Math.min(value, maxLimit);
}

function cursorClause(cursor: NoteCursor | undefined, parameters: Bindings): string {
    if (cursor === undefined) return "";
    if (!Number.isSafeInteger(cursor.updatedAt) || cursor.updatedAt < 0 || cursor.id.length === 0) {
        throw new NotesRefusal("invalid note cursor", 400);
    }
    parameters.push(cursor.updatedAt, cursor.id);
    return "AND (d.updated_at, d.id) < (?, ?)";
}

function notePage<T extends NoteSummary>(rows: readonly T[], limit: number): NotePage<T> {
    const notes = rows.slice(0, limit);
    const last = notes[notes.length - 1];
    return {
        notes,
        nextCursor: rows.length > limit && last !== undefined
            ? { updatedAt: last.updatedAt, id: last.id }
            : null,
    };
}
