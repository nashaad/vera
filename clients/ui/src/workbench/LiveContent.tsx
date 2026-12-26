import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";

import { sessionRouteOf } from "../chat/route.ts";
import { ChatResidency } from "../chat/residency.ts";
import { chatTabs } from "../chat/store.ts";
import { CONTENT_AREAS, type PaneTab } from "../layout/model.ts";
import type { ResolvedContainer, ResolvedTab } from "../layout/resolve.ts";
import { GENERIC_PAGE_KIND, pagePathOfKind } from "../pagepane/kinds.ts";
import { pageTabs, usePageTabPath, usePageTabReload } from "../pagepane/store.ts";
import { pageAt } from "../browser/address.ts";
import { visibleBrowserTab } from "../browser/visibility.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { currentRoute } from "../pages/routes.ts";
import { MainPage } from "../pages/MainPage.tsx";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../pages/pane-route.ts";
import { useRouter } from "../pages/router.tsx";
import { SessionPage } from "../pages/SessionPage.tsx";
import { projectPanelFits, useProjectPanel, useProjectView } from "../projects/selection.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { isNoteDrag } from "../composer/note-reference.ts";
import { PageFrame } from "../views/PageFrame.tsx";
import { isPageTab } from "../layout/full-page.ts";
import { keepPageShowing, requestPageShow, showKeptPage } from "../views/page-show.ts";
import { contentElementId } from "./content-id.ts";
import { itemRoute } from "./item-registry.ts";
import { PaneContextScopeContext } from "./pane-context.tsx";
import { useIsShown, useWorkbench } from "./context.tsx";
import { useDrag, type DropTarget } from "./drag.tsx";
import { ViewStack } from "./ViewStack.tsx";
import { PaneTabContext, TabShownContext, usePublishTabTitle } from "./tab-context.tsx";

interface Box {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

interface Boxes {
    readonly center?: Box;
    readonly rightPane?: Box;
    readonly centerTarget?: Box;
    readonly rightTarget?: Box;
    readonly rightHeader?: Box;
}

interface LiveContentProps {
    readonly root: HTMLElement | null;
    readonly center: HTMLElement | null;
    readonly rightPane: HTMLElement | null;
    readonly rightVisible: boolean;
    readonly titlebar?: HTMLElement | null;
    readonly rightFrame?: HTMLElement | null;
    readonly centerDrop?: DropTarget;
    readonly rightDrop?: DropTarget;
    readonly platform: string;
}

function boxOf(root: DOMRect, target: HTMLElement | null): Box | undefined {
    if (target === null) return undefined;
    const box = target.getBoundingClientRect();
    return { left: box.left - root.left, top: box.top - root.top, width: box.width, height: box.height };
}

function coveringBox(first: Box | undefined, second: Box | undefined): Box | undefined {
    if (first === undefined || second === undefined) return undefined;
    const left = Math.min(first.left, second.left);
    const top = Math.min(first.top, second.top);
    return {
        left, top,
        width: Math.max(first.left + first.width, second.left + second.width) - left,
        height: Math.max(first.top + first.height, second.top + second.height) - top,
    };
}

function sameBox(a: Box | undefined, b: Box | undefined): boolean {
    return a === b || (a !== undefined && b !== undefined && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);
}

function useBoxes(root: HTMLElement | null, center: HTMLElement | null, rightPane: HTMLElement | null,
    titlebar: HTMLElement | null, rightFrame: HTMLElement | null): Boxes {
    const [boxes, setBoxes] = useState<Boxes>({});
    const update = useCallback((): void => {
        if (root === null) return;
        const rect = root.getBoundingClientRect();
        const centerBox = boxOf(rect, center);
        const next = {
            center: centerBox,
            rightPane: boxOf(rect, rightPane),
            centerTarget: coveringBox(boxOf(rect, titlebar), centerBox),
            rightTarget: boxOf(rect, rightFrame),
            rightHeader: boxOf(rect, rightFrame?.querySelector<HTMLElement>(":scope > .pane-top") ?? null),
        };
        setBoxes((previous) => sameBox(previous.center, next.center) && sameBox(previous.rightPane, next.rightPane)
            && sameBox(previous.centerTarget, next.centerTarget) && sameBox(previous.rightTarget, next.rightTarget)
            && sameBox(previous.rightHeader, next.rightHeader) ? previous : next);
    }, [root, center, rightPane, titlebar, rightFrame]);
    useLayoutEffect(update);
    useLayoutEffect(() => {
        if (root === null) return;
        const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
        for (const node of [root, center, center?.parentElement, center?.parentElement?.parentElement, rightPane, rightPane?.parentElement, titlebar, rightFrame]) {
            if (node !== null && node !== undefined) observer?.observe(node);
        }
        const scrolled = (event: Event): void => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            if ((center !== null && target !== center && target.contains(center))
                || (rightPane !== null && target !== rightPane && target.contains(rightPane))) update();
        };
        root.addEventListener("scroll", scrolled, true);
        window.addEventListener("resize", update);
        return () => {
            observer?.disconnect();
            root.removeEventListener("scroll", scrolled, true);
            window.removeEventListener("resize", update);
        };
    }, [root, center, rightPane, titlebar, rightFrame, update]);
    return boxes;
}

