import { useEffect, useRef, useState } from "react";

import { enqueuePaneContexts, enqueuePaneDraft, type PaneContextItem } from "../composer/pane-context.ts";
import { chatTabs } from "../chat/store.ts";
import type { ContentAreaId } from "../layout/model.ts";
import type { ResolvedLayout } from "../layout/resolve.ts";
import { useRouter } from "../pages/router.tsx";
import { sameRoute } from "../pages/routes.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { useWorkbench } from "./context.tsx";
import { paneContextProvider, subscribePaneDrafts, usePaneContextVersion, type PaneContextScope } from "./pane-context.tsx";

function visibleViews(layout: ResolvedLayout, area: ContentAreaId): readonly string[] {
    const pane = layout.panes[area];
    if ((area === "rightPane" && !layout.locations.rightPane.visible) || pane.activeTab === undefined) return [];
    const shown = pane.activeTab.container.views.filter((view) => !view.hidden);
    return shown.filter((view) => shown.length === 1 || !view.collapsed).map((view) => view.id);
}

function isVisibleScope(layout: ResolvedLayout, area: ContentAreaId, scope: PaneContextScope): boolean {
    return layout.panes[area].activeTab?.id === scope.tab && visibleViews(layout, area).includes(scope.view)
        && document.visibilityState !== "hidden";
}

function targetFor(layout: ResolvedLayout, area: ContentAreaId): string {
    const other: ContentAreaId = area === "center" ? "rightPane" : "center";
    const tab = layout.panes[other].activeTab;
    if (tab?.container.id !== CORE_CONTAINERS.chat) return "new";
    const entry = chatTabs.get(tab.id);
    return entry === undefined ? "new" : `session:${entry.agentId}`;
}

export function PaneContextAction({ area = "rightPane" }: { readonly area?: ContentAreaId }) {
    const { layout } = useWorkbench();
    const router = useRouter();
    const latest = useRef({ layout, router });
    latest.current = { layout, router };
    const [notice, setNotice] = useState<string | undefined>();
    const [busy, setBusy] = useState(false);
    const request = useRef(0);
    usePaneContextVersion();
    const tab = layout.panes[area].activeTab?.id;
    const scopes = tab === undefined ? [] : visibleViews(layout, area).map((view) => ({ tab, view }));
    const available = scopes.filter((scope) => paneContextProvider(scope) !== undefined);

    useEffect(() => subscribePaneDrafts((scope, text) => {
        const current = latest.current;
        if (!isVisibleScope(current.layout, area, scope)) return;
        const target = targetFor(current.layout, area);
        if (!enqueuePaneDraft(target, text)) {
            setNotice("Could not add this draft to the composer.");
            return;
        }
        setNotice(undefined);
        if (target === "new" && current.router.route.kind !== "home") current.router.navigate({ kind: "home" });
    }), [area]);

    useEffect(() => () => { request.current += 1; }, []);

    const add = async (): Promise<void> => {
        const initial = latest.current;
        const selected = available.map((scope) => ({ scope, provider: paneContextProvider(scope) }));
        if (selected.length === 0 || selected.some(({ provider }) => provider === undefined)) return;
        const serial = ++request.current;
        setBusy(true);
        setNotice(undefined);
        try {
            const items: PaneContextItem[] = [];
            for (const { provider } of selected) {
                const item = await provider!();
                if (item !== undefined) items.push(item);
            }
            const current = latest.current;
            if (serial !== request.current || !sameRoute(initial.router.route, current.router.route)
                || targetFor(initial.layout, area) !== targetFor(current.layout, area)
                || selected.some(({ scope, provider }) => !isVisibleScope(current.layout, area, scope) || paneContextProvider(scope) !== provider)) return;
            if (items.length === 0) {
                setNotice("There is no item to add from this tab.");
                return;
            }
            const target = targetFor(current.layout, area);
            if (!enqueuePaneContexts(target, items)) {
                setNotice("This context is too large or the composer has too many pending items.");
                return;
            }
            if (target === "new" && current.router.route.kind !== "home") current.router.navigate({ kind: "home" });
        } catch (error) {
            if (serial === request.current) setNotice(error instanceof Error ? error.message : "Could not add this item to context.");
        } finally {
            if (serial === request.current) setBusy(false);
        }
    };

    if (available.length === 0 && notice === undefined) return null;
    return (
        <div className="pane-context-control">
            {available.length > 0 ? (
                <button type="button" className="pane-context-action" disabled={busy} onClick={() => void add()}>
                    Add to context
                </button>
            ) : null}
            {notice === undefined ? null : <div className="pane-context-notice" role="alert">{notice}</div>}
        </div>
    );
}
