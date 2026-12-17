import { installVectorIndex,indexVectorBatch } from "./discovery-vectors.ts";
import { folderPath, installLibrary, libraryRequest } from "./discovery-library.ts";
import { discoveryQuery } from "./discovery-query.ts";
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { listConflicts, resolveConflict } from "./conflicts.ts";
import { newNoteId } from "./ids.ts";
import { NotesRefusal } from "./store/refusal.ts";
import { noteChanges } from "./changes.ts";
import { lines } from "./core/diff.ts";
import { addMarker, blockAt, blocks, blockText, mapBlock, restoreText } from "./blocks.ts";
import { liftIds } from "./core/ids.ts";
import { newBlockId } from "./store/block-id.ts";
import { indexNotesBatch } from "./store/indexing.ts";
import { trashItem, type TrashKind } from "./trash.ts";
import { countLinkingNotes, countTitles, indexSource, indexTitle, linkingSources, listBrokenLinks, pruneDeletedIds, refreshTitle, resolveTitle, retitleLinks, suggestTitles, titleCandidates, titleKey } from "./store/refs.ts";
import { IMAGE_RETENTION_MS, noteBytes } from "./limits.ts";
import { closeImageStatements, syncImageLinks } from "./image-links.ts";
import { attachImage, imageItemForHash, type AttachedItem } from "./image-attach.ts";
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
import { duplicatedTitle, NoteNotFoundError, patchNote, requireNote, restoreNote, saveNote, writeRevision } from "./writes.ts";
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
    PatchNoteInput,
    PatchNoteResult,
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
export const SUGGEST_TITLES_LIMIT = 20;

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

