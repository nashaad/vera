import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { listConflicts, resolveConflict } from "./conflicts.ts";
import { newNoteId } from "./ids.ts";
import { noteBytes } from "./limits.ts";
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
import { NoteNotFoundError, requireNote, restoreNote, saveNote, writeRevision } from "./writes.ts";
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
export const DELETED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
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
            const insert = this.database.query<null, [string, string, string]>(
                "INSERT INTO links (doc, path, item) VALUES (?, ?, ?)",
            );
            for (const link of links) insert.run(note.id, link.path, link.item);
            return note;
        });
        return create.immediate();
    }

    imageLinks(id: string): readonly { path: string; item: string }[] {
        requireNote(this.database, id);
        return this.database.query<{ path: string; item: string }, [string]>(
            "SELECT path, item FROM links WHERE doc = ? ORDER BY path",
        ).all(id);
    }

    saveWithImages(input: SaveNoteInput, links: readonly { path: string; item: string }[], sourcePath?: string, items: readonly ImageItem[] = []): SaveNoteResult {
        const save = this.database.transaction(() => {
            const previous = this.imageLinks(input.id);
            this.storeImageItems(input.id, items);
            if (sourcePath !== undefined) this.setSourcePath(input.id, sourcePath);
            const nextByPath = new Map(links.map((link) => [link.path, link.item]));
            const changed = previous.length !== links.length || nextByPath.size !== links.length
                || previous.some((link) => nextByPath.get(link.path) !== link.item);
            const before = requireNote(this.database, input.id);
            const result = saveNote(this.database, input);
            let rev = result.rev;
            if (changed && rev === before.headRev) {
                const current = requireNote(this.database, input.id);
                rev = writeRevision(this.database, current, current.text, current.bytes, input.baseRev,
                    input.author, input.baseRev === current.headRev ? "save" : "merge", input.now ?? Date.now());
            }
            if (rev !== result.rev) {
                const update = this.database.query<null, [number, number]>("UPDATE conflicts SET rev = ? WHERE id = ?");
                for (const conflict of result.conflicts) update.run(rev, conflict.id);
            }
            if (changed) {
                this.database.query<null, [string]>("DELETE FROM links WHERE doc = ?").run(input.id);
                const insert = this.database.query<null, [string, string, string]>(
                    "INSERT INTO links (doc, path, item) VALUES (?, ?, ?)",
                );
                for (const link of links) insert.run(input.id, link.path, link.item);
            }
            return { ...result, rev, conflicts: result.conflicts.map((conflict) => ({ ...conflict, rev })) };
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
    }

    linkedImage(id: string, path: string): ImageItem | undefined {
        requireNote(this.database, id);
        return this.database.query<ImageItem, [string, string]>(
            `SELECT i.id, i.hash, i.mime, i.size FROM links l
             JOIN image_items i ON i.doc = l.doc AND i.id = l.item
             WHERE l.doc = ? AND l.path = ?`,
        ).get(id, path) ?? undefined;
    }

    exportLinks(id: string, rev: number, after: string): readonly { path: string; id: string; mime: string; size: number }[] {
        const note = requireNote(this.database, id);
        if (note.headRev !== rev) throw new Error("note revision changed");
        return this.database.query<{ path: string; id: string; mime: string; size: number }, [string, string]>(
            `SELECT l.path, i.id, i.mime, i.size FROM links l
             JOIN image_items i ON i.doc = l.doc AND i.id = l.item
             WHERE l.doc = ? AND l.path > ? ORDER BY l.path LIMIT 101`,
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
            const query = this.database.query<{ id: string }, [string, number]>("SELECT id FROM image_items WHERE doc = ? LIMIT ?");
            const removeItem = this.database.query<null, [string]>("DELETE FROM image_items WHERE id = ?");
            const removeDoc = this.database.query<null, [string]>("DELETE FROM documents WHERE id = ? AND NOT EXISTS (SELECT 1 FROM image_items WHERE doc = documents.id)");
            let count = 0;
            for (const doc of docs) {
                for (const item of query.all(doc.id, PURGE_BATCH_SIZE - items.length)) {
                    removeItem.run(item.id);
                    items.push(item.id);
                }
                count += removeDoc.run(doc.id).changes;
                if (items.length === PURGE_BATCH_SIZE) break;
            }
            const more = this.database.query<{ found: number }, [number]>("SELECT 1 AS found FROM documents WHERE deleted_at IS NOT NULL AND deleted_at <= ? LIMIT 1").get(cutoff) !== null;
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
