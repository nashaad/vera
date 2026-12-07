import { useSyncExternalStore } from "react";

import type { ModelEntry, ModelSettings } from "./settings.ts";

// One live shortlist shared by every picker in the window. A star in Settings shows up in a chat
// picker already on screen, and a star cleared in a picker shows up in Settings.

export interface FavoriteRef {
    readonly provider: string;
    readonly model: string;
}

// Undefined until a picker has published its host settings for the first time.
let entries: readonly ModelEntry[] | undefined;
const listeners = new Set<() => void>();

export function favoriteKey(ref: FavoriteRef): string {
    return `${ref.provider}/${ref.model}`;
}

export function favoriteEntries(): readonly ModelEntry[] {
    return entries ?? [];
}

function sameList(left: readonly ModelEntry[], right: readonly ModelEntry[]): boolean {
    if (left.length !== right.length) return false;
    const keys = new Set(left.map(favoriteKey));
    return right.every((entry) => keys.has(favoriteKey(entry)));
}

export function publishFavoriteEntries(next: readonly ModelEntry[]): void {
    if (entries !== undefined && sameList(entries, next)) return;
    entries = next;
    for (const listener of listeners) listener();
}

// Optimistic: the caller restores the previous state if the host refuses the change.
export function setFavoriteEntry(entry: ModelEntry, on: boolean): void {
    const key = favoriteKey(entry);
    const current = favoriteEntries();
    if (on) {
        if (current.some((candidate) => favoriteKey(candidate) === key)) return;
        publishFavoriteEntries([...current, entry]);
        return;
    }
    publishFavoriteEntries(current.filter((candidate) => favoriteKey(candidate) !== key));
}

export function resetFavoriteEntries(): void {
    entries = undefined;
    for (const listener of listeners) listener();
}

export function subscribeFavoriteEntries(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** The shared shortlist, with this list's own favorites shown until the host settings arrive. */
export function useFavoriteEntries(settings: ModelSettings | undefined): readonly ModelEntry[] {
    const shared = useSyncExternalStore(subscribeFavoriteEntries, () => entries, () => entries);
    return shared ?? settings?.shortlist ?? [];
}
