import { ChangeSet } from "@codemirror/state";
import { noteChanges } from "../changes.ts";
import { diffHunks, lines, type DiffHunk } from "../core/diff.ts";
import { merge3, type MergeConflict, type MergeSuccess } from "../core/merge3.ts";
import type { NoteTextChange } from "../types.ts";

export interface LiveConflict {
    readonly id: number;
    readonly from: number;
    readonly to: number;
    readonly mine: string;
    readonly kept: string;
    readonly blockId: string | null;
}

interface MappedRange {
    readonly from: number;
    readonly to: number;
}

interface ConflictRegion {
    readonly from: number;
    readonly to: number;
    readonly mine: string;
    readonly kept: string;
    readonly blockId: string | null;
}

export const UNTRACKED_CONFLICT_MESSAGE = "Saving and live updates paused. Copy your draft before reopening this note.";

export class UntrackedConflictError extends Error {
    constructor() {
        super(UNTRACKED_CONFLICT_MESSAGE);
        this.name = "UntrackedConflictError";
    }
}

export class ConflictBuffer {
    private conflicts: readonly LiveConflict[] = [];
    private paused = false;

    isPaused(): boolean {
        return this.paused;
    }

    pause(): void {
        this.paused = true;
    }

    list(text: string): readonly LiveConflict[] {
        if (this.paused) return [];
        return this.conflicts.map((conflict) => ({
            ...conflict,
            mine: text.slice(conflict.from, conflict.to),
        }));
    }

    project(text: string): string {
        if (this.paused) throw new UntrackedConflictError();
        return apply(text, this.conflicts.map((conflict) => ({
            from: conflict.from,
            to: conflict.to,
            insert: conflict.kept,
        })));
    }

    prepare(base: string, mine: string, head: string): { text: string; conflicts: readonly LiveConflict[] } {
        if (this.paused || ambiguousRepeatedEdits(base, mine, head)) throw new UntrackedConflictError();
        const merged = merge(base, mine, head);
        const restored = restoreConflicts(merged, mine);
        let nextId = this.conflicts.reduce((highest, conflict) => Math.max(highest, conflict.id), 0) + 1;
        const fresh: LiveConflict[] = restored.regions.map((region) => ({ ...region, id: nextId++ }));
        if (this.conflicts.length === 0) return { text: restored.text, conflicts: fresh };

        const prior = this.list(mine);
        const visibleRanges = mapRanges(prior, noteChanges(mine, restored.text), mine);
        const projected = this.project(mine);
        let shift = 0;
        const projectedRanges = prior.map((conflict) => {
            const from = conflict.from + shift;
            shift += conflict.kept.length - (conflict.to - conflict.from);
            return { from, to: from + conflict.kept.length };
        });
        const safe = merge(base, projected, head);
        const safeRanges = mapRanges(projectedRanges, noteChanges(projected, safe.text), projected);
        const conflicts: LiveConflict[] = [];
        for (let index = 0; index < prior.length; index++) {
            const old = prior[index]!;
            const range = visibleRanges[index]!;
            const keptRange = safeRanges[index]!;
            const kept = safe.text.slice(keptRange.from, keptRange.to);
            const local = restored.text.slice(range.from, range.to);
            const overlap = fresh.findIndex((item) => rangesOverlap(item, range));
            if (overlap >= 0) {
                const current = fresh[overlap]!;
                if (current.from !== range.from || current.to !== range.to
                    || (old.blockId !== null && current.blockId !== old.blockId)) throw new UntrackedConflictError();
                fresh.splice(overlap, 1);
            }
            if (local !== kept) conflicts.push({ ...old, ...range, mine: local, kept });
        }
        conflicts.push(...fresh);
        conflicts.sort((left, right) => left.from - right.from);
        for (let index = 1; index < conflicts.length; index++) {
            if (rangesOverlap(conflicts[index - 1]!, conflicts[index]!)) throw new UntrackedConflictError();
        }
        return { text: restored.text, conflicts };
    }

    replace(conflicts: readonly LiveConflict[]): void {
        this.conflicts = conflicts;
    }

