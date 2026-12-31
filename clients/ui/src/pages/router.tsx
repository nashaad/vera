import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { browserSlots } from "../browser/slots.ts";
import { nativeCommand } from "../browser/native.ts";
import { chatTabs } from "../chat/store.ts";
import { pageTabs } from "../pagepane/store.ts";
import { ClosedTabs } from "../workbench/closed-tabs.ts";
import { registerLayoutCommands } from "../commands/layout-commands.ts";
import { closeProjectPaneView, closesProjectThread, projectViewCoversTabs } from "../projects/close-pane-view.ts";
import { cycleSidebarSession } from "../views/sidebar-session-cycle.ts";
import { registerNavigationCommands } from "../commands/navigation-commands.ts";
import { isPageTab } from "../layout/full-page.ts";
import type { LayoutAction } from "../layout/reducer.ts";
import { CONTENT_AREAS, MAX_TABS, type ContentAreaId, type PaneTab } from "../layout/model.ts";
import type { CommandRegistry } from "../commands/registry.ts";
import { ArcDraftWarning } from "./arc/ArcDraftWarning.tsx";
import { discardArcDraft } from "./arc/draft-guard.ts";
import { EndSidekickSheet } from "../chat/EndSidekickSheet.tsx";
import { endingSidekick, hasTab, type EndingSidekick } from "../chat/ending.ts";
import { arcWorkbenchNeedsWarning, removedDirtyArcTabs } from "./arc/guard-navigation.ts";
import { writeStoredSessionRoute } from "./session-storage.ts";
import { fullPageShown, storedWorkbenchSession, type MoveToCenter, type MoveToSide, type PageVisit, type WorkbenchAction, type WorkbenchState } from "../workbench/state.ts";
import {
    currentRoute,
    lastSession,
    type ArcListRoute,
    type Route,
    type RouterAction,
    type SessionRoute,
} from "./routes.ts";

export interface Router {
    readonly commands: CommandRegistry;
    readonly workbench: WorkbenchState;
    readonly getWorkbench: () => WorkbenchState;
    readonly moveContent: (action: MoveToCenter | MoveToSide) => void;
    readonly canMoveContent: (action: MoveToCenter | MoveToSide) => boolean;
    readonly dispatchLayout: (action: LayoutAction) => void;
    readonly dropItem: (item: { readonly type: string; readonly id: string }, area: ContentAreaId, index?: number) => void;
    readonly canDropItem: (item: { readonly type: string; readonly id: string }, area: ContentAreaId, index?: number) => boolean;
    // False when the right pane cannot show a task, such as when its page container is hidden.
    readonly canPreviewTask: (taskId: string) => boolean;
    readonly route: Route;
    readonly canBack: boolean;
    readonly canForward: boolean;
    readonly lastSession: SessionRoute | undefined;
    readonly navigate: (route: Route) => void;
    // Opens an Arc list page: the sidebar entry with no route, or a route in the center or in a right-pane tab.
    readonly visitArc: (route?: ArcListRoute, tab?: string) => void;
    readonly missingRestoredSession: (agentId: string) => void;
    readonly recordPageVisit: (visit: Omit<PageVisit, "type">) => void;
}

const RouterContext = createContext<Router | undefined>(undefined);

export function useRouter(): Router {
    const router = useContext(RouterContext);
    if (router === undefined) throw new Error("A page needs a RouterProvider.");
    return router;
}

export interface RouterProviderProps {
    readonly commands: CommandRegistry;
    readonly loaded: boolean;
    readonly workbench: WorkbenchState;
    readonly restoredSessionId: string | undefined;
    readonly dispatchWorkbench: (action: WorkbenchAction) => void;
    readonly getWorkbench: () => WorkbenchState;
    readonly proposeWorkbench: (action: WorkbenchAction) => WorkbenchState;
    readonly children: ReactNode;
}

