import { lines } from "./diff.ts";
import { liftIds } from "./ids.ts";
import type { LiftedIds } from "./ids.ts";
import type { MergeSuccess } from "./merge3.ts";

function result(text: string, deletedIds: string[] = [], duplicates: string[] = []): MergeSuccess {
    return { ok: true, text, conflicts: [], ids: { aliases: [], deletedIds, strippedIds: [], duplicates } };
}

function oneChangedLine(base: string, mine: string): boolean {
    let first = 0;
    while (first < base.length && first < mine.length && base[first] === mine[first]) first++;
    let lastBase = base.length;
    let lastMine = mine.length;
    while (lastBase > first && lastMine > first && base[lastBase - 1] === mine[lastMine - 1]) {
        lastBase--;
        lastMine--;
    }
    return !/[\r\n]/.test(base.slice(first, lastBase)) && !/[\r\n]/.test(mine.slice(first, lastMine));
}

function markerLinesSafe(source: LiftedIds): boolean {
    const sourceLines = lines(source.text);
    return source.ids.every((marker) => !marker.leftover && !marker.standalone
        && !(sourceLines[marker.line] ?? "").includes("^"));
}

function withoutMarkersOnly(base: LiftedIds, mine: LiftedIds, text: string): MergeSuccess | null {
    if (base.text !== mine.text) return null;
    const original = new Map(base.ids.map((marker) => [marker.line, marker]));
    for (const marker of mine.ids) {
        const old = original.get(marker.line);
        if (!old || old.id !== marker.id || old.marker !== marker.marker) return null;
    }
    const baseIds = new Set(base.ids.map((marker) => marker.id));
    const counts = new Map<string, number>();
    for (const marker of mine.ids) counts.set(marker.id, (counts.get(marker.id) ?? 0) + 1);
    return result(text, [...baseIds].filter((id) => !counts.has(id)),
        [...counts].filter(([, count]) => count > 1).map(([id]) => id));
}

function sameMarkers(base: LiftedIds, mine: LiftedIds): boolean {
    if (base.ids.length !== mine.ids.length) return false;
    const seen = new Set<string>();
    for (let index = 0; index < base.ids.length; index++) {
        const old = base.ids[index]!;
        const next = mine.ids[index]!;
        if (old.id !== next.id || old.line !== next.line || old.marker !== next.marker || seen.has(old.id)) return false;
        seen.add(old.id);
    }
    const baseLines = lines(base.text).map((line) => line.replace(/\r?\n$/, ""));
    const mineLines = lines(mine.text).map((line) => line.replace(/\r?\n$/, ""));
    const marked = new Set<string>();
    for (const marker of base.ids) marked.add(baseLines[marker.line] ?? "");
    for (const marker of mine.ids) marked.add(mineLines[marker.line] ?? "");
    for (const source of [baseLines, mineLines]) {
        const found = new Set<string>();
        for (const line of source) {
            if (!marked.has(line)) continue;
            if (found.has(line)) return false;
            found.add(line);
        }
    }
    return true;
}

export function tryPlainSave(base: string, mine: string): MergeSuccess | null {
    if (!base.includes("^") && !mine.includes("^")) return result(mine);
    const original = liftIds(base);
    const known = new Set(original.ids.map((marker) => marker.id));
    const incoming = liftIds(mine, [...known]);
    if (original.ids.length === 0 && incoming.ids.length === 0) return result(mine);
    for (const match of base.matchAll(/[ \t]\^([A-Za-z0-9-]+)(?=[ \t])/g)) {
        if (known.has(match[1]!)) return null;
    }
    if (!markerLinesSafe(original) || !markerLinesSafe(incoming)) return null;
    const removed = withoutMarkersOnly(original, incoming, mine);
    if (removed) return removed;
    if (!oneChangedLine(base, mine) || !sameMarkers(original, incoming)) return null;
    return result(mine);
}