interface LiveItem {
    readonly tab: PaneTab;
    readonly container: ResolvedContainer;
    readonly placement: "center" | "rightPane";
    readonly visible: boolean;
}

interface WaitingForComposer {
    readonly tab: string;
    readonly node: HTMLElement;
    readonly observer: MutationObserver;
}

function boxStyle(box: Box | undefined): CSSProperties | undefined {
    return box === undefined ? undefined : { left: box.left, top: box.top, width: box.width, height: box.height };
}

// Chat panes and the New Chat page both hold a composer that takes note drops.
function takesNotes(tab: ResolvedTab | undefined): boolean {
    if (tab === undefined) return false;
    if (tab.container.id === CORE_CONTAINERS.chat) return true;
    return tab.container.id === ROUTE_PANE_KIND && tab.route?.kind === "home";
}

export function LiveContent({ root, center, rightPane, rightVisible, titlebar = null, rightFrame = null, centerDrop, rightDrop, platform }: LiveContentProps) {
    const router = useRouter();
    const { layout } = useWorkbench();
    const entries = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot);
    const [residency] = useState(() => new ChatResidency());
    const [, wakeResidency] = useState(0);
    const shown = useIsShown("rightPane");
    const boxes = useBoxes(root, center, rightPane, titlebar, rightFrame);
    const current = currentRoute(router.workbench.router);
    const centerPane = router.workbench.layout.panes.center;
    const centerTab = centerPane.tabs.find((tab) => tab.id === centerPane.active);
    const right = layout.panes.rightPane;
    const projectView = useProjectView();
    const panelState = useProjectPanel(projectView?.coordinatorId);
    // The fixed project panel covers the body, so no layout tab may paint over it.
    const projectPanelOpen = projectView !== undefined && current.kind !== "library" && projectPanelFits(panelState, right.activeTab?.id);
    const { payload, sourceArea } = useDrag();
    const centerVisible = boxes.center !== undefined && boxes.center.width > 0 && boxes.center.height > 0;
    const rightBodyVisible = shown && rightVisible && boxes.rightPane !== undefined && boxes.rightPane.width > 0 && boxes.rightPane.height > 0
        && right.activeTab?.container.id !== CORE_CONTAINERS.browser;
    // A note dropped on a chat or on the New Chat page is referenced by that page's composer, so such a pane stays uncovered for it.
    const noteOnChat = payload !== undefined && isNoteDrag(payload);
    const shieldCenter = centerVisible && payload?.kind === "item" && sourceArea !== "center"
        && layout.panes.center.activeTab?.container.id !== CORE_CONTAINERS.browser
        && !(noteOnChat && takesNotes(layout.panes.center.activeTab));
    const shieldRight = rightBodyVisible && payload?.kind === "item" && sourceArea !== "rightPane"
        && !(noteOnChat && takesNotes(right.activeTab));
    const rightTarget = right.activeTab?.container.id === CORE_CONTAINERS.browser ? boxes.rightHeader : boxes.rightTarget;
    const browserTab = visibleBrowserTab(layout, shown && rightVisible);
    // A closed right pane unmounts its views; a chat stays mounted because its watch outlives the pane.
    const rightPaneOpen = shown && rightVisible;
    const items: LiveItem[] = [];
    for (const area of CONTENT_AREAS) {
        const pane = layout.panes[area];
        const stored = router.workbench.layout.panes[area];
        for (const resolved of pane.tabs) {
            if (area === "rightPane" && !rightPaneOpen && resolved.container.id !== CORE_CONTAINERS.chat) continue;
            const tab = stored.tabs.find((candidate) => candidate.id === resolved.id);
            if (tab === undefined) continue;
            items.push({ tab, container: resolved.container, placement: area,
                visible: resolved.id === pane.activeTab?.id && (area === "center" ? current.kind !== "library" : shown && rightVisible)
                    && !(area === "rightPane" && projectPanelOpen) });
        }
    }

    useLayoutEffect(() => {
        const chats = items.flatMap((item) => {
            const entry = entries.get(item.tab.id);
            return entry === undefined || entry.kind === "sidekick" ? [] : [{
                id: item.tab.id,
                visible: item.visible,
                preferMain: item.placement === "center",
            }];
        });
        const update = residency.update(chats, Date.now());
        chatTabs.setResidents(update.panes);
        if (update.nextExpiry === undefined) return undefined;
        const timer = setTimeout(() => wakeResidency((value) => value + 1), Math.max(0, update.nextExpiry - Date.now()));
        return () => clearTimeout(timer);
    });

    const byId = new Map(items.map((item) => [item.tab.id, item]));
    const order = useRef<string[]>([]);
    order.current = [...order.current.filter((id) => byId.has(id)), ...items.map((item) => item.tab.id).filter((id) => !order.current.includes(id))];
    const primary = useRef<string | undefined>(undefined);
    const focusedTab = router.workbench.focus === undefined ? undefined : byId.get(router.workbench.focus.tab)?.tab;
    if (focusedTab?.container === CORE_CONTAINERS.chat) primary.current = focusedTab.id;
    else if (centerTab?.container === CORE_CONTAINERS.chat && current.kind === "session") primary.current = centerTab.id;
    else if (primary.current !== undefined && !byId.has(primary.current)) primary.current = undefined;

    const nodes = useRef(new Map<string, HTMLDivElement>());
    const focused = useRef<typeof router.workbench.focus>(undefined);
    const waitingForComposer = useRef<WaitingForComposer | undefined>(undefined);
    useLayoutEffect(() => {
        const focus = router.workbench.focus;
        if (focus === undefined) {
            waitingForComposer.current?.observer.disconnect();
            waitingForComposer.current = undefined;
            return;
        }
        if (focused.current === focus) return;
        waitingForComposer.current?.observer.disconnect();
        waitingForComposer.current = undefined;
        const node = nodes.current.get(focus.tab);
        if (node === undefined || node.hidden) return;
        const control = node.querySelector<HTMLElement>(".composer-input")
            ?? node.querySelector<HTMLElement>("textarea, iframe, [contenteditable='true']");
        if (control === null && node.dataset.containerBody === CORE_CONTAINERS.chat) return;
        focused.current = focus;
        const target = control ?? node;
        if (target.matches("textarea:disabled")) {
            node.focus({ preventScroll: true });
            const Observer = node.ownerDocument.defaultView?.MutationObserver;
            if (Observer === undefined) return;
            const observer = new Observer(() => {
                if (!node.isConnected || node.hidden || node.ownerDocument.activeElement !== node) {
                    observer.disconnect();
                    if (waitingForComposer.current?.observer === observer) waitingForComposer.current = undefined;
                } else if (!target.matches(":disabled")) {
                    observer.disconnect();
                    if (waitingForComposer.current?.observer === observer) waitingForComposer.current = undefined;
                    target.focus({ preventScroll: true });
                }
            });
            waitingForComposer.current = { tab: focus.tab, node, observer };
            observer.observe(target, { attributes: true, attributeFilter: ["disabled"] });
            return;
        }
        target.focus({ preventScroll: true });
    }, [router.workbench.focus, boxes, entries]);
    useLayoutEffect(() => {
        const waiting = waitingForComposer.current;
        if (waiting !== undefined && (nodes.current.get(waiting.tab) !== waiting.node || waiting.node.hidden)) {
            waiting.observer.disconnect();
            waitingForComposer.current = undefined;
        }
    });
    useEffect(() => () => waitingForComposer.current?.observer.disconnect(), []);

    return (
        <div className="live-content-layer">
            {order.current.map((id) => {
                const item = byId.get(id);
                if (item === undefined) return null;
                const box = boxes[item.placement];
                const visible = item.visible && box !== undefined;
                const placeholder = visible && item.tab.container === CORE_CONTAINERS.browser && item.tab.id !== browserTab;
                return (
                    <div key={id} id={contentElementId(id)} ref={(node) => { if (node === null) nodes.current.delete(id); else nodes.current.set(id, node); }}
                        className="live-content" data-live-content={id} data-placement={item.placement}
                        data-tab-body={id}
                        data-container-body={item.tab.container}
                        data-view={item.tab.container}
                        tabIndex={-1} hidden={!visible} style={boxStyle(box)}>
                        <PaneTabContext.Provider value={id}>
                            <TabShownContext.Provider value={visible && !placeholder}>
                                {item.tab.container === CORE_CONTAINERS.chat
                                    ? <SessionContent tab={item.tab} primary={primary.current === id} center={item.placement === "center"} visible={visible} />
                                    : item.tab.container === GENERIC_PAGE_KIND || pagePathOfKind(item.tab.container) !== undefined
                                        ? <PageContent tab={item.tab} center={item.placement === "center"} visible={visible} />
                                        : item.tab.container === ROUTE_PANE_KIND || item.tab.container === SETTINGS_PANE_KIND
                                            ? item.tab.route === undefined ? null : <MainPage route={item.tab.route} platform={platform} standaloneTask visible={visible} tabId={item.placement === "center" ? undefined : id} />
                                            : <ViewStack container={item.container} tab={id} active={visible && !placeholder} />}
                            </TabShownContext.Provider>
                        </PaneTabContext.Provider>
                        {placeholder ? <button type="button" className="view-empty" data-browser-placeholder={id}
                            onClick={() => router.dispatchLayout({ type: "activateTab", tab: id })}>Select Browser tab</button> : null}
                    </div>
                );
            })}
            {shieldCenter ? <div className="content-drag-shield" data-content-shield="center" data-content-drop-region="center"
                style={boxStyle(boxes.center)} {...centerDrop?.props} /> : null}
            {shieldRight ? <div className="content-drag-shield" data-content-shield="rightPane" data-content-drop-region="rightPane"
                style={boxStyle(boxes.rightPane)} {...rightDrop?.props} /> : null}
            {centerDrop?.active && centerVisible && boxes.centerTarget !== undefined
                ? <div className="content-drop-outline" data-content-drop-outline="center" data-drop={centerDrop.over ? "over" : "available"}
                    aria-hidden="true" style={boxStyle(boxes.centerTarget)} /> : null}
            {rightDrop?.active && rightVisible && rightTarget !== undefined && rightTarget.width > 0 && rightTarget.height > 0
                ? <div className="content-drop-outline" data-content-drop-outline="rightPane" data-drop={rightDrop.over ? "over" : "available"}
                    aria-hidden="true" style={boxStyle(rightTarget)} /> : null}
        </div>
    );
}

