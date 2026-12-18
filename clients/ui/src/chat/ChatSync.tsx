import { useEffect, useRef, useSyncExternalStore } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import { useRouter } from "../pages/router.tsx";
import { discardSidekick } from "./btw.ts";
import { chatTabs } from "./store.ts";

// Drops the entries of closed tabs. `sidekicks` remembers which tab held which side chat, because an entry
// can already be gone when its tab's close is seen here.
export function syncChatTabs(
    right: readonly string[],
    center: readonly string[],
    sidekicks: Map<string, string>,
    discard: (agentId: string) => void,
): void {
    const open = new Set([...right, ...center]);
    for (const [tab, agentId] of sidekicks) {
        if (open.has(tab)) continue;
        sidekicks.delete(tab);
        discard(agentId);
    }
    for (const [tab, entry] of chatTabs.snapshot()) {
        if (!open.has(tab)) chatTabs.dropIfSame(tab, entry);
        else if (entry.kind === "sidekick") sidekicks.set(tab, entry.agentId);
    }
}

export function ChatSync() {
    const { layout } = useRouter().workbench;
    const center = layout.panes.center.tabs;
    const open = layout.panes.rightPane.tabs;
    const entries = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot);
    const sidekicks = useRef(new Map<string, string>());
    useEffect(() => {
        const bridge = window.veraDesktop as DesktopBridge | undefined;
        syncChatTabs(open.map((tab) => tab.id), center.map((tab) => tab.id), sidekicks.current, (agentId) => {
            if (bridge !== undefined) void discardSidekick(bridge, agentId);
        });
    }, [open, center, entries]);
    return null;
}
