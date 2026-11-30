import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { listConflicts, resolveConflict } from "./conflicts.ts";
import { newNoteId } from "./ids.ts";
import { noteChanges } from "./changes.ts";
import { lines } from "./core/diff.ts";
import { addMarker, blockAt, blocks, blockText, mapBlock, restoreText } from "./blocks.ts";
import { liftIds } from "./core/ids.ts";
import { newBlockId } from "./store/block-id.ts";
import { indexNotesBatch } from "./store/indexing.ts";
import { countTitles, indexSource, indexTitle, listBrokenLinks, pruneDeletedIds, refreshTitle, resolveTitle } from "./store/refs.ts";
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
import { duplicatedTitle, NoteNotFoundError, requireNote, restoreNote, saveNote, writeRevision } from "./writes.ts";
import { recordRestoredNoteIds } from "./id-records.ts";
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

export class ParagraphChangedError extends Error {
    readonly code = "paragraph_changed";

    constructor(readonly currentText: string) {
        super("paragraph changed");
    }
}

export interface BlockIdInput {
    readonly id: string;
    readonly baseRev: number;
    readonly paragraph: number;
    readonly author: string;
    readonly now?: number;
}

export class NotesStore {
    private indexTimer: ReturnType<typeof setTimeout> | undefined;

    private constructor(private readonly database: Database) {
        let firstBatch = true;
        let retryDelay = 1000;
        let lastError: string | undefined;
        let lastErrorLogAt = 0;
        const index = (): void => {
            this.indexTimer = undefined;
            try {
                if (firstBatch) {
                    const state = this.database.query<{ phase: string }, []>("SELECT phase FROM note_index_state LIMIT 1").get();
                    if (state?.phase === "incomplete") {
                        this.database.query("UPDATE note_index_state SET phase = 'titles', cursor = 0, failed = 0 WHERE phase = 'incomplete'").run();
                    }
                    firstBatch = false;
                }
                const more = indexNotesBatch(this.database);
                retryDelay = 1000;
                if (more) {
                    this.indexTimer = setTimeout(index, 0);
                    this.indexTimer.unref();
                }
            } catch (error) {
                const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
                const now = Date.now();
                if (message !== lastError || now - lastErrorLogAt >= 60_000) {
                    console.error("Notes indexing failed:", error);
                    lastError = message;
                    lastErrorLogAt = now;
                }
                this.indexTimer = setTimeout(index, retryDelay);
                this.indexTimer.unref();
                retryDelay = Math.min(retryDelay * 2, 60_000);
            }
        };
        this.indexTimer = setTimeout(index, 0);
        this.indexTimer.unref();
    }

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
        if (this.indexTimer !== undefined) clearTimeout(this.indexTimer);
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
            indexTitle(this.database, id, input.title);
            indexSource(this.database, id, input.text);
            refreshTitle(this.database, input.title);
            pruneDeletedIds(this.database);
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