function SessionContent({ tab, primary, center, visible }: { readonly tab: PaneTab; readonly primary: boolean; readonly center: boolean; readonly visible: boolean }) {
    const router = useRouter();
    const route = currentRoute(router.workbench.router);
    const entries = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot);
    const entry = entries.get(tab.id);
    const { getWorkbench } = router;
    useLayoutEffect(() => () => {
        const layout = getWorkbench().layout;
        if (CONTENT_AREAS.some((area) => layout.panes[area].tabs.some((candidate) => candidate.id === tab.id))) return;
        chatTabs.drop([tab.id]);
    }, [tab.id, getWorkbench]);
    useLayoutEffect(() => {
        if (entry !== undefined) return;
        const layout = getWorkbench().layout;
        const area = CONTENT_AREAS.find((candidate) => layout.panes[candidate].tabs.some((item) => item.id === tab.id));
        if (area === undefined) return;
        const saved = tab.session;
        const legacy = center && layout.panes.center.active === tab.id && route.kind === "session" ? route : undefined;
        if (saved === undefined && legacy === undefined) return;
        const seed = saved !== undefined
            ? { ...saved, folder: saved.folder, ...(saved.kind === "help" ? { helpConfirmed: true as const } : {}) }
            : { kind: "session" as const, agentId: legacy!.agentId, title: legacy!.title, folder: legacy!.workspace, chat: legacy!.chat === true };
        const placed = new Set(CONTENT_AREAS.flatMap((candidate) => layout.panes[candidate].tabs.map((item) => item.id)));
        if (area === "center") chatTabs.addCenter(tab.id, seed, placed);
        else chatTabs.add(tab.id, seed);
    }, [tab.id, center, route, entry, entries, getWorkbench]);
    if (entry?.pane === undefined) return null;
    const session = sessionRouteOf(entry);
    return <div className="chat-view" data-chat={entry.kind}>
        <SessionPage route={session} pane={entry.pane} contentId={tab.id} primary={primary} center={center} visible={visible} kind={entry.kind} />
    </div>;
}

