import type { Database } from "bun:sqlite";
import { conflictLines, locateConflict } from "./conflict-anchor.ts";
import { merge3 } from "./core/merge3.ts";
import { rebuildNoteRevision } from "./revisions.ts";
import type { NoteConflict, NoteConflictUpdate, NoteDocument } from "./types.ts";

export function validateConflictUpdates(value: unknown): readonly NoteConflictUpdate[] {
    if (!Array.isArray(value)) throw new Error("invalid conflict_updates");
    const ids = new Set<number>();
    let bytes = 0;
    const result: NoteConflictUpdate[] = [];
    for (const item of value) {
        if (item === null || typeof item !== "object" || Array.isArray(item)) throw new Error("invalid conflict_updates");
        const { id, mine, foldIds } = item as Record<string, unknown>;
        if (typeof mine !== "string" || (foldIds !== undefined && !Array.isArray(foldIds))) throw new Error("invalid conflict_updates");
        for (const candidate of [id, ...(foldIds ?? [])]) {
            if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate <= 0 || ids.has(candidate)) throw new Error("invalid conflict_updates");
            ids.add(candidate);
            if (ids.size > 50) throw new Error("too many conflict rows");
        }
        bytes += Buffer.byteLength(mine, "utf8");
        if (bytes > 1024 * 1024) throw new Error("conflict_updates too large");
        result.push({ id: id as number, mine, foldIds: foldIds as number[] | undefined });
    }
    return result;
}

export function updateConflicts(database: Database, note: NoteDocument, text: string, rev: number, updates: readonly NoteConflictUpdate[]): void {
    const read = database.query<NoteConflict, [number, string]>(
        `SELECT id, doc, rev, at, block_id AS blockId, kept, base, mine, suggested, author, state, created_at AS createdAt
         FROM conflicts WHERE id = ? AND doc = ? AND state = 'open' AND folded_into IS NULL`,
    );
    const current = conflictLines(text);
    for (const update of updates) {
        const members = [update.id, ...(update.foldIds ?? [])].map((id) => {
            const row = read.get(id, note.id);
            if (!row) throw new Error("open conflict not found for note");
            const original = rebuildNoteRevision(database, note, row.rev);
            const head = locateConflict(row, original, note.text);
            const location = locateConflict(row, original, text);
            if (!head || !location || head.touched || location.touched ||
                (head.count > 0 && head.currentText !== conflictLines(row.kept).join("\n")) ||
                (location.count > 0 && location.currentText !== conflictLines(row.kept).join("\n"))) throw new Error("conflict anchor changed or unanchored");
            return { row, location };
        });
        const primary = members[0]!;
        members.sort((a, b) => a.location.index - b.location.index);
        for (let i = 1; i < members.length; i++) {
            const previous = members[i - 1]!.location;
            const next = members[i]!.location;
            if (next.index < previous.index + previous.count || next.index === previous.index) throw new Error("invalid conflict fold order");
        }
        const start = members[0]!.location.index;
        const last = members[members.length - 1]!.location;
        const end = last.index + last.count;
        const kept = current.slice(start, end).join("\n");
        const baseParts: string[] = [];
        let cursor = start;
        for (const member of members) {
            baseParts.push(...current.slice(cursor, member.location.index), ...conflictLines(member.row.base));
            cursor = member.location.index + member.location.count;
        }
        baseParts.push(...current.slice(cursor, end));
        const base = baseParts.join("\n");
        let suggested: string | null = null;
        try {
            const result = merge3(base, update.mine, kept);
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
            .run(rev, start, kept, base, update.mine, suggested, members.length > 1 ? null : primary.row.blockId ?? null, update.id);
        for (const member of members) {
            if (member.row.id === update.id) continue;
            database.query("UPDATE conflicts SET folded_into = ? WHERE folded_into = ?").run(update.id, member.row.id);
            database.query("UPDATE conflicts SET state = 'folded', folded_into = ? WHERE id = ?").run(update.id, member.row.id);
        }
    }
}