function closesTab(action: WorkbenchAction): boolean {
    return action.type === "layout" && (action.action.type === "closeActiveTab"
        || (action.action.type === "closeTab" && action.action.automatic !== true));
}

// A tab the app closes because what it showed is gone; nobody is asked about it.
function closedByApp(action: WorkbenchAction): boolean {
    return action.type === "layout" && action.action.type === "closeTab" && action.action.automatic === true;
}

// An open or move into a full center drops a tab to make room; it is offered for reopen like a closed one.
// Layout actions that hide a kind drop tabs too, and those are not.
function replacesTab(action: WorkbenchAction): boolean {
    if (action.type === "pageVisit") return false;
    if (action.type !== "layout") return true;
    return action.action.type === "openTab" || action.action.type === "restoreTab" || action.action.type === "moveTabToPane";
}

export function RouterProvider({ commands, loaded, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, children }: RouterProviderProps) {
    const restored = useRef<string | undefined>(undefined);
    const initialized = useRef(false);
    if (loaded && !initialized.current) {
        initialized.current = true;
        restored.current = restoredSessionId;
    }
    const entries = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot, chatTabs.snapshot);
    const rightAllowed = useRef(!fullPageShown(workbench));
    rightAllowed.current = !fullPageShown(workbench);
    const [pending, setPending] = useState<WorkbenchAction | undefined>();
    const [ending, setEnding] = useState<EndingSidekick & { readonly action: WorkbenchAction }>();
    const [closedTabs] = useState(() => new ClosedTabs());
    const reopening = useRef(false);
    const reopenQueue = useRef<ContentAreaId[]>([]);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; reopenQueue.current.length = 0; };
    }, []);
    const apply = useCallback((action: WorkbenchAction) => {
        if (action.type === "router" && action.action.type === "navigate") restored.current = undefined;
        if (closesTab(action) || replacesTab(action)) closedTabs.record(getWorkbench(), proposeWorkbench(action));
        dispatchWorkbench(action);
    }, [closedTabs, dispatchWorkbench, getWorkbench, proposeWorkbench]);
    // Closing a side chat deletes it, so the action that would close one waits for an answer.
    const applyOrAsk = useCallback((action: WorkbenchAction) => {
        const sidekick = closedByApp(action) ? undefined : endingSidekick(getWorkbench(), proposeWorkbench(action));
        if (sidekick === undefined) {
            apply(action);
            return;
        }
        // "The active tab" can change before the answer, so hold on to the tab itself.
        const held: WorkbenchAction = action.type === "layout" && action.action.type === "closeActiveTab"
            ? { type: "layout", action: { type: "closeTab", tab: sidekick.tab } }
            : action;
        setEnding({ ...sidekick, action: held });
    }, [apply, getWorkbench, proposeWorkbench]);
    const request = useCallback((action: WorkbenchAction) => {
        const proposed = proposeWorkbench(action);
        const current = getWorkbench();
        if (proposed === current) return;
        if (arcWorkbenchNeedsWarning(current, proposed)) {
            setPending(action);
            return;
        }
        applyOrAsk(action);
    }, [applyOrAsk, getWorkbench, proposeWorkbench]);
    const navigate = useCallback((action: RouterAction) => request({ type: "router", action }), [request]);
    const guardedLayout = useCallback((action: LayoutAction) => request({ type: "layout", action }), [request]);
    const moveContent = useCallback((action: MoveToCenter | MoveToSide) => request(action), [request]);
    const canMoveContent = useCallback((action: MoveToCenter | MoveToSide) => proposeWorkbench(action) !== getWorkbench(), [getWorkbench, proposeWorkbench]);
    const dropItem = useCallback((item: { readonly type: string; readonly id: string }, area: ContentAreaId, index?: number) => {
        request({ type: "openItem", itemType: item.type, id: item.id, area, index });
    }, [request]);
    const canDropItem = useCallback((item: { readonly type: string; readonly id: string }, area: ContentAreaId, index?: number) =>
        proposeWorkbench({ type: "openItem", itemType: item.type, id: item.id, area, index }) !== getWorkbench(), [getWorkbench, proposeWorkbench]);
    const reopenTab = useCallback((requested: ContentAreaId | undefined) => {
        const current = getWorkbench();
        if (requested === "rightPane" && !current.layout.locations.rightPane.visible) return;
        const closed = proposeWorkbench({ type: "layout", action: { type: "closeActiveTab" } });
        const fallback = CONTENT_AREAS.find((area) => closed.layout.panes[area].tabs.length < current.layout.panes[area].tabs.length);
        const chosen = closedTabs.peek(requested ?? fallback);
        if (chosen === undefined || reopenQueue.current.length >= MAX_TABS * CONTENT_AREAS.length) return;
        reopenQueue.current.push(chosen.area);
        if (reopening.current) return;
        reopening.current = true;
        void (async () => {
            try {
                while (mounted.current && reopenQueue.current.length > 0) {
                    const area = reopenQueue.current.shift()!;
                    if (area === "rightPane" && !getWorkbench().layout.locations.rightPane.visible) continue;
                    const entry = closedTabs.peek(area)?.entry;
                    if (entry === undefined) continue;
                    const id = `tab.restore-${crypto.randomUUID()}`;
                    const seed = entry.chat;
                    const tab: PaneTab = { ...entry.tab, id, ...(seed === undefined ? {} : { session: {
                        kind: seed.kind === "help" ? "help" as const : "session" as const,
                        agentId: seed.agentId, title: seed.title, ...(seed.folder === undefined ? {} : { folder: seed.folder }), chat: seed.chat,
                    } }) };
                    const action: WorkbenchAction = { type: "layout", action: { type: "restoreTab", area, tab, index: entry.index } };
                    if (proposeWorkbench(action) === getWorkbench()) continue;
                    const place = (): boolean => {
                        if (entry.page !== undefined) pageTabs.show(id, entry.page);
                        if (seed !== undefined) {
                            const layout = getWorkbench().layout;
                            const placed = new Set(CONTENT_AREAS.flatMap((part) => layout.panes[part].tabs.map((item) => item.id)));
                            if (!placed.has(entry.tab.id)) chatTabs.drop([entry.tab.id]);
                            const added = area === "center" ? chatTabs.addCenter(id, seed, placed) : chatTabs.add(id, seed);
                            if (added === undefined) { pageTabs.drop([id]); return false; }
                        }
                        request(action);
                        const placed = getWorkbench().layout.panes[area].tabs.some((item) => item.id === id);
                        if (placed) closedTabs.remove(area, entry);
                        else { chatTabs.drop([id]); pageTabs.drop([id]); }
                        return placed;
                    };
                    if (entry.url === undefined) { place(); continue; }
                    browserSlots.claim();
                    try {
                        const oldPage = browserSlots.slot(entry.tab.id).page;
                        const layout = getWorkbench().layout;
                        if (oldPage !== undefined && !CONTENT_AREAS.some((part) => layout.panes[part].tabs.some((item) => item.id === entry.tab.id))) {
                            await nativeCommand("close", oldPage);
                        }
                        const answer = await nativeCommand("open", entry.url);
                        if (answer?.opened === undefined) continue;
                        let placed = false;
                        if (mounted.current && proposeWorkbench(action) !== getWorkbench()) {
                            flushSync(() => {
                                browserSlots.bind(id, answer.opened!);
                                placed = place();
                                if (!placed) browserSlots.drop([id]);
                            });
                        }
                        if (!placed) await nativeCommand("close", answer.opened);
                    } finally {
                        browserSlots.release();
                    }
                }
            } finally {
                reopening.current = false;
            }
        })();
    }, [closedTabs, getWorkbench, proposeWorkbench, request]);
    useEffect(() => registerLayoutCommands(commands, guardedLayout, undefined, () => rightAllowed.current, reopenTab, {
        rightPaneShown: () => rightAllowed.current && getWorkbench().layout.locations.rightPane.visible,
        centerHasSeveralTabs: () => getWorkbench().layout.panes.center.tabs.filter((tab) => !isPageTab(tab)).length > 1,
        cycleSidebar: cycleSidebarSession,
    }, {
        coversTabs: projectViewCoversTabs,
        picksThread: () => closesProjectThread(
            proposeWorkbench({ type: "layout", action: { type: "closeActiveTab" } }).layout.panes.rightPane.tabs),
        close: () => closeProjectPaneView(guardedLayout,
            (action) => proposeWorkbench({ type: "layout", action }).layout.panes.rightPane.active),
    }), [commands, guardedLayout, reopenTab, getWorkbench, proposeWorkbench]);
    useEffect(() => registerNavigationCommands(commands, navigate), [commands, navigate]);
    useEffect(() => {
        if (!loaded) return;
        const route = currentRoute(workbench.router);
        writeStoredSessionRoute(storedWorkbenchSession(workbench));
        if (restored.current !== undefined && (route.kind !== "session" || route.agentId !== restored.current)) restored.current = undefined;
    }, [loaded, workbench]);
    const missingRestoredSession = useCallback((agentId: string) => {
        if (restored.current !== agentId) return;
        restored.current = undefined;
        request({ type: "router", action: { type: "reset" } });
    }, [request]);
    const recordPageVisit = useCallback((visit: Omit<PageVisit, "type">) => dispatchWorkbench({ type: "pageVisit", ...visit }), [dispatchWorkbench]);
    const visitArc = useCallback((route?: ArcListRoute, tab?: string) => request({
        type: "arcVisit",
        ...(route === undefined ? {} : { route }),
        ...(tab === undefined ? {} : { tab }),
    }), [request]);
    const router = useMemo<Router>(() => ({
        commands,
        workbench,
        getWorkbench,
        moveContent,
        canMoveContent,
        dispatchLayout: guardedLayout,
        dropItem,
        canDropItem,
        canPreviewTask: (taskId) => proposeWorkbench({ type: "layout", action: { type: "previewTask", taskId } }).layout.preview !== undefined,
        route: currentRoute(workbench.router),
        canBack: proposeWorkbench({ type: "router", action: { type: "back" } }) !== getWorkbench(),
        canForward: proposeWorkbench({ type: "router", action: { type: "forward" } }) !== getWorkbench(),
        lastSession: lastSession(workbench.router),
        navigate: (route) => navigate({ type: "navigate", route }),
        visitArc,
        missingRestoredSession,
        recordPageVisit,
    }), [commands, workbench, getWorkbench, proposeWorkbench, moveContent, canMoveContent, guardedLayout, dropItem, canDropItem, missingRestoredSession, recordPageVisit, navigate, visitArc, entries]);
    return <RouterContext.Provider value={router}>
        {children}
        {pending === undefined ? null : <ArcDraftWarning title="Leave task?" tabs={removedDirtyArcTabs(workbench, proposeWorkbench(pending))} onCancel={() => setPending(undefined)} onDiscard={() => {
            const proposed = proposeWorkbench(pending);
            const current = getWorkbench();
            if (proposed === current) {
                setPending(undefined);
                return;
            }
            const removed = removedDirtyArcTabs(current, proposed);
            if (removed.size > 0 && !discardArcDraft(removed)) return;
            setPending(undefined);
            applyOrAsk(pending);
        }} />}
        {ending === undefined || !hasTab(workbench, ending.tab) ? null : <EndSidekickSheet title={ending.title} onCancel={() => setEnding(undefined)} onConfirm={() => {
            setEnding(undefined);
            apply(ending.action);
        }} />}
    </RouterContext.Provider>;
}
