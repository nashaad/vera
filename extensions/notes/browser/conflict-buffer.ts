import { ChangeSet } from "@codemirror/state";
import { diffHunks, lines } from "../core/diff.ts";
import { merge3, type MergeConflict, type MergeSuccess } from "../core/merge3.ts";
import type { NoteTextChange } from "../types.ts";

export interface LiveConflict {
    readonly id: number;
    readonly from: number;
    readonly to: number;
    readonly mine: string;
    readonly kept: string;
}

interface Difference {
    readonly from: number;
    readonly to: number;
    readonly removed: string;
    readonly inserted: string;
}

export class ConflictBuffer {
    private conflicts: readonly LiveConflict[] = [];

    list(text: string): readonly LiveConflict[] {
        return this.conflicts.map((conflict) => ({
            ...conflict,
            mine: text.slice(conflict.from, conflict.to),
        }));
    }

    project(text: string): string {
        return apply(text, this.conflicts.map((conflict) => ({
            from: conflict.from,
            to: conflict.to,
            insert: conflict.kept,
        })));
    }

    prepare(base: string, mine: string, head: string): { text: string; conflicts: readonly LiveConflict[] } {
        const projected = this.project(mine);
        const safe = merge(base, projected, head);
        const merged = merge(base, mine, head);
        const aligned = this.alignRepeatedParagraphs(base, mine, projected, head);
        if (aligned !== undefined) return aligned;
        let visible = merged.text;

        if (merged.conflicts.length > 0) {
            const reversed = merge(base, head, mine);
            const outstanding = [...merged.conflicts];
            const replacements: NoteTextChange[] = [];
            for (const difference of differences(merged.text, reversed.text)) {
                const index = outstanding.findIndex((conflict) => matches(conflict, difference));
                if (index < 0) continue;
                outstanding.splice(index, 1);
                replacements.push({ from: difference.from, to: difference.to, insert: difference.inserted });
            }
            if (outstanding.length > 0) throw new Error("Could not locate an overlapping edit. Your text is unchanged.");
            visible = apply(merged.text, replacements);
        }

        const available: Array<{ mine: string; kept: string; id?: number }> = [
            ...this.list(mine).map((conflict) => ({ mine: conflict.mine, kept: conflict.kept, id: conflict.id })),
            ...merged.conflicts.map((conflict) => ({ mine: conflict.mine, kept: conflict.kept })),
        ];
        const conflicts: LiveConflict[] = [];
        let offset = 0;
        let nextId = this.conflicts.reduce((highest, conflict) => Math.max(highest, conflict.id), 0) + 1;
        for (const difference of differences(safe.text, visible)) {
            const index = available.findIndex((conflict) => matches(conflict, difference));
            if (index < 0) throw new Error("Could not protect an overlapping edit. Your text is unchanged.");
            const prior = available.splice(index, 1)[0]!;
            const from = difference.from + offset;
            conflicts.push({
                id: prior.id ?? nextId++,
                from,
                to: from + difference.inserted.length,
                mine: difference.inserted,
                kept: difference.removed,
            });
            offset += difference.inserted.length - (difference.to - difference.from);
        }
        return { text: visible, conflicts };
    }

    private alignRepeatedParagraphs(
        base: string,
        mine: string,
        projected: string,
        head: string,
    ): { text: string; conflicts: readonly LiveConflict[] } | undefined {
        if (mine === base || head === base) return undefined;
        const baseLines = lines(base);
        const mineLines = lines(mine);
        const projectedLines = lines(projected);
        const headLines = lines(head);
        if (baseLines.length !== mineLines.length || baseLines.length !== headLines.length
            || baseLines.length !== projectedLines.length) return undefined;
        const seen = new Set<string>();
        let repeated = false;
        for (const line of baseLines) {
            if (line.trim().length === 0) continue;
            if (seen.has(line)) repeated = true;
            seen.add(line);
        }
        if (!repeated) return undefined;
        const conflicts: LiveConflict[] = [];
        let text = "";
        let previousPosition = 0;
        let previousIndex = 0;
        let nextId = this.conflicts.reduce((highest, conflict) => Math.max(highest, conflict.id), 0) + 1;
        for (let index = 0; index < baseLines.length; index++) {
            const original = baseLines[index]!;
            const local = mineLines[index]!;
            const protectedLocal = projectedLines[index]!;
            const incoming = headLines[index]!;
            const visible = paragraphMerge(original, local, incoming, true);
            const kept = paragraphMerge(original, protectedLocal, incoming, false);
            if (visible !== kept) {
                while (previousIndex < this.conflicts.length && this.conflicts[previousIndex]!.to <= previousPosition) previousIndex++;
                const candidate = this.conflicts[previousIndex];
                const prior = candidate !== undefined && candidate.from <= previousPosition ? candidate : undefined;
                conflicts.push({ id: prior?.id ?? nextId++, from: text.length, to: text.length + visible.length, mine: visible, kept });
            }
            text += visible;
            previousPosition += local.length;
        }
        return { text, conflicts };
    }

    replace(conflicts: readonly LiveConflict[]): void {
        this.conflicts = conflicts;
    }

    map(changes: readonly NoteTextChange[], oldText: string): void {
        if (this.conflicts.length === 0 || changes.length === 0) return;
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
            next.push({ id: group.conflicts[0]!.id, from, to, mine: "", kept });
        }
        this.conflicts = next;
    }

    resolve(id: number, choice: "theirs" | "mine", text: string): readonly NoteTextChange[] {
        const conflict = this.conflicts.find((item) => item.id === id);
        if (conflict === undefined) return [];
        this.conflicts = this.conflicts.filter((item) => item.id !== id);
        if (choice === "mine" || text.slice(conflict.from, conflict.to) === conflict.kept) return [];
        return [{ from: conflict.from, to: conflict.to, insert: conflict.kept }];
    }
}

function paragraphMerge(base: string, mine: string, head: string, keepMine: boolean): string {
    if (mine === base) return head;
    if (head === base || mine === head) return mine;
    merge(base, mine, head);
    return keepMine ? mine : head;
}

function merge(base: string, mine: string, head: string): MergeSuccess {
    const result = merge3(base, mine, head);
    if (!result.ok) throw new Error("Could not merge this update. Your text is unchanged.");
    return result;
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

function matches(conflict: Pick<MergeConflict, "mine" | "kept">, difference: Difference): boolean {
    return stripEnding(conflict.mine) === stripEnding(difference.inserted)
        && stripEnding(conflict.kept) === stripEnding(difference.removed);
}

function stripEnding(text: string): string {
    return text.replace(/\r?\n$/, "");
}

function differences(before: string, after: string): Difference[] {
    const source = lines(before);
    const offsets = [0];
    for (const line of source) offsets.push(offsets.at(-1)! + line.length);
    return diffHunks(source, lines(after)).map((hunk) => ({
        from: offsets[hunk.start]!,
        to: offsets[hunk.end]!,
        removed: source.slice(hunk.start, hunk.end).join(""),
        inserted: hunk.replacement.join(""),
    }));
}

function apply(text: string, changes: readonly NoteTextChange[]): string {
    let result = text;
    for (let index = changes.length - 1; index >= 0; index--) {
        const change = changes[index]!;
        result = result.slice(0, change.from) + change.insert + result.slice(change.to);
    }
    return result;
}
