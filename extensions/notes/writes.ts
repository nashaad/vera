import type { Database } from "bun:sqlite";
import { noteChanges } from "./changes.ts";
import { NotesRefusal } from "./store/refusal.ts";
import { updateConflicts, validateConflictUpdates } from "./conflict-updates.ts";
import { syncImageLinks } from "./image-links.ts";
import { merge3 } from "./core/merge3.ts";
import type { MergeConflict, MergeFailure } from "./core/merge3.ts";
import { applyAnchoredPatch } from "./core/patch.ts";
import { createReversePatch } from "./core/revs.ts";
import { recordNoteIds, recordRestoredNoteIds } from "./id-records.ts";
import { noteBytes } from "./limits.ts";
import { readNote } from "./queries.ts";
import { rebuildNoteRevision, SNAPSHOT_INTERVAL } from "./revisions.ts";
import { blockIdsChanged, brokenLinks, indexSource, pruneDeletedIds, refreshTitle } from "./store/refs.ts";
import type {
    NoteConflict,
    NoteDocument,
    NoteRevision,
    PatchNoteInput,
    PatchNoteResult,
    RestoreNoteInput,
    RestoreNoteResult,
    SaveNoteInput,
    SaveNoteResult,
} from "./types.ts";

export class InvalidBaseRevisionError extends NotesRefusal {
    readonly code = "invalid_base_revision";

    constructor() {
        super("invalid base revision", 409);
        this.name = "InvalidBaseRevisionError";
    }
}

export class NoteNotFoundError extends NotesRefusal {
    readonly code = "note_not_found";

    constructor() {
        super("note not found", 404);
        this.name = "NoteNotFoundError";
    }
}

export class InvalidNoteMergeError extends Error {
    readonly code = "invalid_merge";

    constructor(readonly failures: ReadonlyArray<MergeFailure["failures"][number]>) {
        super("note merge failed validation");
        this.name = "InvalidNoteMergeError";
    }
}

export function saveNote(database: Database, input: SaveNoteInput): SaveNoteResult {
    noteBytes(input.text);
    const conflictUpdates = input.conflictUpdates === undefined ? undefined : validateConflictUpdates(input.conflictUpdates);
    const save = database.transaction(() => {
        const note = requireNote(database, input.id);
        if (!Number.isSafeInteger(input.baseRev) || input.baseRev < 1 || input.baseRev > note.headRev) {
            throw new InvalidBaseRevisionError();
        }
        const now = input.now ?? Date.now();
        const merged = input.baseRev !== note.headRev;
        const base = merged ? rebuildNoteRevision(database, note, input.baseRev) : note.text;
        const result = merge3(base, input.text, note.text);
        if (!result.ok) throw new InvalidNoteMergeError(result.failures);
        const bytes = noteBytes(result.text);
        const rev = result.text === note.text
            ? note.headRev
            : writeRevision(database, note, result.text, bytes, input.baseRev, input.author, merged ? "merge" : "save", now);
        syncImageLinks(database, input.id, result.text, now);
        recordNoteIds(database, input.id, rev, result.text, result.ids);
        indexSource(database, input.id, result.text);
        if ((blockIdsChanged(note.text, result.text) || result.ids.aliases.length) && duplicatedTitle(database, note.title)) refreshTitle(database, note.title);
        const broken = brokenLinks(database, input.id, result.ids.deletedIds);
        pruneDeletedIds(database);
        const headAuthor = result.conflicts.length === 0 ? null : database.query<{ author: string }, [string, number]>(
            "SELECT author FROM revisions WHERE doc = ? AND rev = ?",
        ).get(note.id, note.headRev)?.author ?? null;
        const savedConflicts = result.conflicts.map((conflict) => insertConflict(database, input.id, rev, conflict, input.author, headAuthor, now));
        const rejected = conflictUpdates === undefined ? [] : updateConflicts(database, note, result.text, rev, conflictUpdates);
        return {
            rev,
            merged,
            rejected_conflict_updates: rejected,
            patch: result.text === input.text ? null : noteChanges(input.text, result.text),
            conflicts: savedConflicts,
            ids: result.ids,
            broken_links: broken.links,
            broken_links_total: broken.total,
        };
    });
    return save.immediate();
}

