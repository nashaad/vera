import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { newNoteId } from "./ids.ts";
import {
    FIND_DEFAULT_LIMIT,
    FIND_MAX_LIMIT,
    NOTE_PAGE_SIZE,
    listHistory,
    listNotes,
    readNote,
    searchNotes,
} from "./queries.ts";
import { migrateNotes } from "./schema.ts";
import type {
    CreateNoteInput,
    NoteDocument,
    NotePage,
    NotePageOptions,
    NoteSearchHit,
    NoteSummary,
    RevisionPage,
} from "./types.ts";

export const MAX_NOTE_BYTES = 1024 * 1024;
export const DELETED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const PURGE_BATCH_SIZE = 50;

export class NotesStore {
    private constructor(private readonly database: Database) {}

    static open(path: string): NotesStore {
        if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        const database = new Database(path, { create: true });
        try {
            database.exec("PRAGMA busy_timeout = 5000");
            database.exec("PRAGMA journal_mode = WAL");
            database.exec("PRAGMA foreign_keys = ON");
            migrateNotes(database);
            return new NotesStore(database);
        } catch (error) {
            database.close();
            throw error;
        }
    }

    close(): void {
        this.database.close();
    }

    create(input: CreateNoteInput): NoteDocument {
        const bytes = noteBytes(input.text);
        const now = input.now ?? Date.now();
        if (!Number.isSafeInteger(now) || now < 0 || now > 0xffffffffffff) {
            throw new Error("note time must fit in a ULID timestamp");
        }
        const id = newNoteId(now);
        const create = this.database.transaction(() => {
            this.database.query<null, [string, string, string, number, number, number]>(
                `INSERT INTO documents (id, title, kind, head_rev, text, bytes, created_at, updated_at)
                 VALUES (?, ?, 'markdown', 1, ?, ?, ?, ?)`,
            ).run(id, input.title, input.text, bytes, now, now);
            this.database.query<null, [string, string, string, number]>(
                `INSERT INTO revisions (doc, rev, base_rev, author, kind, snapshot, created_at)
                 VALUES (?, 1, 0, ?, 'create', ?, ?)`,
            ).run(id, input.author, input.text, now);
            return this.read(id)!;
        });
        return create.immediate();
    }

    read(id: string, options: { readonly includeDeleted?: boolean } = {}): NoteDocument | undefined {
        return readNote(this.database, id, options.includeDeleted === true);
    }

    rename(id: string, title: string, now = Date.now()): NoteDocument | undefined {
        return this.database.query<NoteDocument, [string, number, string]>(
            `UPDATE documents SET title = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL
             RETURNING id, title, kind, head_rev AS headRev, text, bytes,
                       created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt`,
        ).get(title, now, id) ?? undefined;
    }

    delete(id: string, now = Date.now()): boolean {
        return this.database.query<null, [number, number, string]>(
            "UPDATE documents SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        ).run(now, now, id).changes === 1;
    }

    purgeDeleted(now = Date.now()): number {
        return this.database.query<null, [number, number]>(
            `DELETE FROM documents WHERE id IN (
                SELECT id FROM documents WHERE deleted_at IS NOT NULL AND deleted_at <= ?
                ORDER BY deleted_at, id LIMIT ?
            )`,
        ).run(now - DELETED_RETENTION_MS, PURGE_BATCH_SIZE).changes;
    }

    list(options: NotePageOptions = {}): NotePage<NoteSummary> {
        return listNotes(this.database, options);
    }

    search(query: string, options: NotePageOptions = {}): NotePage<NoteSearchHit> {
        return searchNotes(this.database, query, options, NOTE_PAGE_SIZE, NOTE_PAGE_SIZE);
    }

    find(query: string, options: NotePageOptions = {}): NotePage<NoteSearchHit> {
        return searchNotes(this.database, query, options, FIND_DEFAULT_LIMIT, FIND_MAX_LIMIT);
    }

    history(id: string, options: { readonly before?: number; readonly limit?: number } = {}): RevisionPage {
        return listHistory(this.database, id, options);
    }
}

export function noteBytes(text: string): number {
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_NOTE_BYTES) {
        throw new Error(`note text exceeds the 1 MiB limit (${MAX_NOTE_BYTES} bytes)`);
    }
    return bytes;
}