export interface ImageItem {
    readonly id: string;
    readonly hash: string;
    readonly mime: string;
    readonly size: number;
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
                const vectorsPending=indexVectorBatch(this.database);
                retryDelay = 1000;
                if (more || vectorsPending) {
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
            installLibrary(database);
            installVectorIndex(database);
            return new NotesStore(database);
        } catch (error) {
            database.close();
            throw error;
        }
    }

    close(): void {
        if (this.indexTimer !== undefined) clearTimeout(this.indexTimer);
        closeImageStatements(this.database);
        this.database.close();
    }

    transaction<T>(action: () => T): T {
        return this.database.transaction(action).immediate();
    }

    create(input: CreateNoteInput): NoteDocument {
        const bytes = noteBytes(input.text);
        const now = input.now ?? Date.now();
        if (!Number.isSafeInteger(now) || now < 0 || now > 0xffffffffffff) {
            throw new NotesRefusal("note time must fit in a ULID timestamp", 400);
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

    headState(id: string): { rev: number; title: string; image_version: number; conflict_version: string } {
        const row = this.database.query<{ rev: number; title: string; image_version: number; conflict_version: string }, [string]>(
            `SELECT head_rev AS rev, title, image_version,
                    CAST(coalesce((SELECT max(membership_generation) FROM conflicts WHERE doc = documents.id), 0) AS TEXT) AS conflict_version
             FROM documents WHERE id = ? AND deleted_at IS NULL`,
        ).get(id);
        if (row === null) throw new NoteNotFoundError();
        return row;
    }

    changes(id: string, from: number): NoteLiveChanges {
        return readLiveChanges(this.database, id, from);
    }

    save(input: SaveNoteInput): SaveNoteResult {
        return saveNote(this.database, input);
    }

    patch(input: PatchNoteInput): PatchNoteResult {
        return patchNote(this.database, input);
    }

    // One row per linking note, at its first link, with the number of links it holds. The first page carries the number of notes that link here; later pages leave it null.
    backlinks(id: string, options: { cursor?: { updatedAt: number; id: string; line: number }; limit?: number } = {}): {
        backlinks: { id: string; title: string; paragraph: number; blockId: string | null; rev: number; text: string; updatedAt: number; links: number }[];
        nextCursor: { updatedAt: number; id: string; line: number } | null;
        total: number | null;
    } {
        requireNote(this.database, id);
        const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 50) || 50));
        const cursor = options.cursor;
        const rows = this.database.query<
            { id: string; title: string; paragraph: number; blockId: string | null; rev: number; updatedAt: number; links: number },
            [string, number | null, string | null, number]
        >(`SELECT documents.id, documents.title, MIN(refs.from_line) AS paragraph, refs.from_id AS blockId,
                  documents.head_rev AS rev, documents.updated_at AS updatedAt, count(*) AS links
           FROM refs JOIN documents ON documents.id = refs.from_doc
           WHERE refs.to_doc = ?1 AND documents.deleted_at IS NULL AND (
               ?2 IS NULL OR documents.updated_at < ?2 OR (documents.updated_at = ?2 AND documents.id < ?3)
           )
           GROUP BY documents.id
           ORDER BY documents.updated_at DESC, documents.id DESC LIMIT ?4`).all(
            id, cursor?.updatedAt ?? null, cursor?.id ?? null, limit + 1,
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
        return {
            backlinks: selected,
            nextCursor: hasMore && last ? { updatedAt: last.updatedAt, id: last.id, line: last.paragraph } : null,
            total: cursor === undefined ? countLinkingNotes(this.database, id) : null,
        };
    }

    // Prefix matches on the title index, at most 20 notes.
    suggestTitles(query: string, limit = SUGGEST_TITLES_LIMIT): { id: string; title: string }[] {
        return suggestTitles(this.database, query, Math.max(1, Math.min(SUGGEST_TITLES_LIMIT, Math.trunc(limit) || SUGGEST_TITLES_LIMIT)));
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
            if (liftIds(note.text).ids.some((item) => item.id === input.blockId)) throw new NotesRefusal("block ID already exists", 409);
            const record = this.database.query<{ rev: number | null }, [string, string]>(
                "SELECT rev FROM block_ids WHERE doc = ? AND id = ? AND kind = 'deleted'",
            ).get(input.id, input.blockId);
            if (!record || record.rev === null || record.rev < 2) throw new NotesRefusal("deleted block not found", 404);
            const historical = rebuildNoteRevision(this.database, note, record.rev - 1);
            const block = blocks(historical).find((item) => item.id === input.blockId);
            if (!block) throw new Error("deleted block not found in revision");
            const text = restoreText(historical, note.text, block);
            const now = input.now ?? Date.now();
            const rev = writeRevision(this.database, note, text, noteBytes(text), note.headRev, input.author, "restore", now);
            syncImageLinks(this.database, note.id, text, now);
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
        | { status: "deleted"; note: Pick<NoteDocument, "id" | "title" | "headRev">; blockId: string; rev: number | null }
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
            if (row?.kind === "deleted") return { status: "deleted", note, blockId: current, rev: row.rev };
            if (row?.kind !== "alias" || row.target === null) break;
            current = row.target;
        }
        return { status: "unresolved", reason: "missing" };
    }

    // The notes sharing a title, at most `limit`, each with its folder path so a reader can tell them apart.
    titleMatches(title: string, limit: number): { notes: { id: string; title: string; folder: string }[]; more: boolean } {
        const found: { id: string }[] = [];
        const candidates = titleCandidates(this.database, title);
        try {
            for (const candidate of candidates) {
                if (found.length > limit) break;
                found.push(candidate);
            }
        } finally {
            candidates.return(undefined);
        }
        const folderOf = this.database.query<{ folder: string }, [string]>("SELECT folder FROM note_membership WHERE doc = ?");
        const notes = found.slice(0, limit).map((candidate) => {
            const member = folderOf.get(candidate.id);
            const path = member ? folderPath(this.database, member.folder).map((step) => step.title).join(" / ") : "";
            return { id: candidate.id, title: requireNote(this.database, candidate.id).title, folder: path };
        });
        return { notes, more: found.length > limit };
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

    linkedImage(id: string, path: string): ImageItem | undefined {
        requireNote(this.database, id);
        return this.database.query<ImageItem, [string, string]>(
            `SELECT i.id, i.hash, i.mime, i.size FROM links l
             JOIN image_items i ON i.doc = l.doc AND i.id = l.item
             WHERE l.doc = ? AND l.path = ? AND l.unlinked_at IS NULL`,
        ).get(id, path) ?? undefined;
    }

    imageItemForHash(id: string, hash: string): AttachedItem | undefined {
        requireNote(this.database, id);
        return imageItemForHash(this.database, id, hash);
    }

    attachImage(input: { id: string; item: AttachedItem; reused: boolean; ext: string; now?: number }): string {
        const attach = this.database.transaction(() => {
            requireNote(this.database, input.id);
            return attachImage(this.database, { doc: input.id, item: input.item, reused: input.reused, ext: input.ext, now: input.now ?? Date.now() });
        });
        return attach.immediate();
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

    // Links that resolved to the note move to the new title in the same transaction, one revision per rewritten note.
    rename(id: string, title: string, now = Date.now(), author = "rename"): NoteDocument | undefined {
        const rename = this.database.transaction(() => {
            const previous = this.read(id);
            const result = this.database.query<NoteDocument, [string, number, string]>(
                `UPDATE documents SET title = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL
                 RETURNING id, title, kind, head_rev AS headRev, text, bytes,
                           created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt`,
            ).get(title, now, id) ?? undefined;
            if (!result || !previous || previous.title === title) return result;
            const sources = linkingSources(this.database, id);
            indexTitle(this.database, id, title);
            for (const [sourceId, ordinals] of sources) {
                const source = requireNote(this.database, sourceId);
                const text = retitleLinks(source.text, ordinals, previous.title, title);
                if (text === source.text) continue;
                writeRevision(this.database, source, text, noteBytes(text), source.headRev, author, "patch", now);
            }
            // Lines and ordinals do not move, and the links still resolve to this note, so only the stored key changes.
            this.database.query(
                `UPDATE ref_targets SET target_title = ? WHERE target_title = ?
                 AND id IN (SELECT source_ref FROM refs WHERE to_doc = ?)`,
            ).run(titleKey(title), titleKey(previous.title), id);
            refreshTitle(this.database, previous.title);
            refreshTitle(this.database, title);
            pruneDeletedIds(this.database);
            return this.read(id);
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

    trash(kind: TrashKind, id: string, root: string): string[] {
        return this.database.transaction(() => trashItem(this.database, root, kind, id, note => void this.delete(note))).immediate();
    }

    library(input: Record<string,unknown>) {
        return libraryRequest(this.database,input);
    }

    discover(input: Record<string, unknown>) {
        return discoveryQuery(this.database, input);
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
