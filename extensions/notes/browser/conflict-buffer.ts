import { noteChanges } from "../changes.ts";
import { lines } from "../core/diff.ts";
import { merge3, type MergeConflict, type MergeSuccess } from "../core/merge3.ts";
import type { NoteTextChange } from "../types.ts";
import { mapConflictRange, sourceChangeSet } from "./source-change-set.ts";

export interface LiveConflict {
    readonly id: number;
    readonly from: number;
    readonly to: number;
    readonly mine: string;
    readonly kept: string;
    readonly blockId: string | null;
    readonly foldIds?: readonly number[];
    readonly mineInDocument?: boolean;
}

export interface ConflictText {
    readonly length: number;
    slice(from: number, to: number): string;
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

    list(text: string | ConflictText): readonly LiveConflict[] {
        if (this.paused) return [];
        return this.conflicts.map((conflict) => ({
            ...conflict,
            mine: conflict.mineInDocument === false ? conflict.mine : text.slice(conflict.from, conflict.to),
        }));
    }

    project(text: string): string {
        if (this.paused) throw new UntrackedConflictError();
        return apply(text, this.conflicts.filter(conflict => conflict.mineInDocument !== false).map(conflict => ({
            from: conflict.from, to: conflict.to, insert: conflict.kept,
        })));
    }

    inspect(text: string): { projected: string; conflicts: readonly LiveConflict[] } {
        const conflicts = this.conflicts.map(conflict => ({
            ...conflict,
            mine: conflict.mineInDocument === false ? conflict.mine : text.slice(conflict.from, conflict.to),
        }));
        for (let index = 0; index < conflicts.length; index++) {
            const conflict = conflicts[index]!;
            if (conflict.from < 0 || conflict.to < conflict.from || conflict.to > text.length
                || (index > 0 && rangesOverlap(conflicts[index - 1]!, conflict))) throw new UntrackedConflictError();
        }
        const projected = apply(text, conflicts.filter(conflict => conflict.mineInDocument !== false).map(conflict => ({
            from: conflict.from, to: conflict.to, insert: conflict.kept,
        })));
        return { projected, conflicts };
    }

    recover(conflicts: readonly LiveConflict[]): void {
        this.conflicts = conflicts;
        this.paused = false;
    }