    backlinks(id: string, options: { cursor?: { updatedAt: number; id: string; line: number }; limit?: number } = {}): {
        backlinks: { id: string; title: string; paragraph: number; blockId: string | null; rev: number; text: string; updatedAt: number }[];
        nextCursor: { updatedAt: number; id: string; line: number } | null;
    } {
        requireNote(this.database, id);
        const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 50) || 50));
        const cursor = options.cursor;
        const rows = this.database.query<
            { id: string; title: string; paragraph: number; blockId: string | null; rev: number; updatedAt: number },
            [string, number | null, string | null, number | null, number]
        >(`SELECT DISTINCT documents.id, documents.title, refs.from_line AS paragraph,
                  refs.from_id AS blockId, documents.head_rev AS rev, documents.updated_at AS updatedAt
           FROM refs JOIN documents ON documents.id = refs.from_doc
           WHERE refs.to_doc = ?1 AND documents.deleted_at IS NULL AND (
               ?2 IS NULL OR documents.updated_at < ?2 OR
               (documents.updated_at = ?2 AND documents.id < ?3) OR
               (documents.updated_at = ?2 AND documents.id = ?3 AND refs.from_line > ?4)
           )
           ORDER BY documents.updated_at DESC, documents.id DESC, refs.from_line ASC LIMIT ?5`).all(
            id, cursor?.updatedAt ?? null, cursor?.id ?? null, cursor?.line ?? null, limit + 1,
        );
        const hasMore = rows.length > limit;
        let sourceId: string | undefined;
        let sourceLines: string[] = [];
        const selected = rows.slice(0, limit).map((row) => {
            if (sourceId !== row.id) {
                sourceId = row.id;
                sourceLines = lines(requireNote(this.database, row.id).text);
            }
            return { ...row, text: (sourceLines[row.paragraph]?.replace(/\r?\n$/, "") ?? "").slice(0, 200) };
        });
        const last = selected.at(-1);
        return { backlinks: selected, nextCursor: hasMore && last ? { updatedAt: last.updatedAt, id: last.id, line: last.paragraph } : null };
    }

    brokenLinks(id: string, options: { after?: { fromDoc: string; fromLine: number; ordinal: number }; limit?: number } = {}): ReturnType<typeof listBrokenLinks> {
        requireNote(this.database, id);
        return listBrokenLinks(this.database, id, options);
    }

    restoreBlock(input: { id: string; blockId: string; baseRev?: number; author: string; now?: number }): {
        rev: number; patch: ReturnType<typeof noteChanges> | null;
    } {
        const restore = this.database.transaction(() => {
            const note = requireNote(this.database, input.id);
            const base = input.baseRev === undefined ? note.text : rebuildNoteRevision(this.database, note, input.baseRev);
            if (liftIds(note.text).ids.some((item) => item.id === input.blockId)) throw new Error("block ID already exists");
            const record = this.database.query<{ rev: number }, [string, string]>(
                "SELECT rev FROM block_ids WHERE doc = ? AND id = ? AND kind = 'deleted'",
            ).get(input.id, input.blockId);
            if (!record || record.rev < 2) throw new Error("deleted block not found");
            const historical = rebuildNoteRevision(this.database, note, record.rev - 1);
            const block = blocks(historical).find((item) => item.id === input.blockId);
            if (!block) throw new Error("deleted block not found in revision");
            const text = restoreText(historical, note.text, block);
            const rev = writeRevision(this.database, note, text, noteBytes(text), note.headRev, input.author, "restore", input.now ?? Date.now());
            recordRestoredNoteIds(this.database, note.id, rev, note.text, text);
            indexSource(this.database, note.id, text);
            if (duplicatedTitle(this.database, note.title)) refreshTitle(this.database, note.title);
            pruneDeletedIds(this.database);
            return { rev, patch: base === text ? null : noteChanges(base, text) };
        });
        return restore.immediate();
    }

    resolveLink(title: string, blockId: string | null = null):
        | { status: "resolved"; note: Pick<NoteDocument, "id" | "title" | "headRev">; blockId: string | null; paragraph: string; line: number | null }
        | { status: "deleted"; note: Pick<NoteDocument, "id" | "title" | "headRev">; blockId: string; rev: number }
        | { status: "unresolved"; reason: "missing" | "ambiguous" } {
        const target = resolveTitle(this.database, title, blockId);
        if (!target) {
            return { status: "unresolved", reason: countTitles(this.database, title) > 1 ? "ambiguous" : "missing" };
        }
        const document = requireNote(this.database, target.id);
        const note = { id: document.id, title: document.title, headRev: document.headRev };
        if (blockId === null) return { status: "resolved", note, blockId: null, paragraph: document.text.slice(0, 200), line: null };
        const ids = liftIds(document.text).ids;
        const seen = new Set<string>();
        let current = blockId;
        while (!seen.has(current)) {
            seen.add(current);
            const found = ids.find((item) => item.id === current && !item.leftover);
            if (found) {
                const block = blockAt(blocks(document.text), found.line);
                if (block) return { status: "resolved", note, blockId: current, paragraph: blockText(document.text, block), line: block.start };
            }
            const row = this.database.query<{ kind: string; target: string | null; rev: number | null }, [string, string]>(
                "SELECT kind, target, rev FROM block_ids WHERE doc = ? AND id = ?",
            ).get(note.id, current);
            if (row?.kind === "deleted" && row.rev !== null) return { status: "deleted", note, blockId: current, rev: row.rev };
            if (row?.kind !== "alias" || row.target === null) break;
            current = row.target;
        }
        return { status: "unresolved", reason: "missing" };
    }

    blockId(input: BlockIdInput): { blockId: string; rev: number; patch: ReturnType<typeof noteChanges> | null } {
        const run = this.database.transaction(() => {
            const note = requireNote(this.database, input.id);
            const base = rebuildNoteRevision(this.database, note, input.baseRev);
            const source = Number.isSafeInteger(input.paragraph) && input.paragraph >= 0
                ? blockAt(blocks(base), input.paragraph) : undefined;
            const target = source && mapBlock(base, note.text, source);
            if (!target) throw new ParagraphChangedError(note.text);
            if (target.id) return { blockId: target.id, rev: note.headRev, patch: base === note.text ? null : noteChanges(base, note.text) };
            const blockId = newBlockId(this.database, input.id, note.text);
            const text = addMarker(note.text, target, blockId);
            const result = saveNote(this.database, { id: input.id, baseRev: note.headRev, text, author: input.author, now: input.now });
            const saved = requireNote(this.database, input.id);
            return { blockId, rev: result.rev, patch: base === saved.text ? null : noteChanges(base, saved.text) };
        });
        return run.immediate();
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
        const rename = this.database.transaction(() => {
            const previous = this.read(id);
            const result = this.database.query<NoteDocument, [string, number, string]>(
                `UPDATE documents SET title = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL
                 RETURNING id, title, kind, head_rev AS headRev, text, bytes,
                           created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt`,
            ).get(title, now, id) ?? undefined;
            if (result && previous && previous.title !== title) {
                indexTitle(this.database, id, title);
                if (previous) refreshTitle(this.database, previous.title);
                refreshTitle(this.database, title);
                pruneDeletedIds(this.database);
            }
            return result;
        });
        return rename.immediate();
    }

    delete(id: string, now = Date.now()): boolean {
        const remove = this.database.transaction(() => {
            const previous = this.read(id);
            const deleted = this.database.query<null, [number, number, string]>(
                "UPDATE documents SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
            ).run(now, now, id).changes === 1;
            if (deleted) {
                this.database.query("DELETE FROM note_titles WHERE doc = ?").run(id);
                indexSource(this.database, id, "");
                if (previous) refreshTitle(this.database, previous.title);
                pruneDeletedIds(this.database);
            }
            return deleted;
        });
        return remove.immediate();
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
