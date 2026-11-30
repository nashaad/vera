import type { Database } from "bun:sqlite";
import { applyPatch, formatPatch, parsePatch, reversePatch } from "diff";
import { noteChanges } from "./changes.ts";
import { rebuildNoteRevision } from "./revisions.ts";
import { InvalidBaseRevisionError, requireNote } from "./writes.ts";
import type { NoteLiveChanges, NoteLiveRevision, NoteMark } from "./types.ts";

const REVISION_LIMIT = 50;

interface LiveRevision {
    rev: number;
    author: string;
    reversePatch: string;
}

export function readLiveChanges(database: Database, id: string, from: number): NoteLiveChanges {
    const read = database.transaction(() => {
        const note = requireNote(database, id);
        if (!Number.isSafeInteger(from) || from < 1 || from > note.headRev) throw new InvalidBaseRevisionError();
        const revisions = database.query<NoteLiveRevision, [string, number, number, number]>(
            `SELECT rev, author FROM revisions
             WHERE doc = ? AND rev > ? AND rev <= ? ORDER BY rev DESC LIMIT ?`,
        ).all(id, from, note.headRev, REVISION_LIMIT);
        let mapped: NoteMark[] = [];
        const oldest = revisions.at(-1);
        if (oldest !== undefined) {
            let previous = rebuildNoteRevision(database, note, oldest.rev - 1);
            const sources = database.query<LiveRevision, [string, number, number]>(
                `SELECT rev, author, reverse_patch AS reversePatch FROM revisions
                 WHERE doc = ? AND rev >= ? AND rev <= ? ORDER BY rev ASC`,
            ).iterate(id, oldest.rev, note.headRev);
            let expected = oldest.rev;
            for (const revision of sources) {
                if (revision.rev !== expected++) throw new Error("Incomplete note revision chain");
                const next = applyForwardPatch(previous, revision.reversePatch);
                const changes = noteChanges(previous, next);
                mapped = mapMarks(mapped, changes);
                let delta = 0;
                for (const change of changes) {
                    const start = change.from + delta;
                    if (change.insert.length > 0) mapped.push({ start, end: start + change.insert.length, author: revision.author, rev: revision.rev });
                    delta += change.insert.length - (change.to - change.from);
                }
                previous = next;
            }
            if (expected !== note.headRev + 1 || previous !== note.text) throw new Error("Invalid note revision chain");
        }
        mapped.sort((a, b) => a.start - b.start || a.end - b.end);
        const authors = revisions;
        const lastSnapshot = database.query<{ rev: number }, [string, number]>(
            "SELECT rev FROM revisions WHERE doc = ? AND rev <= ? AND snapshot IS NOT NULL ORDER BY rev DESC LIMIT 1",
        ).get(id, note.headRev)?.rev ?? 1;
        if (from < lastSnapshot) return { rev: note.headRev, text: note.text, revisions: authors, marks: mapped };
        const base = rebuildNoteRevision(database, note, from);
        const patch = noteChanges(base, note.text);
        if (Buffer.byteLength(JSON.stringify(patch), "utf8") > Buffer.byteLength(note.text, "utf8")) {
            return { rev: note.headRev, text: note.text, revisions: authors, marks: mapped };
        }
        return { rev: note.headRev, patch, revisions: authors, marks: mapped };
    });
    return read.deferred();
}

function applyForwardPatch(text: string, source: string): string {
    const parsed = parsePatch(source);
    const patch = parsed[0];
    if (parsed.length !== 1 || patch === undefined || patch.oldFileName !== "note"
        || patch.newFileName !== "note" || formatPatch(patch) !== source) {
        throw new Error("Invalid note revision patch");
    }
    const next = applyPatch(text, reversePatch(patch), { fuzzFactor: 0, autoConvertLineEndings: false });
    if (next === false) throw new Error("Invalid note revision patch");
    return next;
}

function mapMarks(marks: NoteMark[], changes: readonly { from: number; to: number; insert: string }[]): NoteMark[] {
    const result: NoteMark[] = [];
    for (const mark of marks) {
        let position = mark.start;
        let delta = 0;
        for (const change of changes) {
            if (change.to <= position && change.from < position) {
                delta += change.insert.length - (change.to - change.from);
                continue;
            }
            if (change.from >= mark.end) break;
            if (change.from > position) result.push({ ...mark, start: position + delta, end: change.from + delta });
            position = Math.max(position, change.to);
            delta += change.insert.length - (change.to - change.from);
        }
        if (position < mark.end) result.push({ ...mark, start: position + delta, end: mark.end + delta });
    }
    return result;
}
