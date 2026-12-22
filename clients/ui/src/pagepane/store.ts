import { useSyncExternalStore } from "react";

// The path on the page server, with its query, that each open page tab shows. A tab with no entry shows its page bare.
let entries: ReadonlyMap<string, string> = new Map();
const reloads = new Map<string, number>();
const listeners = new Set<() => void>();
// The place a page last reported through a visit; history reads it, the frame does not, so a visit never reloads the page.
const places = new Map<string, string>();

let revision = 0;

function notify(): void {
    revision += 1;
    for (const listener of listeners) listener();
}

function set(next: ReadonlyMap<string, string>): void {
    entries = next;
    notify();
}

export const pageTabs = {
    subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },
    snapshot: (): ReadonlyMap<string, string> => entries,
    // Changes with every shown path and visit, so a strip that reads places re-renders when one moves.
    revision: (): number => revision,
    get: (tab: string): string | undefined => entries.get(tab),
    show: (tab: string, path: string): void => {
        const place = places.get(tab);
        places.delete(tab);
        if (entries.get(tab) !== path) {
            set(new Map(entries).set(tab, path));
            return;
        }
        if (place === undefined) return;
        // The frame still shows where the page moved to, so going back to the address it opened with needs a fresh frame.
        if (place !== path) reloads.set(tab, (reloads.get(tab) ?? 0) + 1);
        notify();
    },
    // A page can change its own view without moving the tab, so opening its exact address again asks for a fresh frame.
    reload: (tab: string): void => {
        reloads.set(tab, (reloads.get(tab) ?? 0) + 1);
        notify();
    },
    reloadCount: (tab: string): number => reloads.get(tab) ?? 0,
    place: (tab: string): string | undefined => places.get(tab) ?? entries.get(tab),
    visit: (tab: string, path: string): void => {
        if (places.get(tab) === path) return;
        places.set(tab, path);
        notify();
    },
    drop: (tabs: readonly string[]): void => {
        let moved = false;
        for (const tab of tabs) {
            moved = places.delete(tab) || moved;
            reloads.delete(tab);
        }
        if (!tabs.some((tab) => entries.has(tab))) {
            if (moved) notify();
            return;
        }
        const next = new Map(entries);
        for (const tab of tabs) next.delete(tab);
        set(next);
    },
    reset: (): void => {
        places.clear();
        reloads.clear();
        set(new Map());
    },
};

export function usePageTabPath(tab: string | undefined): string | undefined {
    return useSyncExternalStore(pageTabs.subscribe, () => (tab === undefined ? undefined : entries.get(tab)));
}

// The place a tab shows now, including visits the page reported since it was shown.
export function usePageTabPlace(tab: string | undefined): string | undefined {
    return useSyncExternalStore(pageTabs.subscribe, () => (tab === undefined ? undefined : pageTabs.place(tab)));
}

export function usePageTabReload(tab: string | undefined): number {
    return useSyncExternalStore(pageTabs.subscribe, () => (tab === undefined ? 0 : pageTabs.reloadCount(tab)));
}
