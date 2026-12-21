import { useRouter } from "../pages/router.tsx";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { pageKindId } from "../pagepane/kinds.ts";
import { pageFramePath } from "../pagepane/resolve-request.ts";
import { pageTabs } from "../pagepane/store.ts";
import { useWorkbench } from "../workbench/context.tsx";
import type { ResolvedLayout } from "../layout/resolve.ts";
import type { WorkbenchState } from "../workbench/state.ts";
import { showToast } from "./toasts.ts";
import { requestPageShow } from "../views/page-show.ts";
import type { SearchTarget } from "./search-items.ts";

export const NOTES_PAGE = "/x/vera.notes/notes";
export const ARTIFACTS_PAGE = "/x/vera.artifacts/artifacts";

export interface PageListing {
    readonly notes: boolean;
    readonly artifacts: boolean;
}

export function usePageListing(): PageListing {
    const pages = usePageLinks().pageServer?.pages ?? [];
    return {
        notes: pages.some((page) => page.path === NOTES_PAGE),
        artifacts: pages.some((page) => page.path === ARTIFACTS_PAGE),
    };
}

interface PendingPage {
    readonly layout: ResolvedLayout;
    readonly tab: string;
}

const pendingPages = new WeakMap<() => WorkbenchState, PendingPage>();

function notesTabArea(state: WorkbenchState, tabId: string): "center" | "rightPane" | undefined {
    for (const area of ["center", "rightPane"] as const) {
        const tab = state.layout.panes[area].tabs.find((candidate) => candidate.id === tabId);
        if (tab === undefined || tab.item !== undefined) continue;
        const path = pageTabs.get(tab.id) ?? (tab.container === pageKindId(NOTES_PAGE) ? NOTES_PAGE : undefined);
        if (path !== undefined && pageFramePath(path) === NOTES_PAGE) return area;
    }
    return undefined;
}

function activeNotesTab(state: WorkbenchState, tabId: string): boolean {
    const area = notesTabArea(state, tabId);
    return area !== undefined && state.layout.panes[area].active === tabId
        && (area !== "rightPane" || state.layout.locations.rightPane.visible);
}

// Opens what a row names. A note opens the Notes page, then asks it to show the note once it listens.
export function useSearchOpen(): (target: SearchTarget, label: string) => void {
    const { navigate, getWorkbench } = useRouter();
    const { layout } = useWorkbench();
    const { pageServer, open } = usePageLinks();
    return (target, label) => {
        const pageAt = (path: string) => pageServer?.pages.find((page) => page.path === path);
        switch (target.kind) {
            case "task":
                navigate({ kind: "arcTask", taskId: target.id });
                return;
            case "project":
                navigate({ kind: "arcTasks", scope: { project: target.key, projectName: label } });
                return;
            case "schedule":
                navigate({ kind: "session", agentId: target.address, title: label });
                return;
            case "artifact": {
                const page = pageAt(ARTIFACTS_PAGE);
                if (page === undefined) return;
                const query = new URLSearchParams({ session: target.sessionId, artifact: target.name });
                open({ page, path: `${ARTIFACTS_PAGE}?${query.toString()}` });
                return;
            }
            case "note": {
                const page = pageAt(NOTES_PAGE);
                if (page === undefined) return;
                const pending = pendingPages.get(getWorkbench);
                const before = getWorkbench().layout;
                const existing = new Set([...before.panes.center.tabs, ...before.panes.rightPane.tabs].map((candidate) => candidate.id));
                const tab = pending?.layout === layout && activeNotesTab(getWorkbench(), pending.tab)
                    ? pending.tab
                    : open({ page, path: NOTES_PAGE });
                if (tab === undefined) return;
                if (!activeNotesTab(getWorkbench(), tab)) {
                    if (!existing.has(tab)) pageTabs.drop([tab]);
                    return;
                }
                pendingPages.set(getWorkbench, { layout, tab });
                void requestPageShow(NOTES_PAGE, { note: target.id }, tab, undefined, () => notesTabArea(getWorkbench(), tab) !== undefined).then((shown) => {
                    if (!shown && activeNotesTab(getWorkbench(), tab)) showToast("Notes did not open that note.", "danger");
                });
                return;
            }
        }
    };
}