function PageContent({ tab, center, visible }: { readonly tab: PaneTab; readonly center: boolean; readonly visible: boolean }) {
    const { pageServer } = usePageLinks();
    const workbench = useRouter().workbench;
    const route = currentRoute(workbench.router);
    const stored = usePageTabPath(tab.id);
    const reload = usePageTabReload(tab.id);
    const initial = center && workbench.layout.panes.center.active === tab.id && route.kind === "extension" ? route.path : undefined;
    const kindPath = pagePathOfKind(tab.container);
    const shown = stored ?? initial ?? kindPath;
    const page = shown === undefined ? undefined : pageAt(shown, pageServer?.pages ?? []);
    const path = kindPath ?? page?.path ?? shown?.replace(/[?#].*$/, "");
    const generic = tab.container === GENERIC_PAGE_KIND;
    const title = shown === undefined ? undefined : page?.label ?? (generic ? shown : undefined);
    const previous = useRef({ visible, path, type: tab.item?.type, id: tab.item?.id, focus: workbench.focus });
    usePublishTabTitle(title);
    useLayoutEffect(() => {
        if (stored === undefined && initial !== undefined) pageTabs.show(tab.id, initial);
    }, [tab.id, stored, initial]);
    // Back or Forward reached a place this tab's page recorded; the frame stays and the page shows it.
    useEffect(() => {
        if (!center || route.kind !== "extension" || route.tab !== tab.id || pageTabs.place(tab.id) === route.path) return;
        pageTabs.visit(tab.id, route.path);
        const at = route.path.indexOf("?");
        const query = Object.fromEntries(new URLSearchParams(at < 0 ? "" : route.path.slice(at + 1)));
        void requestPageShow(route.path, query, tab.id, undefined, undefined, true);
    }, [route]);
    useEffect(() => {
        if (!visible || path === undefined || tab.item === undefined) return;
        const target = itemRoute(tab.item.type, tab.item.id);
        if (target?.kind !== "pageServerItem" || target.path !== path) return;
        return keepPageShowing(path, target.query, tab.id);
    }, [visible, path, tab.id, tab.item?.type, tab.item?.id]);
    useEffect(() => {
        const before = previous.current;
        const focus = workbench.focus;
        previous.current = { visible, path, type: tab.item?.type, id: tab.item?.id, focus };
        if (!visible || !before.visible || path === undefined || path !== before.path
            || tab.item?.type !== before.type || tab.item?.id !== before.id
            || focus === before.focus || focus?.tab !== tab.id || focus.item !== true) return;
        showKeptPage(path, tab.id);
    }, [visible, path, tab.id, tab.item?.type, tab.item?.id, workbench.focus]);
    if (path === undefined) return null;
    return <PaneContextScopeContext.Provider value={{ tab: tab.id, view: tab.container }}>
        <PageFrame path={path} shown={shown} allowUnlisted={generic} visible={visible} center={center} restart={reload}
            fullPage={center && isPageTab(tab)} />
    </PaneContextScopeContext.Provider>;
}
