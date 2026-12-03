import { useEffect } from "react";

import { useRouter } from "../pages/router.tsx";
import { useIsShown, useWorkbench } from "../workbench/context.tsx";
import { closeChatTab } from "./open.ts";
import { chatTabs } from "./store.ts";

export function syncChatTabs(right: readonly string[], center: string | undefined, shown: boolean, close: (tab: string) => void): void {
    const rightIds = new Set(right);
    for (const [tab, entry] of chatTabs.snapshot()) {
        const hiddenSidekick = !shown && rightIds.has(tab) && tab !== center && entry.kind === "sidekick";
        if (tab === center || (rightIds.has(tab) && !hiddenSidekick)) continue;
        if (chatTabs.get(tab) !== entry) continue;
        if (hiddenSidekick) close(tab);
        chatTabs.dropIfSame(tab, entry);
    }
}

export function ChatSync() {
    const workbench = useWorkbench();
    const center = useRouter().workbench.layout.center?.id;
    const shown = useIsShown("rightPane");
    const open = workbench.layout.locations.rightPane.tabs;
    useEffect(() => {
        syncChatTabs(open.map((tab) => tab.id), center, shown, (tab) => closeChatTab(workbench, tab));
    }, [open, center, shown, workbench]);
    return null;
}
