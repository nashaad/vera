import { noteChanges, refineNoteChanges, splitsTextPair } from "../changes.ts";
import { merge3 } from "../core/merge3.ts";
import type { NoteConflict, NoteTextChange } from "../types.ts";
import { ConflictBuffer, type LiveConflict, UntrackedConflictError } from "./conflict-buffer.ts";
import { placeConflict } from "./conflict-placement.ts";
import { mapConflictRange, sourceChangeSet } from "./source-change-set.ts";

export interface ConflictSaveSnapshot {
    readonly text: string;
    readonly conflicts: readonly LiveConflict[];
}

interface SavedRegion {
    readonly from: number;
    readonly to: number;
    readonly conflict: LiveConflict;
}

export function prepareConflictSave(
    sent: string,
    saved: string,
    current: string,
    snapshot: ConflictSaveSnapshot,
    rows: readonly NoteConflict[],
    insertion?: NoteTextChange,
): { text: string; conflicts: readonly LiveConflict[] } {
    const prior = new ConflictBuffer();
    prior.replace(snapshot.conflicts);
    if (prior.project(snapshot.text) !== sent) throw new UntrackedConflictError();

    const changes = noteChanges(sent, saved);
    const mapped = sourceChangeSet(changes, sent.length);
    const regions: SavedRegion[] = [];
    let shift = 0;
    for (const conflict of snapshot.conflicts) {
        const from = conflict.from + shift;
        const length = conflict.mineInDocument === false ? conflict.to - conflict.from : conflict.kept.length;
        const to = from + length;
        shift += length - (conflict.to - conflict.from);
        for (const change of changes) {
            if ((change.from < from && change.to > from) || (change.from < to && change.to > to)) {
                throw new UntrackedConflictError();
            }
        }
        const { from: nextFrom, to: nextTo } = mapConflictRange(mapped, { from, to });
        if (nextTo < nextFrom || (nextFrom === nextTo && to > from)) throw new UntrackedConflictError();
        regions.push({ from: nextFrom, to: nextTo, conflict: { ...conflict, kept: saved.slice(nextFrom, nextTo) } });
    }
    for (const row of rows) {
        const place = placeConflict(row, saved, saved);
        if (place === undefined || place.touched) throw new UntrackedConflictError();
        const kept = saved.slice(place.from, place.to);
        const mine = withEnding(row.mine, kept, place.to === saved.length, snapshot.text);
        regions.push({
            from: place.from, to: place.to,
            conflict: { id: row.id, from: place.from, to: place.to, mine, kept, blockId: row.blockId ?? null, mineInDocument: true },
        });
    }
    regions.sort((left, right) => left.from - right.from);
    for (let index = 1; index < regions.length; index++) {
        if (overlap(regions[index - 1]!, regions[index]!)) throw new UntrackedConflictError();
    }

    let visible = "";
    let position = 0;
    const conflicts: LiveConflict[] = [];
    for (const region of regions) {
        visible += saved.slice(position, region.from);
        const from = visible.length;
        visible += region.conflict.mineInDocument === false ? region.conflict.kept : region.conflict.mine;
        conflicts.push({ ...region.conflict, from, to: visible.length });
        position = region.to;
    }
    visible += saved.slice(position);
    const result = merge3(snapshot.text, current, visible);
    if (!result.ok) throw new UntrackedConflictError();

    const tracked = new ConflictBuffer();
    let text = result.text;
    const rebased = rebaseInsertion(snapshot.text, current, visible, insertion);
    if (rebased !== undefined) {
        text = visible.slice(0, rebased.from) + rebased.insert + visible.slice(rebased.from);
        const checked = merge3(visible, text, visible);
        if (!checked.ok || checked.conflicts.length > 0 || checked.text !== text) throw new UntrackedConflictError();
        tracked.replace(conflicts.map(conflict => {
            if (rebased.from <= conflict.from) {
                return { ...conflict, from: conflict.from + rebased.insert.length, to: conflict.to + rebased.insert.length };
            }
            if (rebased.from < conflict.to) return { ...conflict, to: conflict.to + rebased.insert.length };
            return conflict;
        }));
    } else {
        if (result.conflicts.length > 0) throw new UntrackedConflictError();
        tracked.replace(conflicts);
        tracked.map(noteChanges(visible, text), visible);
        if (tracked.isPaused()) throw new UntrackedConflictError();
    }
    const next = tracked.list(text);
    const nextIds = new Set(next.map(conflict => conflict.id));
    for (const conflict of conflicts) {
        if (conflict.mineInDocument !== false && !nextIds.has(conflict.id)) throw new UntrackedConflictError();
    }
    return { text, conflicts: next };
}

function rebaseInsertion(base: string, current: string, visible: string, insertion: NoteTextChange | undefined): NoteTextChange | undefined {
    if (insertion === undefined || insertion.from !== insertion.to || insertion.insert.length === 0
        || insertion.from < 0 || insertion.from > base.length || splitsTextPair(base, insertion.from)
        || current !== base.slice(0, insertion.from) + insertion.insert + base.slice(insertion.from)) return undefined;
    let shift = 0;
    for (const change of refineNoteChanges(base, noteChanges(base, visible))) {
        if (insertion.from > change.from && insertion.from < change.to) return undefined;
        if (change.to <= insertion.from) shift += change.insert.length - (change.to - change.from);
    }
    const from = insertion.from + shift;
    if (splitsTextPair(visible, from)) return undefined;
    return { from, to: from, insert: insertion.insert };
}

function overlap(left: SavedRegion, right: SavedRegion): boolean {
    if (left.from === left.to) return left.from >= right.from && left.from <= right.to;
    if (right.from === right.to) return right.from >= left.from && right.from <= left.to;
    return left.from < right.to && right.from < left.to;
}

function withEnding(mine: string, kept: string, atEnd: boolean, source: string): string {
    if (mine.length === 0 || mine.endsWith("\n")) return mine;
    if (atEnd) {
        if (source.endsWith("\r\n")) return mine + "\r\n";
        if (source.endsWith("\n")) return mine + "\n";
    } else if (kept.endsWith("\r\n")) return mine + "\r\n";
    else if (kept.endsWith("\n")) return mine + "\n";
    else if (kept.length === 0) {
        const crlf = source.includes("\r\n");
        if (crlf && source.replace(/\r\n/g, "").includes("\n")) throw new UntrackedConflictError();
        return mine + (crlf ? "\r\n" : "\n");
    }
    return mine;
}
