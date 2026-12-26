import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

// The content tab a view is drawn for; absent in other locations.
export const PaneTabContext = createContext<string | undefined>(undefined);

export function usePaneTab(): string | undefined {
    return useContext(PaneTabContext);
}

// False while that tab is mounted but not displayed; true outside any tab.
export const TabShownContext = createContext(true);

export function useTabShown(): boolean {
    return useContext(TabShownContext);
}

type Titles = Readonly<Record<string, string>>;

let titles: Titles = {};
const listeners = new Set<() => void>();

function setTitle(tab: string, title: string | undefined): void {
    if (titles[tab] === title) return;
    if (title === undefined) {
        const { [tab]: _gone, ...rest } = titles;
        titles = rest;
    } else {
        titles = { ...titles, [tab]: title };
    }
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

// What the tab strip shows for a tab in place of its kind's title; a view sets it for its own tab.
export function useTabTitle(tab: string): string | undefined {
    return useSyncExternalStore(subscribe, () => titles[tab]);
}

// Every published title, for strips that label tabs together and so must see all of them.
export function useTabTitles(): Titles {
    return useSyncExternalStore(subscribe, () => titles);
}

export function usePublishTabTitle(title: string | undefined): void {
    const tab = usePaneTab();
    useEffect(() => {
        if (tab === undefined) return;
        setTitle(tab, title !== undefined && title.trim() !== "" ? title : undefined);
        return () => setTitle(tab, undefined);
    }, [tab, title]);
}
