import { useEffect } from "react";

import { useRouter } from "../pages/router.tsx";
import { useIsShown, useWorkbench } from "../workbench/context.tsx";
import { closeChatTab } from "./open.ts";
import { chatTabs } from "./store.ts";

export function syncChatTabs(right: readonly string[], center: readonly string[] | string | undefined, shown: boolean, close: (tab: string) => void): void {
    const rightIds = new Set(right);
    const centerIds = new Set(typeof center === "string" ? [center] : center ?? []);
    for (const [tab, entry] of chatTabs.snapshot()) {
        const hiddenSidekick = !shown && rightIds.has(tab) && !centerIds.has(tab) && entry.kind === "sidekick";
        if (centerIds.has(tab) || (rightIds.has(tab) && !hiddenSidekick)) continue;
        if (chatTabs.get(tab) !== entry) continue;
        if (hiddenSidekick) close(tab);
        chatTabs.dropIfSame(tab, entry);
    }
}

export function ChatSync() {
    const workbench = useWorkbench();
    const { layout } = useRouter().workbench;
    const center = layout.panes.center.tabs;
    const shown = useIsShown("rightPane");
    const open = layout.panes.rightPane.tabs;
    useEffect(() => {
        syncChatTabs(open.map((tab) => tab.id), center.map((tab) => tab.id), shown, (tab) => closeChatTab(workbench, tab));
    }, [open, center, shown, workbench]);
    return null;
}
