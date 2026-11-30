import { noteChanges } from "../changes.ts";
import { merge3 } from "../core/merge3.ts";
import type { NoteConflict } from "../types.ts";
import { ConflictBuffer, type LiveConflict, UntrackedConflictError } from "./conflict-buffer.ts";
import { placeConflict } from "./conflict-placement.ts";
import { sourceChangeSet } from "./source-change-set.ts";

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
        const nextFrom = mapped.mapPos(from, -1);
        const association = from === to || sent.slice(to - 1, to) !== "\n" ? 1 : -1;
        const nextTo = mapped.mapPos(to, association);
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
    if (!result.ok || result.conflicts.length > 0) throw new UntrackedConflictError();

    const tracked = new ConflictBuffer();
    tracked.replace(conflicts);
    tracked.map(noteChanges(visible, result.text), visible);
    if (tracked.isPaused()) throw new UntrackedConflictError();
    const next = tracked.list(result.text);
    const nextIds = new Set(next.map(conflict => conflict.id));
    for (const conflict of conflicts) {
        if (conflict.mineInDocument !== false && !nextIds.has(conflict.id)) throw new UntrackedConflictError();
    }
    return { text: result.text, conflicts: next };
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
