import type { Database } from "bun:sqlite";
import { noteChanges } from "./changes.ts";
import { merge3 } from "./core/merge3.ts";
import type { MergeConflict } from "./core/merge3.ts";
import type { ReparseFailure } from "./core/parse.ts";
import { createReversePatch } from "./core/revs.ts";
import { noteBytes } from "./limits.ts";
import { readNote } from "./queries.ts";
import { rebuildNoteRevision, SNAPSHOT_INTERVAL } from "./revisions.ts";
import type {
    NoteConflict,
    NoteDocument,
    NoteRevision,
    RestoreNoteInput,
    RestoreNoteResult,
    SaveNoteInput,
    SaveNoteResult,
} from "./types.ts";

export class InvalidBaseRevisionError extends Error {
    readonly code = "invalid_base_revision";

    constructor() {
        super("invalid base revision");
        this.name = "InvalidBaseRevisionError";
    }
}

export class NoteNotFoundError extends Error {
    readonly code = "note_not_found";

    constructor() {
        super("note not found");
        this.name = "NoteNotFoundError";
    }
}

export class InvalidNoteMergeError extends Error {
    readonly code = "invalid_merge";

    constructor(readonly failures: readonly ReparseFailure[]) {
        super("note merge failed validation");
        this.name = "InvalidNoteMergeError";
    }
}

export function saveNote(database: Database, input: SaveNoteInput): SaveNoteResult {
    noteBytes(input.text);
    const save = database.transaction(() => {
        const note = requireNote(database, input.id);
        if (!Number.isSafeInteger(input.baseRev) || input.baseRev < 1 || input.baseRev > note.headRev) {
            throw new InvalidBaseRevisionError();
        }
        const now = input.now ?? Date.now();
        const merged = input.baseRev !== note.headRev;
        let text = input.text;
        let conflicts: readonly MergeConflict[] = [];
        if (merged) {
            const base = rebuildNoteRevision(database, note, input.baseRev);
            const result = merge3(base, input.text, note.text);
            if (!result.ok) throw new InvalidNoteMergeError(result.failures);
            text = result.text;
            conflicts = result.conflicts;
        }
        const bytes = noteBytes(text);
        const rev = text === note.text
            ? note.headRev
            : writeRevision(database, note, text, bytes, input.baseRev, input.author, merged ? "merge" : "save", now);
        const savedConflicts = conflicts.map((conflict) => insertConflict(database, input.id, rev, conflict, input.author, now));
        return {
            rev,
            merged,
            patch: text === input.text ? null : noteChanges(input.text, text),
            conflicts: savedConflicts,
        };
    });
    return save.immediate();
}

export function restoreNote(database: Database, input: RestoreNoteInput): RestoreNoteResult {
    const restore = database.transaction(() => {
        const note = requireNote(database, input.id);
        const text = rebuildNoteRevision(database, note, input.rev);
        const rev = writeRevision(
            database, note, text, noteBytes(text), note.headRev, input.author, "restore", input.now ?? Date.now(),
        );
        return { rev };
    });
    return restore.immediate();
}

export function requireNote(database: Database, id: string): NoteDocument {
    const note = readNote(database, id, false);
    if (note === undefined) throw new NoteNotFoundError();
    return note;
}

function writeRevision(
    database: Database,
    note: NoteDocument,
    text: string,
    bytes: number,
    baseRev: number,
    author: string,
    kind: Extract<NoteRevision["kind"], "save" | "merge" | "restore">,
    now: number,
): number {
    const rev = note.headRev + 1;
    if (!Number.isSafeInteger(rev)) throw new Error("note revision limit reached");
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
    now: number,
): NoteConflict {
    return database.query<NoteConflict, [string, number, string, string, string, string | null, string, number]>(
        `INSERT INTO conflicts (doc, rev, kept, base, mine, suggested, author, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
         RETURNING id, doc, rev, kept, base, mine, suggested, author, state, created_at AS createdAt`,
    ).get(id, rev, conflict.kept, conflict.base, conflict.mine, conflict.suggested, author, now)!;
}
