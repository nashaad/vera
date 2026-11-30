import type { Database } from "bun:sqlite";
import { NotesRefusal } from "./store/refusal.ts";
import { conflictLines, locateConflict } from "./conflict-anchor.ts";
import { merge3 } from "./core/merge3.ts";
import { rebuildNoteRevision } from "./revisions.ts";
import type { NoteConflict, NoteConflictUpdate, NoteDocument } from "./types.ts";

export function validateConflictUpdates(value: unknown): readonly NoteConflictUpdate[] {
    if (!Array.isArray(value)) throw new NotesRefusal("invalid conflict_updates", 400);
    const ids = new Set<number>();
    let bytes = 0;
    const result: NoteConflictUpdate[] = [];
    for (const item of value) {
        if (item === null || typeof item !== "object" || Array.isArray(item)) throw new NotesRefusal("invalid conflict_updates", 400);
        const { id, mine, foldIds, deferMine } = item as Record<string, unknown>;
        if (typeof mine !== "string" || (foldIds !== undefined && !Array.isArray(foldIds)) ||
            (deferMine !== undefined && typeof deferMine !== "boolean") ||
            (deferMine === true && (!Array.isArray(foldIds) || foldIds.length === 0))) throw new NotesRefusal("invalid conflict_updates", 400);
        for (const candidate of [id, ...(foldIds ?? [])]) {
            if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate <= 0 || ids.has(candidate)) throw new NotesRefusal("invalid conflict_updates", 400);
            ids.add(candidate);
            if (ids.size > 50) throw new NotesRefusal("too many conflict rows", 413);
        }
        bytes += Buffer.byteLength(mine, "utf8");
        if (bytes > 1024 * 1024) throw new NotesRefusal("conflict_updates too large", 413);
        result.push({ id: id as number, mine, foldIds: foldIds as number[] | undefined, deferMine: deferMine as boolean | undefined });
    }
    return result;
}

export function updateConflicts(database: Database, note: NoteDocument, text: string, rev: number, updates: readonly NoteConflictUpdate[]): number[] {
    const read = database.query<NoteConflict, [number, string]>(
        `SELECT id, doc, rev, at, block_id AS blockId, kept, base, mine, suggested, author, kept_author AS keptAuthor, state, created_at AS createdAt
         FROM conflicts WHERE id = ? AND doc = ? AND state = 'open' AND folded_into IS NULL`,
    );
    const current = conflictLines(text);
    const rejected: number[] = [];
    for (const update of updates) {
        const members: { row: NoteConflict; location: NonNullable<ReturnType<typeof locateConflict>> }[] = [];
        const primaryRow = read.get(update.id, note.id);
        if (!primaryRow) {
            rejected.push(update.id);
            continue;
        }
        const fold = (update.foldIds?.length ?? 0) > 0;
        for (const id of [update.id, ...(update.foldIds ?? [])]) {
            const row = id === update.id ? primaryRow : read.get(id, note.id);
            if (!row) break;
            const original = rebuildNoteRevision(database, note, row.rev);
            const head = locateConflict(row, original, note.text);
            const location = locateConflict(row, original, text);
            if (!head || !location || head.touched || location.touched ||
                (head.count > 0 && head.currentText !== conflictLines(row.kept).join("\n")) ||
                (location.count > 0 && location.currentText !== conflictLines(row.kept).join("\n"))) break;
            members.push({ row, location });
        }
        if (members.length !== 1 + (update.foldIds?.length ?? 0)) {
            if (!update.deferMine) database.query("UPDATE conflicts SET mine = ? WHERE id = ?").run(update.mine, update.id);
            if (fold) rejected.push(update.id);
            continue;
        }
        const primary = members[0]!;
        members.sort((a, b) => a.location.index - b.location.index);
        let overlapping = false;
        for (let i = 1; i < members.length; i++) {
            const previous = members[i - 1]!.location;
            const next = members[i]!.location;
            if (next.index < previous.index + previous.count || next.index === previous.index) overlapping = true;
        }
        if (overlapping) {
            if (!update.deferMine) database.query("UPDATE conflicts SET mine = ? WHERE id = ?").run(update.mine, update.id);
            rejected.push(update.id);
            continue;
        }
        const start = members[0]!.location.index;
        const last = members[members.length - 1]!.location;
        const end = last.index + last.count;
        const kept = current.slice(start, end).join("\n");
        const baseParts: string[] = [];
        const draftParts: string[] = [];
        let draftBytes = 0;
        const appendDraft = (lines: readonly string[]): boolean => {
            for (const line of lines) {
                draftBytes += Buffer.byteLength(line, "utf8") + (draftParts.length > 0 ? 1 : 0);
                if (draftBytes > 1024 * 1024) return false;
                draftParts.push(line);
            }
            return true;
        };
        let cursor = start;
        let tooLarge = false;
        for (const member of members) {
            const between = current.slice(cursor, member.location.index);
            for (const line of between) baseParts.push(line);
            for (const line of conflictLines(member.row.base)) baseParts.push(line);
            if (update.deferMine && (!appendDraft(between) || !appendDraft(conflictLines(member.row.mine)))) {
                tooLarge = true;
                break;
            }
            cursor = member.location.index + member.location.count;
        }
        if (tooLarge || (update.deferMine && !appendDraft(current.slice(cursor, end)))) {
            rejected.push(update.id);
            continue;
        }
        for (const line of current.slice(cursor, end)) baseParts.push(line);
        const base = baseParts.join("\n");
        const mine = update.deferMine ? draftParts.join("\n") : update.mine;
        let suggested: string | null = null;
        try {
            const result = merge3(base, mine, kept);
            if (result.ok) {
                if (result.conflicts.length === 0) suggested = result.text;
                else if (result.conflicts.length === 1 && result.conflicts[0]!.suggested !== null) {
                    const conflict = result.conflicts[0]!;
                    const lines = conflictLines(result.text);
                    lines.splice(conflict.at, conflictLines(conflict.kept).length, ...conflictLines(conflict.suggested!));
                    suggested = lines.join("\n");
                }
            }
        } catch { suggested = null; }
        database.query("UPDATE conflicts SET rev = ?, at = ?, kept = ?, base = ?, mine = ?, suggested = ?, block_id = ? WHERE id = ?")
            .run(rev, start, kept, base, mine, suggested, members.length > 1 ? null : primary.row.blockId ?? null, update.id);
        for (const member of members) {
            if (member.row.id === update.id) continue;
            database.query("UPDATE conflicts SET folded_into = ? WHERE folded_into = ?").run(update.id, member.row.id);
            database.query("UPDATE conflicts SET state = 'folded', folded_into = ? WHERE id = ?").run(update.id, member.row.id);
        }
    }
    return rejected;
}
