import { useSyncExternalStore } from "react";

import { CONTENT_AREAS, type LayoutState } from "../layout/model.ts";
import { dropTabs } from "../layout/tabs.ts";
import { CHAT_PANE_LIMIT, chatPane, type ChatPane } from "../protocol/panes.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";

export type ChatKind = "help" | "sidekick" | "session";

export interface ChatEntry {
    readonly kind: ChatKind;
    readonly agentId: string;
    // The watch pane this tab uses; no two open Chat tabs share one.
    readonly pane: "main" | ChatPane;
    // The tab's title until the session names itself.
    readonly title: string;
    readonly folder: string | undefined;
    readonly chat: boolean;
    readonly helpConfirmed?: true;
    // The session a sidekick was branched from.
    readonly primary?: string;
}

export type ChatSeed = Omit<ChatEntry, "pane">;

let entries: ReadonlyMap<string, ChatEntry> = new Map();
const listeners = new Set<() => void>();

function set(next: ReadonlyMap<string, ChatEntry>): void {
    entries = next;
    for (const listener of listeners) listener();
}

function freePane(source: ReadonlyMap<string, ChatEntry> = entries): ChatPane | undefined {
    const used = new Set([...source.values()].map((entry) => entry.pane));
    for (let slot = 0; slot < CHAT_PANE_LIMIT; slot += 1) {
        const pane = chatPane(slot);
        if (!used.has(pane)) return pane;
    }
    return undefined;
}

// What each open Chat tab shows, by tab id. Closing a tab drops its entry and frees its pane.
export const chatTabs = {
    subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },
    snapshot: (): ReadonlyMap<string, ChatEntry> => entries,
    get: (tab: string): ChatEntry | undefined => entries.get(tab),
    // Undefined when every pane is taken.
    add: (tab: string, seed: ChatSeed): ChatEntry | undefined => {
        const existing = entries.get(tab);
        if (existing !== undefined) return existing;
        const pane = freePane();
        if (pane === undefined) return undefined;
        const entry: ChatEntry = { ...seed, pane };
        set(new Map(entries).set(tab, entry));
        return entry;
    },
    addCenter: (tab: string, seed: ChatSeed, placed?: ReadonlySet<string>): ChatEntry | undefined => {
        const existing = entries.get(tab);
        if (existing !== undefined) return existing;
        const live = placed === undefined ? entries : new Map([...entries].filter(([id]) => placed.has(id)));
        const mainUsed = [...live.values()].some((entry) => entry.pane === "main");
        const pane = mainUsed ? freePane(live) : "main";
        if (pane === undefined) return undefined;
        const entry: ChatEntry = { ...seed, pane };
        set(new Map(live).set(tab, entry));
        return entry;
    },
    confirmHelp: (tab: string, agentId: string): void => {
        const entry = entries.get(tab);
        if (entry?.kind !== "help" || entry.agentId !== agentId || entry.helpConfirmed === true) return;
        set(new Map(entries).set(tab, { ...entry, helpConfirmed: true }));
    },
    // Points a tab at another session; its pane stays.
    retarget: (tab: string, agentId: string): void => {
        const current = entries.get(tab);
        if (current === undefined || current.agentId === agentId) return;
        set(new Map(entries).set(tab, { ...current, agentId }));
    },
    drop: (tabs: readonly string[]): void => {
        if (!tabs.some((tab) => entries.has(tab))) return;
        const next = new Map(entries);
        for (const tab of tabs) next.delete(tab);
        set(next);
    },
    dropIfSame: (tab: string, entry: ChatEntry): void => {
        if (entries.get(tab) !== entry) return;
        const next = new Map(entries);
        next.delete(tab);
        set(next);
    },
    // The tab holding the sidekick of a session, if it has one open.
    sidekickOf: (primary: string): { readonly tab: string; readonly entry: ChatEntry } | undefined => {
        for (const [tab, entry] of entries) {
            if (entry.kind === "sidekick" && entry.primary === primary) return { tab, entry };
        }
        return undefined;
    },
    reset: (): void => set(new Map()),
};

export function restoreChatTabs(layout: LayoutState): LayoutState {
    const tabs = CONTENT_AREAS.flatMap((area) => layout.panes[area].tabs
        .filter((tab) => tab.container === CORE_CONTAINERS.chat)
        .map((tab) => ({ tab, area })));
    const ids = new Set(tabs.map(({ tab }) => tab.id));
    chatTabs.drop([...entries.keys()].filter((id) => !ids.has(id)));
    const priority = (id: string): number => id === layout.panes.rightPane.active ? 2
        : id === layout.panes.center.active ? 1 : 0;
    const ordered = [...tabs].sort((a, b) => priority(b.tab.id) - priority(a.tab.id));
    const discarded = new Set<string>();
    for (const { tab, area } of ordered) {
        let entry = chatTabs.get(tab.id);
        const saved = tab.session;
        if (entry?.kind === "sidekick" || (saved !== undefined && entry !== undefined
            && (entry.kind !== saved.kind || entry.agentId !== saved.agentId))) {
            chatTabs.drop([tab.id]);
            entry = undefined;
        }
        if (entry === undefined && saved !== undefined) {
            const seed = {
                ...saved,
                folder: saved.folder,
                ...(saved.kind === "help" ? { helpConfirmed: true as const } : {}),
            };
            entry = area === "center" ? chatTabs.addCenter(tab.id, seed) : chatTabs.add(tab.id, seed);
        } else if (entry?.kind === "help" && saved?.kind === "help") {
            chatTabs.confirmHelp(tab.id, entry.agentId);
            entry = chatTabs.get(tab.id);
        }
        if (entry === undefined && saved === undefined && area === "center" && tab.restoreSession === true) continue;
        if (entry === undefined) {
            discarded.add(tab.id);
            chatTabs.drop([tab.id]);
        }
    }
    return dropTabs(layout, (tab) => discarded.has(tab.id));
}

export function useChatEntry(tab: string | undefined): ChatEntry | undefined {
    return useSyncExternalStore(chatTabs.subscribe, () => (tab === undefined ? undefined : entries.get(tab)));
}
