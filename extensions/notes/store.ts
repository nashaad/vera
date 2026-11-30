import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { listConflicts, resolveConflict } from "./conflicts.ts";
import { newNoteId } from "./ids.ts";
import { IMAGE_RETENTION_MS, MAX_NOTE_IMAGE_BYTES, MAX_NOTE_IMAGE_ITEMS, noteBytes } from "./limits.ts";
import { replaceImageLinks } from "./image-links.ts";
import { readLiveChanges } from "./live.ts";
import {
    FIND_DEFAULT_LIMIT,
    FIND_MAX_LIMIT,
    NOTE_PAGE_SIZE,
    listHistory,
    listNotes,
    readNote,
    searchNotes,
} from "./queries.ts";
import { rebuildNoteRevision } from "./revisions.ts";
import { migrateNotes } from "./schema.ts";
import { NoteNotFoundError, requireNote, restoreNote, saveNote } from "./writes.ts";
import type {
    ConflictPage,
    ConflictPageOptions,
    ResolveConflictInput,
    ResolveConflictResult,
    CreateNoteInput,
    NoteDocument,
    NoteLiveChanges,
    NotePage,
    NotePageOptions,
    NoteSearchHit,
    NoteSummary,
    RestoreNoteInput,
    RestoreNoteResult,
    RevisionPage,
    SaveNoteInput,
    SaveNoteResult,
} from "./types.ts";

export { ConflictChangedError, ConflictUnanchoredError, ConflictNotFoundError, ConflictAlreadyResolvedError } from "./conflicts.ts";
export { MAX_NOTE_BYTES, noteBytes } from "./limits.ts";
export { InvalidBaseRevisionError, InvalidNoteMergeError, NoteNotFoundError } from "./writes.ts";
export const DELETED_RETENTION_MS = IMAGE_RETENTION_MS;
export const PURGE_BATCH_SIZE = 50;