    map(changes: readonly NoteTextChange[], oldText: string): void {
        if (this.paused || this.conflicts.length === 0 || changes.length === 0) return;
        const ordered = [...this.conflicts].sort((left, right) => left.from - right.from);
        const groups = ordered.map((conflict) => ({
            from: conflict.from,
            to: conflict.to,
            conflicts: [conflict],
        }));
        for (const change of changes) {
            const touching = groups.filter((group) => touches(group.from, group.to, change, oldText));
            if (touching.length === 0) continue;
            const first = touching[0]!;
            const last = touching[touching.length - 1]!;
            if (change.from < first.from || change.to > last.to) {
                this.pause();
                return;
            }
            first.from = Math.min(first.from, change.from);
            first.to = Math.max(first.to, change.to);
            for (const group of touching.slice(1)) {
                first.from = Math.min(first.from, group.from);
                first.to = Math.max(first.to, group.to);
                first.conflicts.push(...group.conflicts);
                groups.splice(groups.indexOf(group), 1);
            }
        }
        groups.sort((left, right) => left.from - right.from);
        const mapped = ChangeSet.of(changes, oldText.length);
        for (let index = 1; index < groups.length;) {
            const previous = groups[index - 1]!;
            const current = groups[index]!;
            const previousFrom = mapped.mapPos(previous.from, -1);
            const previousTo = mapped.mapPos(previous.to, endAssociation(previous.from, previous.to, oldText));
            const currentFrom = mapped.mapPos(current.from, -1);
            const currentTo = mapped.mapPos(current.to, endAssociation(current.from, current.to, oldText));
            if (currentFrom < previousTo || (currentFrom === previousTo && (currentFrom === currentTo || previousFrom === previousTo))) {
                previous.to = Math.max(previous.to, current.to);
                previous.conflicts.push(...current.conflicts);
                groups.splice(index, 1);
            } else {
                index++;
            }
        }
        const next: LiveConflict[] = [];
        for (const group of groups) {
            const relative = group.conflicts.map((conflict) => ({
                from: conflict.from - group.from,
                to: conflict.to - group.from,
                insert: conflict.kept,
            }));
            const kept = apply(oldText.slice(group.from, group.to), relative);
            const from = mapped.mapPos(group.from, -1);
            const to = mapped.mapPos(group.to, endAssociation(group.from, group.to, oldText));
            if (to < from || (to === from && group.to > group.from)) {
                this.pause();
                return;
            }
            next.push({
                id: group.conflicts[0]!.id,
                from,
                to,
                mine: "",
                kept,
                blockId: group.conflicts.length === 1 ? group.conflicts[0]!.blockId : null,
            });
        }
        this.conflicts = next;
    }

    resolve(id: number, choice: "theirs" | "mine", text: string): readonly NoteTextChange[] {
        if (this.paused) return [];
        const conflict = this.conflicts.find((item) => item.id === id);
        if (conflict === undefined) return [];
        this.conflicts = this.conflicts.filter((item) => item.id !== id);
        if (choice === "mine" || text.slice(conflict.from, conflict.to) === conflict.kept) return [];
        return [{ from: conflict.from, to: conflict.to, insert: conflict.kept }];
    }
}

function merge(base: string, mine: string, head: string): MergeSuccess {
    const result = merge3(base, mine, head);
    if (!result.ok) throw new UntrackedConflictError();
    return result;
}

function ambiguousRepeatedEdits(base: string, mine: string, head: string): boolean {
    if (mine === base || head === base || mine === head) return false;
    const source = lines(base);
    const occurrences = new Map<string, number[]>();
    for (let index = 0; index < source.length; index++) {
        const line = source[index]!;
        if (line.trim().length === 0) continue;
        const positions = occurrences.get(line) ?? [];
        positions.push(index);
        occurrences.set(line, positions);
    }
    const local = diffHunks(source, lines(mine));
    const incoming = diffHunks(source, lines(head));
    for (const positions of occurrences.values()) {
        if (positions.length < 2) continue;
        if (positions.some((index) => local.some((hunk) => touchesLine(hunk, index)))
            && positions.some((index) => incoming.some((hunk) => touchesLine(hunk, index)))) return true;
    }
    return false;
}

function touchesLine(hunk: DiffHunk<string>, index: number): boolean {
    if (hunk.start === hunk.end) return hunk.start === index || hunk.start === index + 1;
    return hunk.start <= index && index < hunk.end;
}