    prepare(base: string, mine: string, head: string): { text: string; conflicts: readonly LiveConflict[] } {
        if (this.paused) throw new UntrackedConflictError();
        if (this.conflicts.length === 0) {
            const restored = restoreConflicts(merge(base, mine, head), mine);
            const conflicts = restored.regions.map((region, index) => ({ ...region, id: index + 1 }));
            return { text: restored.text, conflicts };
        }

        const prior = this.list(mine);
        const projected = this.project(mine);
        let shift = 0;
        const projectedRanges = prior.map((conflict) => {
            const from = conflict.from + shift;
            const length = conflict.mineInDocument === false ? conflict.to - conflict.from : conflict.kept.length;
            shift += length - (conflict.to - conflict.from);
            return { from, to: from + length };
        });
        const safe = merge(base, projected, head);
        const safeChanges = noteChanges(projected, safe.text);
        const stable = rebaseTracked(base, mine, head, projected, projectedRanges, prior, safe.text);
        if (stable !== undefined) return stable;

        const restored = restoreConflicts(merge(base, mine, head), mine);
        let nextId = this.conflicts.reduce((highest, conflict) => Math.max(highest, conflict.id), 0) + 1;
        const fresh: LiveConflict[] = restored.regions.map((region) => ({ ...region, id: nextId++ }));
        const visibleRanges = mapRanges(prior, noteChanges(mine, restored.text), mine);
        const safeRanges = mapRanges(projectedRanges, safeChanges, projected);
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
            conflicts.push({ ...old, ...range, mine: old.mineInDocument === false ? old.mine : local, kept });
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

    acknowledge(id: number, folded: readonly number[]): void {
        const done = new Set(folded);
        this.conflicts = this.conflicts.map((conflict) => conflict.id === id
            ? { ...conflict, foldIds: conflict.foldIds?.filter((value) => !done.has(value)) }
            : conflict);
    }

    map(changes: readonly NoteTextChange[], oldText: string | ConflictText): void {
        if (this.paused || this.conflicts.length === 0 || changes.length === 0) return;
        const untracked = new Set<number>();
        for (const change of changes) {
            const touching = this.conflicts.filter(conflict => touches(conflict.from, conflict.to, change, oldText));
            for (const conflict of touching) {
                if (conflict.mineInDocument !== false) continue;
                const trailingBoundary = conflict.to > conflict.from && oldText.slice(conflict.to - 1, conflict.to) === "\n"
                    && change.from < conflict.to && change.to >= conflict.to;
                if (touching.length > 1 || change.from < conflict.from || change.to > conflict.to || trailingBoundary) {
                    untracked.add(conflict.id);
                }
            }
        }
        if (untracked.size > 0) this.conflicts = this.conflicts.filter(conflict => !untracked.has(conflict.id));
        if (this.conflicts.length === 0) return;
        const ordered = [...this.conflicts].sort((left, right) => left.from - right.from);
        const groups = ordered.map((conflict) => ({
            from: conflict.from,
            to: conflict.to,
            conflicts: [conflict],
            edited: false,
        }));
        for (const change of changes) {
            const touching = groups.filter((group) => touches(group.from, group.to, change, oldText));
            if (touching.length === 0) continue;
            const first = touching[0]!;
            const last = touching[touching.length - 1]!;
            first.edited = true;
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
                first.edited = true;
                groups.splice(groups.indexOf(group), 1);
            }
        }
        groups.sort((left, right) => left.from - right.from);
        const mapped = sourceChangeSet(changes, oldText.length);
        for (let index = 1; index < groups.length;) {
            const previous = groups[index - 1]!;
            const current = groups[index]!;
            const previousFrom = mapped.mapPos(previous.from, -1);
            const previousTo = mapped.mapPos(previous.to, endAssociation(previous.from, previous.to, oldText));
            const currentFrom = mapped.mapPos(current.from, -1);
            const currentTo = mapped.mapPos(current.to, endAssociation(current.from, current.to, oldText));
            if (currentFrom < previousTo || (currentFrom === previousTo && (currentFrom === currentTo || previousFrom === previousTo))) {
                const loaded = new Set([...previous.conflicts, ...current.conflicts]
                    .filter(conflict => conflict.mineInDocument === false).map(conflict => conflict.id));
                if (loaded.size > 0) {
                    this.conflicts = this.conflicts.filter(conflict => !loaded.has(conflict.id));
                    this.map(changes, oldText);
                    return;
                }
                previous.to = Math.max(previous.to, current.to);
                previous.conflicts.push(...current.conflicts);
                previous.edited = true;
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
                mine: group.conflicts[0]!.mine,
                kept,
                blockId: group.conflicts.length === 1 ? group.conflicts[0]!.blockId : null,
                mineInDocument: group.conflicts[0]!.mineInDocument === false ? false : group.edited ? true : group.conflicts[0]!.mineInDocument,
                foldIds: group.conflicts.flatMap((conflict, index) => [
                    ...(index === 0 ? [] : [conflict.id]),
                    ...(conflict.foldIds ?? []),
                ]),
            });
        }
        this.conflicts = next;
    }

    validateResolution(id: number, text: string): void {
        if (this.paused) throw new UntrackedConflictError();
        const conflict = this.conflicts.find((item) => item.id === id);
        if (conflict === undefined) return;
        if (conflict.from < 0 || conflict.to < conflict.from || conflict.to > text.length
            || this.conflicts.some((item) => item !== conflict && rangesOverlap(conflict, item))) {
            throw new UntrackedConflictError();
        }
    }

    resolveWithText(id: number, replacement: string, text: string): NoteTextChange | undefined {
        if (this.paused) return undefined;
        this.validateResolution(id, text);
        const conflict = this.conflicts.find((item) => item.id === id);
        if (conflict === undefined) return undefined;
        const shift = replacement.length - (conflict.to - conflict.from);
        this.conflicts = this.conflicts.filter((item) => item !== conflict).map((item) => item.from >= conflict.to
            ? { ...item, from: item.from + shift, to: item.to + shift }
            : item);
        return { from: conflict.from, to: conflict.to, insert: replacement };
    }

    resolve(id: number, choice: "theirs" | "mine", text: string): readonly NoteTextChange[] {
        if (this.paused) return [];
        const conflict = this.conflicts.find((item) => item.id === id);
        if (conflict === undefined) return [];
        this.conflicts = this.conflicts.filter((item) => item.id !== id);
        if (choice === "mine" || conflict.mineInDocument === false || text.slice(conflict.from, conflict.to) === conflict.kept) return [];
        return [{ from: conflict.from, to: conflict.to, insert: conflict.kept }];
    }
}

function merge(base: string, mine: string, head: string): MergeSuccess {
    const result = merge3(base, mine, head);
    if (!result.ok) throw new UntrackedConflictError();
    return result;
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
    const mapped = sourceChangeSet(changes, text.length);
    return ranges.map((range) => {
        for (const change of changes) {
            if ((change.from < range.from && change.to > range.from)
                || (change.from < range.to && change.to > range.to)) throw new UntrackedConflictError();
        }
        const { from, to } = mapConflictRange(mapped, range);
        if (to < from || (from === to && range.to > range.from)) throw new UntrackedConflictError();
        return { from, to };
    });
}

function unchangedRange(range: MappedRange, changes: readonly NoteTextChange[]): boolean {
    return changes.every((change) => change.from === change.to
        ? change.from <= range.from || change.from >= range.to
        : change.from >= range.to || change.to <= range.from);
}

