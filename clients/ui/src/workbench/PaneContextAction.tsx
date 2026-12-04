import { useEffect, useRef, useState } from "react";

import { enqueuePaneContexts, enqueuePaneDraft, type PaneContextItem } from "../composer/pane-context.ts";
import type { ResolvedLocation } from "../layout/resolve.ts";
import { useRouter } from "../pages/router.tsx";
import { sameRoute, type Route } from "../pages/routes.ts";
import { useWorkbench } from "./context.tsx";
import { paneContextProvider, subscribePaneDrafts, usePaneContextVersion, type PaneContextScope } from "./pane-context.tsx";

function visibleViews(location: ResolvedLocation): readonly string[] {
    if (!location.visible || location.activeTab === undefined) return [];
    const shown = location.activeTab.container.views.filter((view) => !view.hidden);
    return shown.filter((view) => shown.length === 1 || !view.collapsed).map((view) => view.id);
}

function isVisibleScope(location: ResolvedLocation, scope: PaneContextScope): boolean {
    return location.activeTab?.id === scope.tab && visibleViews(location).includes(scope.view)
        && document.visibilityState !== "hidden";
}

function targetFor(route: Route): string {
    return route.kind === "session" ? `session:${route.agentId}` : "new";
}

export function PaneContextAction() {
    const { layout } = useWorkbench();
    const router = useRouter();
    const latest = useRef({ layout, router });
    latest.current = { layout, router };
    const [notice, setNotice] = useState<string | undefined>();
    const [busy, setBusy] = useState(false);
    const request = useRef(0);
    usePaneContextVersion();
    const location = layout.locations.rightPane;
    const tab = location.activeTab?.id;
    const scopes = tab === undefined ? [] : visibleViews(location).map((view) => ({ tab, view }));
    const available = scopes.filter((scope) => paneContextProvider(scope) !== undefined);

    useEffect(() => subscribePaneDrafts((scope, text) => {
        const current = latest.current;
        if (current.router.route.kind === "settings" || !isVisibleScope(current.layout.locations.rightPane, scope)) return;
        if (!enqueuePaneDraft(targetFor(current.router.route), text)) {
            setNotice("Could not add this draft to the composer.");
            return;
        }
        setNotice(undefined);
        if (current.router.route.kind !== "session" && current.router.route.kind !== "home") {
            current.router.navigate({ kind: "home" });
        }
    }), []);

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
            if (serial !== request.current || current.router.route.kind === "settings" || !sameRoute(initial.router.route, current.router.route)
                || selected.some(({ scope, provider }) => !isVisibleScope(current.layout.locations.rightPane, scope) || paneContextProvider(scope) !== provider)) return;
            if (items.length === 0) {
                setNotice("There is no item to add from this tab.");
                return;
            }
            const target = targetFor(current.router.route);
            if (!enqueuePaneContexts(target, items)) {
                setNotice("This context is too large or the composer has too many pending items.");
                return;
            }
            if (current.router.route.kind !== "session" && current.router.route.kind !== "home") {
                current.router.navigate({ kind: "home" });
            }
        } catch (error) {
            if (serial === request.current) setNotice(error instanceof Error ? error.message : "Could not add this item to context.");
        } finally {
            if (serial === request.current) setBusy(false);
        }
    };

    return (
        <div className="pane-context-control">
            <button type="button" className="pane-context-action" disabled={busy || available.length === 0} onClick={() => void add()}>
                Add to context
            </button>
            {notice === undefined ? null : <div className="pane-context-notice" role="alert">{notice}</div>}
        </div>
    );
}