export interface ImageItem {
    readonly id: string;
    readonly hash: string;
    readonly mime: string;
    readonly size: number;
}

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

    transaction<T>(action: () => T): T {
        return this.database.transaction(action).immediate();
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

    head(id: string): number {
        const row = this.database.query<{ headRev: number }, [string]>(
            "SELECT head_rev AS headRev FROM documents WHERE id = ? AND deleted_at IS NULL",
        ).get(id);
        if (row === null) throw new NoteNotFoundError();
        return row.headRev;
    }

    headState(id: string): { rev: number; image_version: number } {
        const row = this.database.query<{ rev: number; image_version: number }, [string]>(
            "SELECT head_rev AS rev, image_version FROM documents WHERE id = ? AND deleted_at IS NULL",
        ).get(id);
        if (row === null) throw new NoteNotFoundError();
        return row;
    }

    imageVersion(id: string): number {
        const row = this.database.query<{ imageVersion: number }, [string]>(
            "SELECT image_version AS imageVersion FROM documents WHERE id = ? AND deleted_at IS NULL",
        ).get(id);
        if (row === null) throw new NoteNotFoundError();
        return row.imageVersion;
    }

    changes(id: string, from: number): NoteLiveChanges {
        return readLiveChanges(this.database, id, from);
    }

    save(input: SaveNoteInput): SaveNoteResult {
        return saveNote(this.database, input);
    }

    createWithImages(input: CreateNoteInput, links: readonly { path: string; item: string }[], sourcePath?: string, items: readonly ImageItem[] = []): NoteDocument {
        const create = this.database.transaction(() => {
            const note = this.create(input);
            this.storeImageItems(note.id, items);
            if (sourcePath !== undefined) this.setSourcePath(note.id, sourcePath);
            replaceImageLinks(this.database, note.id, links, input.now ?? Date.now());
            return note;
        });
        return create.immediate();
    }

    imageLinks(id: string): readonly { path: string; item: string }[] {
        requireNote(this.database, id);
        return this.database.query<{ path: string; item: string }, [string]>(
            "SELECT path, item FROM links WHERE doc = ? AND unlinked_at IS NULL ORDER BY path",
        ).all(id);
    }

    saveWithImages(input: SaveNoteInput, links: readonly { path: string; item: string }[], sourcePath?: string, items: readonly ImageItem[] = []): SaveNoteResult {
        const save = this.database.transaction(() => {
            if (this.head(input.id) !== input.baseRev) throw new Error("This note changed. Upload again.");
            this.storeImageItems(input.id, items);
            if (sourcePath !== undefined) this.setSourcePath(input.id, sourcePath);
            const result = saveNote(this.database, input, true);
            replaceImageLinks(this.database, input.id, links, input.now ?? Date.now());
            return result;
        });
        return save.immediate();
    }

    sourcePath(id: string): string | null {
        requireNote(this.database, id);
        return this.database.query<{ source_path: string | null }, [string]>("SELECT source_path FROM documents WHERE id = ?").get(id)!.source_path;
    }

    imageItemByHash(id: string, hash: string): ImageItem | undefined {
        requireNote(this.database, id);
        return this.database.query<ImageItem, [string, string]>("SELECT id, hash, mime, size FROM image_items WHERE doc = ? AND hash = ?").get(id, hash) ?? undefined;
    }

    imageItem(id: string, item: string): ImageItem | undefined {
        requireNote(this.database, id);
        return this.database.query<ImageItem, [string, string]>("SELECT id, hash, mime, size FROM image_items WHERE doc = ? AND id = ?").get(id, item) ?? undefined;
    }

    private setSourcePath(id: string, path: string): void {
        this.database.query<null, [string, string, string]>("UPDATE documents SET source_path = ? WHERE id = ? AND source_path IS NOT ?").run(path, id, path);
    }

    private storeImageItems(id: string, items: readonly ImageItem[]): void {
        const insert = this.database.query<null, [string, string, string, string, number]>("INSERT INTO image_items (id, doc, hash, mime, size) VALUES (?, ?, ?, ?, ?)");
        for (const item of items) insert.run(item.id, id, item.hash, item.mime, item.size);
        const usage = this.database.query<{ count: number; bytes: number }, [string]>(
            "SELECT count(*) AS count, coalesce(sum(size), 0) AS bytes FROM image_items WHERE doc = ?",
        ).get(id)!;
        if (usage.count > MAX_NOTE_IMAGE_ITEMS) throw new Error("note exceeds the 500 image item limit");
        if (usage.bytes > MAX_NOTE_IMAGE_BYTES) throw new Error("note images exceed the 120 MiB limit");
    }

    linkedImage(id: string, path: string): ImageItem | undefined {
        requireNote(this.database, id);
        return this.database.query<ImageItem, [string, string]>(
            `SELECT i.id, i.hash, i.mime, i.size FROM links l
             JOIN image_items i ON i.doc = l.doc AND i.id = l.item
             WHERE l.doc = ? AND l.path = ? AND l.unlinked_at IS NULL`,
        ).get(id, path) ?? undefined;
    }

    exportLinks(id: string, rev: number, after: string): readonly { path: string; id: string; mime: string; size: number }[] {
        if (this.head(id) !== rev) throw new Error("note revision changed");
        return this.database.query<{ path: string; id: string; mime: string; size: number }, [string, string]>(
            `SELECT l.path, i.id, i.mime, i.size FROM links l
             JOIN image_items i ON i.doc = l.doc AND i.id = l.item
             WHERE l.doc = ? AND l.path > ? AND l.unlinked_at IS NULL ORDER BY l.path LIMIT 101`,
        ).all(id, after);
    }

    hasImageItem(item: string): boolean {
        return this.database.query<{ found: number }, [string]>("SELECT 1 AS found FROM image_items WHERE id = ?").get(item) !== null;
    }

    purgeDeletedImages(now = Date.now()): { count: number; items: string[]; more: boolean } {
        const purge = this.database.transaction(() => {
            const cutoff = now - DELETED_RETENTION_MS;
            const docs = this.database.query<{ id: string }, [number, number]>(
                "SELECT id FROM documents WHERE deleted_at IS NOT NULL AND deleted_at <= ? ORDER BY deleted_at, id LIMIT ?",
            ).all(cutoff, PURGE_BATCH_SIZE);
            const items: string[] = [];
            const query = this.database.query<{ id: string }, [string, number]>("SELECT id FROM image_items i WHERE doc = ? AND NOT EXISTS (SELECT 1 FROM links l WHERE l.doc = i.doc AND l.item = i.id) LIMIT ?");
            const removeItem = this.database.query<null, [string]>("DELETE FROM image_items WHERE id = ?");
            const removeDoc = this.database.query<null, [string]>("DELETE FROM documents WHERE id = ? AND NOT EXISTS (SELECT 1 FROM image_items WHERE doc = documents.id)");
            this.database.query<null, [number, number, number]>(
                `DELETE FROM links WHERE rowid IN (
                    SELECT l.rowid FROM links l JOIN documents d ON d.id = l.doc
                    WHERE (d.deleted_at IS NULL AND l.unlinked_at IS NOT NULL AND l.unlinked_at <= ?)
                       OR (d.deleted_at IS NOT NULL AND d.deleted_at <= ?)
                    ORDER BY l.unlinked_at, l.doc, l.path LIMIT ?
                )`,
            ).run(cutoff, cutoff, PURGE_BATCH_SIZE);
            let count = 0;
            for (const doc of docs) {
                for (const item of query.all(doc.id, PURGE_BATCH_SIZE - items.length)) {
                    removeItem.run(item.id);
                    items.push(item.id);
                }
                count += removeDoc.run(doc.id).changes;
                if (items.length === PURGE_BATCH_SIZE) break;
            }
            if (items.length < PURGE_BATCH_SIZE) {
                const expired = this.database.query<{ id: string }, [number, number]>(
                    `SELECT i.id FROM image_items i JOIN documents d ON d.id = i.doc
                     WHERE d.deleted_at IS NULL AND i.unlinked_at IS NOT NULL AND i.unlinked_at <= ?
                     AND NOT EXISTS (SELECT 1 FROM links l WHERE l.doc = i.doc AND l.item = i.id)
                     ORDER BY i.unlinked_at, i.id LIMIT ?`,
                ).all(cutoff, PURGE_BATCH_SIZE - items.length);
                for (const item of expired) { removeItem.run(item.id); items.push(item.id); }
            }
            const more = this.database.query<{ found: number }, [number, number, number]>(
                `SELECT 1 AS found WHERE EXISTS (SELECT 1 FROM documents WHERE deleted_at IS NOT NULL AND deleted_at <= ?)
                 OR EXISTS (SELECT 1 FROM image_items i JOIN documents d ON d.id = i.doc
                    WHERE d.deleted_at IS NULL AND i.unlinked_at IS NOT NULL AND i.unlinked_at <= ?)
                 OR EXISTS (SELECT 1 FROM links l JOIN documents d ON d.id = l.doc
                    WHERE d.deleted_at IS NULL AND l.unlinked_at IS NOT NULL AND l.unlinked_at <= ?)`,
            ).get(cutoff, cutoff, cutoff) !== null;
            return { count, items, more };
        });
        return purge.immediate();
    }

    revision(id: string, rev: number): string {
        const readRevision = this.database.transaction(() =>
            rebuildNoteRevision(this.database, requireNote(this.database, id), rev));
        return readRevision.deferred();
    }

    restore(input: RestoreNoteInput): RestoreNoteResult {
        return restoreNote(this.database, input);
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

    list(options: NotePageOptions = {}): NotePage<NoteSummary> {
        return listNotes(this.database, options);
    }

    search(query: string, options: NotePageOptions = {}): NotePage<NoteSearchHit> {
        return searchNotes(this.database, query, options, NOTE_PAGE_SIZE, NOTE_PAGE_SIZE);
    }

    find(query: string, options: NotePageOptions = {}): NotePage<NoteSearchHit> {
        return searchNotes(this.database, query, options, FIND_DEFAULT_LIMIT, FIND_MAX_LIMIT);
    }

    conflicts(id: string, options: ConflictPageOptions): ConflictPage {
        return listConflicts(this.database, id, options);
    }

    resolve(input: ResolveConflictInput): ResolveConflictResult {
        return resolveConflict(this.database, input);
    }

    history(id: string, options: { readonly before?: number; readonly limit?: number } = {}): RevisionPage {
        return listHistory(this.database, id, options);
    }
}