function rebaseTracked(
    base: string,
    mine: string,
    head: string,
    projected: string,
    projectedRanges: readonly MappedRange[],
    prior: readonly LiveConflict[],
    safe: string,
): { text: string; conflicts: readonly LiveConflict[] } | undefined {
    const baseChanges = noteChanges(projected, base);
    const headChanges = noteChanges(projected, head);
    if (!projectedRanges.every(range => unchangedRange(range, baseChanges) && unchangedRange(range, headChanges))) return undefined;
    try {
        const baseRanges = mapRanges(projectedRanges, baseChanges, projected);
        const headRanges = mapRanges(projectedRanges, headChanges, projected);
        if (base === projected && safe === head) {
            const replacements: NoteTextChange[] = [];
            const conflicts: LiveConflict[] = [];
            let shift = 0;
            for (let index = 0; index < prior.length; index++) {
                const conflict = prior[index]!;
                const range = headRanges[index]!;
                const original = projectedRanges[index]!;
                const kept = head.slice(range.from, range.to);
                if (kept !== projected.slice(original.from, original.to)) return undefined;
                const visible = conflict.mineInDocument === false ? kept : mine.slice(conflict.from, conflict.to);
                if (conflict.mineInDocument !== false) replacements.push({ ...range, insert: visible });
                const from = range.from + shift;
                conflicts.push({ ...conflict, from, to: from + visible.length, kept });
                shift += visible.length - (range.to - range.from);
            }
            for (let index = 1; index < conflicts.length; index++) {
                if (rangesOverlap(conflicts[index - 1]!, conflicts[index]!)) return undefined;
            }
            return { text: apply(head, replacements), conflicts };
        }
        const replacement = (ranges: readonly MappedRange[], source: string): NoteTextChange[] | undefined => {
            const changes: NoteTextChange[] = [];
            for (let index = 0; index < ranges.length; index++) {
                const range = ranges[index]!;
                const projectedRange = projectedRanges[index]!;
                if (source.slice(range.from, range.to) !== projected.slice(projectedRange.from, projectedRange.to)) return undefined;
                const conflict = prior[index]!;
                changes.push({ ...range, insert: mine.slice(conflict.from, conflict.to) });
            }
            return changes;
        };
        const baseReplacements = replacement(baseRanges, base);
        const headReplacements = replacement(headRanges, head);
        if (baseReplacements === undefined || headReplacements === undefined) return undefined;
        const merged = merge3(apply(base, baseReplacements), mine, apply(head, headReplacements));
        if (!merged.ok) return undefined;
        const restored = restoreConflicts(merged, mine);
        const ranges = mapRanges(prior, noteChanges(mine, restored.text), mine);
        if (ranges.some((range, index) => {
            const old = prior[index]!;
            return restored.text.slice(range.from, range.to) !== mine.slice(old.from, old.to)
                || restored.regions.some(region => rangesOverlap(region, range));
        })) return undefined;
        const conflicts: LiveConflict[] = prior.map((conflict, index) => {
            const range = ranges[index]!;
            const kept = headRanges[index]!;
            return { ...conflict, ...range, kept: head.slice(kept.from, kept.to) };
        });
        let nextId = prior.reduce((highest, conflict) => Math.max(highest, conflict.id), 0) + 1;
        for (const region of restored.regions) conflicts.push({ ...region, id: nextId++ });
        conflicts.sort((left, right) => left.from - right.from);
        for (let index = 1; index < conflicts.length; index++) {
            if (rangesOverlap(conflicts[index - 1]!, conflicts[index]!)) return undefined;
        }
        const projection = apply(restored.text, conflicts.filter(conflict => conflict.mineInDocument !== false)
            .map(conflict => ({ from: conflict.from, to: conflict.to, insert: conflict.kept })));
        if (projection !== safe) return undefined;
        return { text: restored.text, conflicts };
    } catch (error) {
        if (error instanceof UntrackedConflictError) return undefined;
        throw error;
    }
}

function rangesOverlap(left: MappedRange, right: MappedRange): boolean {
    if (left.from === left.to) return left.from >= right.from && left.from <= right.to;
    if (right.from === right.to) return right.from >= left.from && right.from <= left.to;
    return left.from < right.to && right.from < left.to;
}

function touches(from: number, to: number, change: NoteTextChange, oldText: string | ConflictText): boolean {
    if (change.from === change.to) {
        return change.from >= from && (change.from < to || (change.from === to && endAssociation(from, to, oldText) === 1));
    }
    if (from === to) return change.from <= from && change.to >= to;
    if (change.from < to && change.to > from) return true;
    return change.to === from && oldText.slice(change.from, change.to).includes("\n");
}

function endAssociation(from: number, to: number, text: string | ConflictText): -1 | 1 {
    return from === to || text.slice(to - 1, to) !== "\n" ? 1 : -1;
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
