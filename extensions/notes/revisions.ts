import type { Database } from "bun:sqlite";
import { rebuildRevision } from "./core/revs.ts";
import { NotesRefusal } from "./store/refusal.ts";
import type { ReverseRevision, RevisionSource } from "./core/revs.ts";
import type { NoteDocument } from "./types.ts";

export const SNAPSHOT_INTERVAL = 50;

export function rebuildNoteRevision(database: Database, note: NoteDocument, targetRev: number): string {
    if (!Number.isSafeInteger(targetRev) || targetRev < 1 || targetRev > note.headRev) {
        throw new NotesRefusal("invalid note revision", Number.isSafeInteger(targetRev) && targetRev > 0 ? 404 : 400);
    }
    if (targetRev === note.headRev) return note.text;

    const snapshot = database.query<RevisionSource, [string, number, number]>(
        `SELECT rev, snapshot AS text FROM revisions
         WHERE doc = ? AND rev >= ? AND rev < ? AND snapshot IS NOT NULL
         ORDER BY rev ASC LIMIT 1`,
    ).get(note.id, targetRev, note.headRev);
    const source = snapshot ?? { rev: note.headRev, text: note.text };
    if (source.rev - targetRev >= SNAPSHOT_INTERVAL) {
        throw new Error("missing note revision snapshot");
    }
    const revisions = database.query<ReverseRevision, [string, number, number]>(
        `SELECT rev, reverse_patch AS reversePatch FROM revisions
         WHERE doc = ? AND rev <= ? AND rev > ? ORDER BY rev DESC`,
    ).iterate(note.id, source.rev, targetRev);
    return rebuildRevision(source, targetRev, revisions);
}
