import { useSyncExternalStore } from "react";

import { discardComposerDraft } from "../composer/draft-state.ts";
import { CONTENT_AREAS, type LayoutState } from "../layout/model.ts";
import { dropTabs } from "../layout/tabs.ts";
import { CHAT_PANE_LIMIT, chatPane, type ChatPane } from "../protocol/panes.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { CHAT_RESIDENT_LIMIT, type ChatWatchPane } from "./residency.ts";

export type ChatKind = "help" | "sidekick" | "session";

export interface ChatEntry {
    readonly kind: ChatKind;
    readonly agentId: string;
    // Only resident tabs hold a watch pane.
    readonly pane?: "main" | ChatPane;
    // The tab's title until the session names itself.
    readonly title: string;
    readonly folder: string | undefined;
    readonly chat: boolean;
    readonly helpConfirmed?: true;
    // The session a sidekick was branched from.
    readonly primary?: string;
}

export type ChatSeed = Omit<ChatEntry, "pane">;
export type SidekickReservation = symbol;

let entries: ReadonlyMap<string, ChatEntry> = new Map();
const sidekickReservations = new Map<SidekickReservation, ChatPane>();
const listeners = new Set<() => void>();

function set(next: ReadonlyMap<string, ChatEntry>): void {
    entries = next;
    for (const listener of listeners) listener();
}

function freeSidekickPane(source: ReadonlyMap<string, ChatEntry> = entries): ChatPane | undefined {
    const used = new Set([...source.values()].map((entry) => entry.pane));
    for (const pane of sidekickReservations.values()) used.add(pane);
    for (let slot = CHAT_RESIDENT_LIMIT - 1; slot < CHAT_PANE_LIMIT; slot += 1) {
        const pane = chatPane(slot);
        if (!used.has(pane)) return pane;
    }
    return undefined;
}

function makeEntry(seed: ChatSeed, source: ReadonlyMap<string, ChatEntry>, reservation?: SidekickReservation): ChatEntry | undefined {
    if (seed.kind !== "sidekick") return reservation === undefined ? { ...seed } : undefined;
    const pane = reservation === undefined ? freeSidekickPane(source) : sidekickReservations.get(reservation);
    return pane === undefined ? undefined : { ...seed, pane };
}

// What each open Chat tab shows, by tab id. Closing a tab drops its entry and draft.
export const chatTabs = {
    subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },
    snapshot: (): ReadonlyMap<string, ChatEntry> => entries,
    get: (tab: string): ChatEntry | undefined => entries.get(tab),
    reserveSidekick: (): SidekickReservation | undefined => {
        const pane = freeSidekickPane();
        if (pane === undefined) return undefined;
        const reservation = Symbol();
        sidekickReservations.set(reservation, pane);
        return reservation;
    },
    releaseSidekick: (reservation: SidekickReservation): void => {
        sidekickReservations.delete(reservation);
    },
    add: (tab: string, seed: ChatSeed, reservation?: SidekickReservation): ChatEntry | undefined => {
        const existing = entries.get(tab);
        if (existing !== undefined) return existing;
        const entry = makeEntry(seed, entries, reservation);
        if (entry === undefined) return undefined;
        if (reservation !== undefined) sidekickReservations.delete(reservation);
        set(new Map(entries).set(tab, entry));
        return entry;
    },
    addCenter: (tab: string, seed: ChatSeed, placed?: ReadonlySet<string>): ChatEntry | undefined => {
        const existing = entries.get(tab);
        if (existing !== undefined) return existing;
        const live = placed === undefined ? entries : new Map([...entries].filter(([id]) => placed.has(id)));
        const entry = makeEntry(seed, live);
        if (entry === undefined) return undefined;
        set(new Map(live).set(tab, entry));
        return entry;
    },
    setResidents: (panes: ReadonlyMap<string, ChatWatchPane>): void => {
        let next: Map<string, ChatEntry> | undefined;
        for (const [id, entry] of entries) {
            if (entry.kind === "sidekick") continue;
            const pane = panes.get(id);
            if (entry.pane === pane) continue;
            next ??= new Map(entries);
            const { pane: _previous, ...seed } = entry;
            next.set(id, pane === undefined ? seed : { ...seed, pane });
        }
        if (next !== undefined) set(next);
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
        discardComposerDraft(tab);
        set(new Map(entries).set(tab, { ...current, agentId }));
    },
    drop: (tabs: readonly string[]): void => {
        if (!tabs.some((tab) => entries.has(tab))) return;
        const next = new Map(entries);
        for (const tab of tabs) {
            next.delete(tab);
            discardComposerDraft(tab);
        }
        set(next);
    },
    dropIfSame: (tab: string, entry: ChatEntry): void => {
        if (entries.get(tab) !== entry) return;
        const next = new Map(entries);
        next.delete(tab);
        discardComposerDraft(tab);
        set(next);
    },
    // The tab holding the sidekick of a session, if it has one open.
    sidekickOf: (primary: string): { readonly tab: string; readonly entry: ChatEntry } | undefined => {
        for (const [tab, entry] of entries) {
            if (entry.kind === "sidekick" && entry.primary === primary) return { tab, entry };
        }
        return undefined;
    },
    reset: (): void => {
        for (const tab of entries.keys()) discardComposerDraft(tab);
        sidekickReservations.clear();
        set(new Map());
    },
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
