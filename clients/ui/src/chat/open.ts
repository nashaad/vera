import { flushSync } from "react-dom";

import type { ContentAreaId } from "../layout/model.ts";
import type { LayoutAction } from "../layout/reducer.ts";
import { canOpenTab, type ResolvedLayout, type ResolvedTab } from "../layout/resolve.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { chatTabs, type ChatEntry, type ChatSeed, type SidekickReservation } from "./store.ts";

export const CHAT_CONTAINER = CORE_CONTAINERS.chat;

export const CHAT_TABS_FULL = "Close a Chat tab to open another.";

// What opening a Chat tab reads and changes; the workbench provides both.
export interface ChatTabHost {
    readonly layout: ResolvedLayout;
    readonly dispatch: (action: LayoutAction) => void;
    readonly centerTab?: string;
    readonly focusCenter?: () => void;
    readonly closeCenter?: () => void;
}

export function newChatTabId(): string {
    return `tab.chat-${crypto.randomUUID().slice(0, 8)}`;
}

export function hasRoomForChatTab(host: ChatTabHost, area: ContentAreaId = "rightPane"): boolean {
    return canOpenTab(host.layout, CHAT_CONTAINER, area);
}

// Opens a Chat tab on the session in `seed` and shows it, opening the right pane if it was closed. The entry is
// written first so the tab never draws without it. Undefined when the pane has no room. Not for use from a render or an effect.
export function openChatTab(host: ChatTabHost, seed: ChatSeed, area: ContentAreaId = "rightPane", reservation?: SidekickReservation, automatic = false): string | undefined {
    if (!hasRoomForChatTab(host, area)) return undefined;
    const id = newChatTabId();
    if (chatTabs.add(id, seed, reservation) === undefined) return undefined;
    flushSync(() => host.dispatch({ type: "openTab", container: CHAT_CONTAINER, tab: id, area, ...(automatic ? { automatic: true } : {}) }));
    return id;
}

export interface ChatTabMatch {
    readonly tab: string;
    readonly area: ContentAreaId;
}

// A session route tab carries its id in `session` before the tab has a chat entry.
function tabAgentId(tab: ResolvedTab, entry: ChatEntry | undefined): string | undefined {
    return tab.container.id === CHAT_CONTAINER ? entry?.agentId ?? tab.session?.agentId : undefined;
}

// Every session a Chat tab holds, in either pane, shown or not.
export function openChatSessions(layout: ChatTabHost["layout"], entries: ReadonlyMap<string, ChatEntry>): ReadonlySet<string> {
    const tabs = [...layout.panes.center.tabs, ...layout.panes.rightPane.tabs];
    return new Set(tabs.map((tab) => tabAgentId(tab, entries.get(tab.id))).filter((id) => id !== undefined));
}

// The first open Chat tab on this session, wherever it sits.
export function findChatTab(host: ChatTabHost, agentId: string): ChatTabMatch | undefined {
    for (const area of ["center", "rightPane"] as const) {
        for (const tab of host.layout.panes[area].tabs) {
            if (tabAgentId(tab, chatTabs.get(tab.id)) === agentId) return { tab: tab.id, area };
        }
    }
    return undefined;
}

// Shows the session's open Chat tab where it sits; only a new tab goes to `area`. A center Chat tab can stay
// inactive when another center tab was just opened for it.
export function showOrOpenChatTab(
    host: ChatTabHost,
    seed: ChatSeed,
    area: ContentAreaId = "rightPane",
    activateCenter = true,
): string | undefined {
    const match = findChatTab(host, seed.agentId);
    if (match === undefined) return openChatTab(host, seed, area);
    if (match.area === "rightPane") host.dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
    if (match.area === "center" && !activateCenter) return match.tab;
    showChatTab(host, match.tab);
    return match.tab;
}

export function showChatTab(host: ChatTabHost, tab: string): void {
    host.dispatch({ type: "activateTab", tab });
    if (host.centerTab === tab) host.focusCenter?.();
}

export function closeChatTab(host: ChatTabHost, tab: string): void {
    host.dispatch({ type: "closeTab", tab });
}