export function patchNote(database: Database, input: PatchNoteInput): PatchNoteResult {
    const patch = database.transaction(() => {
        const note = requireNote(database, input.id);
        if (!Number.isSafeInteger(input.baseRev) || input.baseRev < 1 || input.baseRev > note.headRev) {
            throw new InvalidBaseRevisionError();
        }
        const now = input.now ?? Date.now();
        const base = input.baseRev === note.headRev
            ? note.text
            : rebuildNoteRevision(database, note, input.baseRev);
        const result = applyAnchoredPatch(base, note.text, input.ops, note.headRev);
        if (!result.ok) return result;
        const bytes = noteBytes(result.text);
        const rev = result.text === note.text
            ? note.headRev
            : writeRevision(database, note, result.text, bytes, input.baseRev, input.author, "patch", now);
        syncImageLinks(database, input.id, result.text, now);
        recordNoteIds(database, input.id, rev, result.text, {
            aliases: result.aliases, deletedIds: result.deleted_ids,
        });
        indexSource(database, input.id, result.text);
        if ((blockIdsChanged(note.text, result.text) || result.aliases.length)
            && duplicatedTitle(database, note.title)) refreshTitle(database, note.title);
        const broken = brokenLinks(database, input.id, result.deleted_ids);
        pruneDeletedIds(database);
        return { ...result, rev, broken_links: broken.links, broken_links_total: broken.total };
    });
    return patch.immediate();
}

export function restoreNote(database: Database, input: RestoreNoteInput): RestoreNoteResult {
    const restore = database.transaction(() => {
        const note = requireNote(database, input.id);
        if (database.query("SELECT 1 FROM conflicts WHERE doc = ? AND state = 'open' LIMIT 1").get(note.id)) {
            throw new NotesRefusal("Resolve open conflicts before restoring this note.", 409);
        }
        const text = rebuildNoteRevision(database, note, input.rev);
        const rev = writeRevision(
            database, note, text, noteBytes(text), note.headRev, input.author, "restore", input.now ?? Date.now(),
        );
        syncImageLinks(database, input.id, text, input.now ?? Date.now());
        recordRestoredNoteIds(database, input.id, rev, note.text, text);
        indexSource(database, input.id, text);
        if (blockIdsChanged(note.text, text) && duplicatedTitle(database, note.title)) refreshTitle(database, note.title);
        pruneDeletedIds(database);
        return { rev };
    });
    return restore.immediate();
}

export function duplicatedTitle(database: Database, title: string): boolean {
    return database.query<{ found: number }, [string]>(
        "SELECT 1 AS found FROM note_titles WHERE title_key = ? LIMIT 1 OFFSET 1",
    ).get(title.normalize("NFC").toLowerCase()) !== null;
}

export function requireNote(database: Database, id: string): NoteDocument {
    const note = readNote(database, id, false);
    if (note === undefined) throw new NoteNotFoundError();
    return note;
}

export function writeRevision(
    database: Database,
    note: NoteDocument,
    text: string,
    bytes: number,
    baseRev: number,
    author: string,
    kind: Extract<NoteRevision["kind"], "save" | "merge" | "patch" | "restore">,
    now: number,
): number {
    const rev = note.headRev + 1;
    if (!Number.isSafeInteger(rev)) throw new NotesRefusal("note revision limit reached", 409);
    const reversePatch = createReversePatch(note.text, text);
    const snapshot = rev % SNAPSHOT_INTERVAL === 0 ? text : null;
    database.query<null, [string, number, number, number, string]>(
        "UPDATE documents SET text = ?, bytes = ?, head_rev = ?, updated_at = ? WHERE id = ?",
    ).run(text, bytes, rev, now, note.id);
    database.query<null, [string, number, number, string, string, string, string | null, number]>(
        `INSERT INTO revisions (doc, rev, base_rev, author, kind, reverse_patch, snapshot, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(note.id, rev, baseRev, author, kind, reversePatch, snapshot, now);
    return rev;
}

function insertConflict(
    database: Database,
    id: string,
    rev: number,
    conflict: MergeConflict,
    author: string,
    keptAuthor: string | null,
    now: number,
): NoteConflict {
    return database.query<NoteConflict, [string, number, string, string, string, string | null, string, string | null, number, number, string | null]>(
        `INSERT INTO conflicts (doc, rev, kept, base, mine, suggested, author, kept_author, state, created_at, at, block_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)
         RETURNING id, doc, rev, at, block_id AS blockId, kept, base, mine, suggested, author, kept_author AS keptAuthor, state, created_at AS createdAt`,
    ).get(id, rev, conflict.kept, conflict.base, conflict.mine, conflict.suggested, author, keptAuthor, now, conflict.at, conflict.id)!;
}
