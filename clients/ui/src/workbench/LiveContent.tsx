import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";

import { sessionRouteOf } from "../chat/route.ts";
import { chatTabs } from "../chat/store.ts";
import type { PaneTab } from "../layout/model.ts";
import { GENERIC_PAGE_KIND, pagePathOfKind } from "../pagepane/kinds.ts";
import { pageTabs, usePageTabPath } from "../pagepane/store.ts";
import { pageAt } from "../browser/address.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { currentRoute } from "../pages/routes.ts";
import { useRouter } from "../pages/router.tsx";
import { SessionPage } from "../pages/SessionPage.tsx";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { PageFrame } from "../views/PageFrame.tsx";
import { contentElementId } from "./content-id.ts";
import { useIsShown, useWorkbench } from "./context.tsx";
import { isMovableContent } from "./state.ts";
import { useDrag, type DropTarget } from "./drag.tsx";
import { PaneTabContext, usePublishTabTitle } from "./tab-context.tsx";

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

export function LiveContent({ root, center, rightPane, rightVisible, titlebar = null, rightFrame = null, centerDrop, rightDrop }: LiveContentProps) {
    const router = useRouter();
    const { layout } = useWorkbench();
    const shown = useIsShown("rightPane");
    const boxes = useBoxes(root, center, rightPane, titlebar, rightFrame);
    const current = currentRoute(router.workbench.router);
    const centerTab = router.workbench.layout.center;
    const right = layout.locations.rightPane;
    const { payload } = useDrag();
    const centerVisible = boxes.center !== undefined && boxes.center.width > 0 && boxes.center.height > 0;
    const rightBodyVisible = shown && rightVisible && boxes.rightPane !== undefined && boxes.rightPane.width > 0 && boxes.rightPane.height > 0
        && right.activeTab?.container.id !== CORE_CONTAINERS.browser;
    const shieldCenter = centerVisible && payload?.kind === "tab" && isMovableContent(payload.container);
    const shieldRight = rightBodyVisible && payload?.kind === "center";
    const rightTarget = right.activeTab?.container.id === CORE_CONTAINERS.browser ? boxes.rightHeader : boxes.rightTarget;
    const items: LiveItem[] = [];
    if (centerTab !== undefined && isMovableContent(centerTab.container)) {
        items.push({ tab: centerTab, placement: "center", visible: true });
    }
    if (shown) {
        for (const tab of right.tabs) {
            if (!isMovableContent(tab.container.id)) continue;
            items.push({ tab: { id: tab.id, container: tab.container.id }, placement: "rightPane", visible: rightVisible && tab.id === right.activeTab?.id });
        }
    }

    const byId = new Map(items.map((item) => [item.tab.id, item]));
    const order = useRef<string[]>([]);
    order.current = [...order.current.filter((id) => byId.has(id)), ...items.map((item) => item.tab.id).filter((id) => !order.current.includes(id))];
    const primary = useRef<string | undefined>(undefined);
    if (centerTab?.container === CORE_CONTAINERS.chat && current.kind === "session") primary.current = centerTab.id;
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
        focused.current = focus;
        const target = node.querySelector<HTMLElement>(".composer-input")
            ?? node.querySelector<HTMLElement>("textarea, iframe, [contenteditable='true']")
            ?? node;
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
    }, [router.workbench.focus, boxes]);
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
                return (
                    <div key={id} id={contentElementId(id)} ref={(node) => { if (node === null) nodes.current.delete(id); else nodes.current.set(id, node); }}
                        className="live-content" data-live-content={id} data-placement={item.placement}
                        data-tab-body={item.placement === "rightPane" ? id : undefined}
                        data-container-body={item.placement === "rightPane" ? item.tab.container : undefined}
                        data-view={item.placement === "rightPane" ? item.tab.container : undefined}
                        tabIndex={-1} hidden={!visible} style={boxStyle(box)}>
                        <PaneTabContext.Provider value={id}>
                            {item.tab.container === CORE_CONTAINERS.chat
                                ? <SessionContent tab={item.tab} primary={primary.current === id} center={item.placement === "center"} visible={visible} />
                                : <PageContent tab={item.tab} center={item.placement === "center"} visible={visible} />}
                        </PaneTabContext.Provider>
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
        if (layout.center?.id === tab.id || layout.tabs.some((candidate) => candidate.id === tab.id)) return;
        chatTabs.drop([tab.id]);
    }, [tab.id, getWorkbench]);
    useLayoutEffect(() => {
        if (!center || route.kind !== "session" || entry !== undefined) return;
        const layout = getWorkbench().layout;
        if (layout.center?.id !== tab.id) return;
        const placed = new Set(layout.tabs.map((candidate) => candidate.id));
        placed.add(tab.id);
        chatTabs.addCenter(tab.id, {
            kind: "session", agentId: route.agentId, title: route.title,
            folder: route.workspace, chat: route.chat === true,
        }, placed);
    }, [tab.id, center, route, entry, entries, getWorkbench]);
    if (entry === undefined) return null;
    const session = sessionRouteOf(entry);
    return <div className="chat-view" data-chat={entry.kind}>
        <SessionPage route={session} pane={entry.pane} contentId={tab.id} primary={primary} center={center} visible={visible} kind={entry.kind} />
    </div>;
}

function PageContent({ tab, center, visible }: { readonly tab: PaneTab; readonly center: boolean; readonly visible: boolean }) {
    const { annex } = usePageLinks();
    const route = currentRoute(useRouter().workbench.router);
    const stored = usePageTabPath(tab.id);
    const initial = center && route.kind === "extension" ? route.path : undefined;
    const kindPath = pagePathOfKind(tab.container);
    const shown = stored ?? initial ?? kindPath;
    const page = shown === undefined ? undefined : pageAt(shown, annex?.pages ?? []);
    const path = kindPath ?? page?.path ?? shown?.replace(/[?#].*$/, "");
    const generic = tab.container === GENERIC_PAGE_KIND;
    const title = shown === undefined ? undefined : page?.label ?? (generic ? shown : undefined);
    usePublishTabTitle(title);
    useLayoutEffect(() => {
        if (stored === undefined && initial !== undefined) pageTabs.show(tab.id, initial);
    }, [tab.id, stored, initial]);
    if (path === undefined) return null;
    return <PageFrame path={path} shown={shown} allowUnlisted={generic} visible={visible} center={center} />;
}