function restoreConflicts(merged: MergeSuccess, mine: string): { text: string; regions: readonly ConflictRegion[] } {
    const source = lines(merged.text);
    const offsets = [0];
    for (const line of source) offsets.push(offsets[offsets.length - 1]! + line.length);
    const located = merged.conflicts.map((conflict) => locateConflict(conflict, source, offsets, merged.text, mine));
    located.sort((left, right) => left.from - right.from);
    for (let index = 1; index < located.length; index++) {
        if (rangesOverlap(located[index - 1]!, located[index]!)) throw new UntrackedConflictError();
    }
    const changes = located.map((region) => ({ from: region.from, to: region.to, insert: region.mine }));
    const text = apply(merged.text, changes);
    let shift = 0;
    const regions = located.map((region) => {
        const from = region.from + shift;
        shift += region.mine.length - (region.to - region.from);
        return { ...region, from, to: from + region.mine.length };
    });
    return { text, regions };
}

function locateConflict(
    conflict: MergeConflict,
    source: readonly string[],
    offsets: readonly number[],
    merged: string,
    mine: string,
): ConflictRegion {
    const keptLines = lines(conflict.kept);
    const firstContent = keptLines.findIndex((line) => line.trim().length > 0);
    const start = conflict.at - Math.max(firstContent, 0);
    const end = start + keptLines.length;
    if (!Number.isInteger(conflict.at) || start < 0 || end >= offsets.length) throw new UntrackedConflictError();
    const from = offsets[start]!;
    const to = offsets[end]!;
    const kept = merged.slice(from, to);
    if (kept !== conflict.kept && stripEnding(kept) !== conflict.kept) throw new UntrackedConflictError();
    if (keptLines.length === 0 && source[start] !== undefined && source[start]!.trim().length === 0) {
        throw new UntrackedConflictError();
    }
    let local = conflict.mine;
    if (local.length > 0 && !local.endsWith("\n")) {
        if (to === merged.length) {
            if (mine.endsWith("\r\n")) local += "\r\n";
            else if (mine.endsWith("\n")) local += "\n";
        } else if (kept.endsWith("\r\n")) local += "\r\n";
        else if (kept.endsWith("\n")) local += "\n";
        else if (kept.length === 0) local += documentEnding(mine);
    }
    return { from, to, mine: local, kept, blockId: conflict.id };
}

function documentEnding(text: string): string {
    const crlf = text.includes("\r\n");
    const bare = text.replace(/\r\n/g, "").includes("\n");
    if (crlf && bare) throw new UntrackedConflictError();
    return crlf ? "\r\n" : "\n";
}

function mapRanges(ranges: readonly MappedRange[], changes: readonly NoteTextChange[], text: string): MappedRange[] {
    const mapped = ChangeSet.of(changes, text.length);
    return ranges.map((range) => {
        for (const change of changes) {
            if ((change.from < range.from && change.to > range.from)
                || (change.from < range.to && change.to > range.to)) throw new UntrackedConflictError();
        }
        const from = mapped.mapPos(range.from, -1);
        const to = mapped.mapPos(range.to, endAssociation(range.from, range.to, text));
        if (to < from || (from === to && range.to > range.from)) throw new UntrackedConflictError();
        return { from, to };
    });
}

function rangesOverlap(left: MappedRange, right: MappedRange): boolean {
    if (left.from === left.to) return left.from >= right.from && left.from <= right.to;
    if (right.from === right.to) return right.from >= left.from && right.from <= left.to;
    return left.from < right.to && right.from < left.to;
}

function touches(from: number, to: number, change: NoteTextChange, oldText: string): boolean {
    if (change.from === change.to) {
        return change.from >= from && (change.from < to || (change.from === to && endAssociation(from, to, oldText) === 1));
    }
    if (from === to) return change.from <= from && change.to >= to;
    if (change.from < to && change.to > from) return true;
    return change.to === from && oldText.slice(change.from, change.to).includes("\n");
}

function endAssociation(from: number, to: number, text: string): -1 | 1 {
    return from === to || text[to - 1] !== "\n" ? 1 : -1;
}

function stripEnding(text: string): string {
    return text.replace(/\r?\n$/, "");
}

function apply(text: string, changes: readonly NoteTextChange[]): string {
    let result = text;
    for (let index = changes.length - 1; index >= 0; index--) {
        const change = changes[index]!;
        result = result.slice(0, change.from) + change.insert + result.slice(change.to);
    }
    return result;
}
