import { browserSlots } from "../browser/slots.ts";
import { chatTabs, type ChatSeed } from "../chat/store.ts";
import { CONTENT_AREAS, MAX_TABS, type ContentAreaId, type PaneTab } from "../layout/model.ts";
import { isPreviewTab } from "../layout/preview.ts";
import { pageTabs } from "../pagepane/store.ts";
import { currentRoute } from "../pages/routes.ts";
import type { WorkbenchState } from "./state.ts";

export interface ClosedTab {
    readonly tab: PaneTab;
    readonly index: number;
    readonly chat?: ChatSeed;
    readonly page?: string;
    readonly url?: string;
}

export class ClosedTabs {
    private readonly panes: Record<ContentAreaId, ClosedTab[]> = { center: [], rightPane: [] };
    private last: ContentAreaId | undefined;

    record(before: WorkbenchState, after: WorkbenchState): void {
        const remaining = new Set(CONTENT_AREAS.flatMap((area) => after.layout.panes[area].tabs.map((tab) => tab.id)));
        for (const area of CONTENT_AREAS) {
            const pane = before.layout.panes[area];
            pane.tabs.forEach((tab, index) => {
                if (remaining.has(tab.id)) return;
                if (isPreviewTab(before.layout, tab.id)) return;
                const entry = chatTabs.get(tab.id);
                // Closing a side chat deletes it, so there is nothing to reopen.
                if (entry?.kind === "sidekick" || tab.session?.kind === "sidekick") return;
                const chat: ChatSeed | undefined = entry === undefined ? undefined : {
                    kind: entry.kind, agentId: entry.agentId, title: entry.title, folder: entry.folder, chat: entry.chat,
                    ...(entry.helpConfirmed === true ? { helpConfirmed: true as const } : {}),
                                    };
                const route = currentRoute(before.router);
                const page = pageTabs.get(tab.id) ?? (area === "center" && pane.active === tab.id && route.kind === "extension" ? route.path : undefined);
                const browser = browserSlots.get();
                const pageId = browser.slots.get(tab.id)?.page;
                const url = browser.native?.tabs.find((candidate) => candidate.id === pageId)?.url || undefined;
                this.panes[area].push({ tab, index, ...(chat === undefined ? {} : { chat }),
                    ...(page === undefined ? {} : { page }), ...(url === undefined ? {} : { url }) });
                if (this.panes[area].length > MAX_TABS) this.panes[area].shift();
                this.last = area;
            });
        }
    }

    peek(area: ContentAreaId | undefined): { area: ContentAreaId; entry: ClosedTab } | undefined {
        const target = area ?? this.last;
        if (target === undefined) return undefined;
        const entry = this.panes[target].at(-1);
        return entry === undefined ? undefined : { area: target, entry };
    }

    remove(area: ContentAreaId, entry: ClosedTab): void {
        const stack = this.panes[area];
        const index = stack.indexOf(entry);
        if (index !== -1) stack.splice(index, 1);
    }
}
