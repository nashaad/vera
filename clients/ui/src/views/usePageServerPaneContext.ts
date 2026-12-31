import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../../src/attachments/file-limits.ts";
import { NOTES_PAGE_PATH } from "../../../../extensions/notes/desktop-placement.ts";
import { isVeraPageArea, pageTargetQuery } from "../../../../src/sdk/page-open.ts";
import { pageTabs } from "../pagepane/store.ts";
import type { ServedPagesAnswer } from "../protocol/bridge.ts";
import { openListedPage } from "../pagepane/open.ts";
import { pageFramePath, resolvePageRequest } from "../pagepane/resolve-request.ts";
import { isUnsavedNotePlace } from "../workbench/notes-open.ts";
import { useWorkbench } from "../workbench/context.tsx";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { useRouter } from "../pages/router.tsx";
import { requestPaneDraft, usePaneContextProvider, usePaneContextScope } from "../workbench/pane-context.tsx";
import { searchKindOf } from "../overlays/search-kinds.ts";
import { openSearchOn, searchOptionsOf } from "../overlays/search-start.ts";
import { listenForPageShow, type PageShowQuery } from "./page-show.ts";
import { registerFocusedTabClose } from "../commands/focused-tab-close.ts";
import { frameDragItem, nextFrameDragSequence, useOptionalDrag } from "../workbench/drag.tsx";
import { chatTabs } from "../chat/store.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { paneDraftAvailable } from "../workbench/pane-draft.ts";
import { pageFocusEnded, setPageFocus } from "./page-focus.ts";

const CHANNEL = "vera-pane-context-v1";
const REQUEST_TIMEOUT_MS = 10_000;
const encoder = new TextEncoder();

interface FrameIdentity {
    readonly identity: string;
    readonly generation: number;
    readonly documentGeneration: number;
}

interface PendingRequest {
    readonly id: string;
    readonly timer: ReturnType<typeof setTimeout>;
    readonly identity: FrameIdentity;
    readonly resolve: (item: { readonly kind: "text"; readonly label: string; readonly text: string } | undefined) => void;
    readonly reject: (error: Error) => void;
}

function sameDocument(a: FrameIdentity | undefined, b: FrameIdentity | undefined): boolean {
    return a !== undefined && b !== undefined && a.identity === b.identity && a.documentGeneration === b.documentGeneration;
}

function sameFrame(a: FrameIdentity | undefined, b: FrameIdentity | undefined): boolean {
    return sameDocument(a, b) && a?.generation === b?.generation;
}

const MAX_PAGE_TITLE_CHARS = 200;

export interface PageServerPaneContext {
    readonly name: string;
    readonly loaded: () => void;
    // The title the page set for itself, or undefined when it has none.
    readonly title: string | undefined;
}

export function usePageServerPaneContext(
    frame: RefObject<HTMLIFrameElement | null>,
    pageServerUrl: string,
    path: string,
    entry: string,
    visible: boolean,
    eligible: boolean,
    round: number,
    pageServer: ServedPagesAnswer,
    center = false,
): PageServerPaneContext {
    const scope = usePaneContextScope();
    const drag = useOptionalDrag();
    const startFrameItem = drag?.startFrameItem;
    const endFrameItem = drag?.endFrameItem;
    const workbench = useWorkbench();
    const latest = useRef({ workbench, pageServer });
    latest.current = { workbench, pageServer };
    const router = useRouter();
    const route = router.route;
    const recordPageVisit = useRef(router.recordPageVisit);
    recordPageVisit.current = router.recordPageVisit;
    const right = workbench.layout?.panes.rightPane.activeTab;
    const rightChatId = right?.container.id === CORE_CONTAINERS.chat ? right.id : undefined;
    const rightChat = useSyncExternalStore(chatTabs.subscribe, () => rightChatId === undefined ? undefined : chatTabs.get(rightChatId), () => undefined);
    const area = scope?.tab !== undefined && workbench.layout?.panes.center.activeTab?.id === scope.tab ? "center" : "rightPane";
    const draftAvailable = paneDraftAvailable(area, route.kind, workbench.layout?.locations.rightPane.visible === true, rightChat !== undefined);
    const [name] = useState(() => {
        const base = `pane-context-${crypto.randomUUID()}`;
        return path === NOTES_PAGE_PATH ? `${base}-notes-${center ? "center" : "pane"}` : base;
    });
    const [ready, setReady] = useState(false);
    const [pageTitle, setPageTitle] = useState<string | undefined>();
    const request = useRef<(() => Promise<{ readonly kind: "text"; readonly label: string; readonly text: string } | undefined>) | undefined>(undefined);
    const loaded = useRef<() => void>(() => {});
    const currentDraftAvailable = useRef(draftAvailable);
    currentDraftAvailable.current = draftAvailable;
    const updateDraft = useRef<() => void>(() => {});
    const endFocus = useRef<() => void>(() => {});
    // A new document (another entry or a reload) starts without a title; a hidden frame keeps its.
    useEffect(() => {
        setPageTitle(undefined);
    }, [pageServerUrl, entry, round]);
    usePaneContextProvider(ready ? () => request.current?.() : undefined);

    useEffect(() => {
        const bridge = window.veraDesktop as DesktopBridge | undefined;
        const element = frame.current;
        if (bridge === undefined || element === null || !eligible || !visible) {
            request.current = undefined;
            loaded.current = () => {};
            setReady(false);
            return undefined;
        }
        const origin = new URL(pageServerUrl).origin;
        let alive = true;
        let serial = 0;
        let token: string | undefined;
        let sentDraftAvailable: boolean | undefined;
        let identity: FrameIdentity | undefined;
        let pending: PendingRequest | undefined;
        let stopListening: (() => void) | undefined;
        const shows = new Map<string, { readonly timer: ReturnType<typeof setTimeout>; readonly resolve: (shown: boolean) => void }>();
        const closes = new Map<string, { readonly timer: ReturnType<typeof setTimeout>; readonly resolve: (closed: boolean) => void }>();
        let stopClosing: (() => void) | undefined;
        let dragSerial = 0;
        let dragNonce: string | undefined;
        let dragPublished = false;
        let lastDragSequence = 0;
        const endShows = (): void => {
            stopListening?.();
            stopListening = undefined;
            stopClosing?.();
            stopClosing = undefined;
            for (const show of shows.values()) {
                clearTimeout(show.timer);
                show.resolve(false);
            }
            for (const close of closes.values()) {
                clearTimeout(close.timer);
                close.resolve(true);
            }
            shows.clear();
            closes.clear();
        };
        const listen = (): void => {
            if (stopListening !== undefined) return;
            stopListening = listenForPageShow(path, (id: string, query: PageShowQuery, history: boolean) => new Promise<boolean>((resolve) => {
                if (!valid() || token === undefined) { resolve(false); return; }
                const timer = setTimeout(() => { shows.delete(id); resolve(false); }, REQUEST_TIMEOUT_MS);
                shows.set(id, { timer, resolve });
                try {
                    element.contentWindow?.postMessage({ channel: CHANNEL, kind: "show", token, id, query, ...(history ? { history: true } : {}) }, origin);
                } catch {
                    clearTimeout(timer);
                    shows.delete(id);
                    resolve(false);
                }
            }), scope?.tab);
            stopClosing = registerFocusedTabClose(element, () => new Promise<boolean>((resolve) => {
                if (!valid() || token === undefined) { resolve(false); return; }
                const id = crypto.randomUUID();
                // A late fallback would close another tab long after the key press, so silence closes nothing.
                const timer = setTimeout(() => { closes.delete(id); resolve(true); }, REQUEST_TIMEOUT_MS);
                closes.set(id, { timer, resolve });
                element.contentWindow?.postMessage({ channel: CHANNEL, kind: "close-tab", token, id }, origin);
            }));
        };
        const cancel = (reason: string): void => {
            if (pending === undefined) return;
            clearTimeout(pending.timer);
            pending.reject(new Error(reason));
            pending = undefined;
        };
        const valid = (): boolean => alive && frame.current === element && element.isConnected
            && element.closest("[hidden]") === null && document.visibilityState !== "hidden";
        const verify = async (): Promise<FrameIdentity | undefined> => {
            if (!valid()) return undefined;
            const result = await bridge.verifyPageServerFrame(name, pageFramePath(path)).catch(() => undefined);
            return valid() ? result : undefined;
        };
        const disconnect = (): void => {
            dragSerial += 1;
            dragNonce = undefined;
            dragPublished = false;
            lastDragSequence = 0;
            endFrameItem?.(element);
            endShows();
            if (token !== undefined) {
                element.contentWindow?.postMessage({ channel: CHANNEL, kind: "disconnect", token }, origin);
            }
            token = undefined;
            sentDraftAvailable = undefined;
            identity = undefined;
        };
        const begin = async (): Promise<void> => {
            const current = ++serial;
            disconnect();
            setReady(false);
            cancel("This page changed before its context was ready.");
            const verified = await verify();
            if (current !== serial || verified === undefined || !valid()) return;
            identity = verified;
            token = crypto.randomUUID();
            sentDraftAvailable = currentDraftAvailable.current;
            element.contentWindow?.postMessage({ channel: CHANNEL, kind: "hello", token, draftAvailable: sentDraftAvailable }, origin);
        };
        const receive = (event: MessageEvent): void => {
            if (!valid() || event.source !== element.contentWindow || event.origin !== origin) return;
            if (typeof event.data !== "object" || event.data === null || Array.isArray(event.data)) return;
            const message = event.data as Record<string, unknown>;
            if (message.channel !== CHANNEL || typeof message.kind !== "string") return;
            if (message.kind === "available") {
                void begin();
                return;
            }
            if (typeof token !== "string" || message.token !== token) return;
            const expectedToken = token;
            const expectedIdentity = identity;
            if (message.kind === "item-drag-start") {
                const item = frameDragItem(message);
                const sequence = nextFrameDragSequence(message.sequence, lastDragSequence);
                if (item === undefined || startFrameItem === undefined || expectedIdentity === undefined || sequence === undefined) return;
                lastDragSequence = sequence;
                const currentSerial = ++dragSerial;
                dragNonce = item.nonce;
                dragPublished = false;
                endFrameItem?.(element);
                void verify().then((current) => {
                    if (!valid() || token !== expectedToken || currentSerial !== dragSerial || !sameFrame(expectedIdentity, current)) return;
                    dragPublished = true;
                    startFrameItem(element, item, async () => {
                        const verified = await verify();
                        return valid() && token === expectedToken && currentSerial === dragSerial && sameFrame(expectedIdentity, verified);
                    });
                });
            } else if (message.kind === "item-drag-end" && typeof message.nonce === "string" && message.nonce === dragNonce) {
                const dropping = endFrameItem?.(element, message.nonce) === true;
                if (!dropping) dragSerial += 1;
                dragNonce = undefined;
                dragPublished = false;
            } else if (message.kind === "ready" && typeof message.hasContext === "boolean") {
                void verify().then((current) => {
                    if (!valid() || token !== expectedToken) return;
                    if (!sameDocument(expectedIdentity, current)) { void begin(); return; }
                    identity = current;
                    setReady(message.hasContext as boolean);
                    listen();
                });
            } else if (message.kind === "show-result" && typeof message.id === "string") {
                const show = shows.get(message.id);
                if (show !== undefined) {
                    shows.delete(message.id);
                    clearTimeout(show.timer);
                    show.resolve(message.shown === true);
                }
            } else if (message.kind === "close-tab-result" && typeof message.id === "string") {
                const close = closes.get(message.id);
                if (close !== undefined) {
                    closes.delete(message.id);
                    clearTimeout(close.timer);
                    close.resolve(message.closed === true);
                }
            } else if (message.kind === "search" && typeof message.tab === "string" && typeof message.query === "string" && message.query.length <= 1000) {
                const kind = searchKindOf(message.tab);
                const query = message.query;
                const options = searchOptionsOf(message.options);
                if (kind !== undefined && options !== undefined) void verify().then((current) => {
                    if (valid() && token === expectedToken && sameDocument(expectedIdentity, current)) openSearchOn(kind, query, options);
                });
            } else if (message.kind === "focus" && typeof message.on === "boolean") {
                const on = message.on;
                void verify().then((current) => {
                    if (valid() && token === expectedToken && sameDocument(expectedIdentity, current)) setPageFocus(latest.current.workbench, scope?.tab, on);
                });
            } else if (message.kind === "open" && typeof message.id === "string" && message.id.length > 0 && message.id.length <= 128) {
                const id = message.id;
                const extensionId = message.extensionId;
                const pageId = message.pageId;
                const query = message.query;
                const preferredArea = message.preferredArea;
                void verify().then((current) => {
                    if (!valid() || token !== expectedToken || !sameFrame(expectedIdentity, current)) return;
                    let opened = false;
                    try {
                        if (preferredArea === undefined || isVeraPageArea(preferredArea)) {
                            const resolved = resolvePageRequest(latest.current.pageServer.pages, extensionId, pageId, query);
                            if (resolved !== undefined) opened = openListedPage(latest.current.workbench, resolved.page, resolved.path, scope?.tab, preferredArea);
                        }
                    } catch { opened = false; }
                    element.contentWindow?.postMessage({ channel: CHANNEL, kind: "open-result", token: expectedToken, id, opened }, origin);
                });
            } else if (message.kind === "visit" && scope?.tab !== undefined) {
                const query = pageTargetQuery(message.query);
                const tab = scope.tab;
                const replace = message.replace === true;
                if (query !== undefined) void verify().then((current) => {
                    if (!valid() || token !== expectedToken || !sameDocument(expectedIdentity, current)) return;
                    const page = pageFramePath(path);
                    const target = query === "" ? page : `${page}?${query}`;
                    const title = latest.current.pageServer.pages.find((listed) => listed.path === page)?.label ?? page;
                    pageTabs.visit(tab, target);
                    if (!isUnsavedNotePlace(target)) recordPageVisit.current({ tab, path: target, title, replace });
                });
            } else if (message.kind === "title" && typeof message.title === "string" && message.title.length <= MAX_PAGE_TITLE_CHARS) {
                const title = message.title.trim();
                void verify().then((current) => {
                    if (!valid() || token !== expectedToken || !sameDocument(expectedIdentity, current)) return;
                    setPageTitle(title === "" ? undefined : title);
                });
            } else if (message.kind === "draft" && scope !== undefined && typeof message.text === "string"
                && message.text.length > 0 && message.text.length <= CONTEXT_ITEM_SIZE_LIMIT
                && encoder.encode(message.text).length <= CONTEXT_ITEM_SIZE_LIMIT) {
                const text = message.text;
                void verify().then((current) => {
                    if (!valid() || token !== expectedToken) return;
                    if (!sameDocument(expectedIdentity, current)) { void begin(); return; }
                    identity = current;
                    requestPaneDraft(scope, text);
                });
            } else if (message.kind === "result" && typeof message.id === "string" && pending?.id === message.id) {
                const selected = pending;
                const item = message.item;
                const error = message.error;
                void verify().then((current) => {
                    if (pending !== selected) return;
                    clearTimeout(selected.timer);
                    pending = undefined;
                    if (!valid() || token !== expectedToken || !sameFrame(selected.identity, current)) {
                        selected.reject(new Error("This page changed before its context was ready."));
                        if (valid()) void begin();
                        return;
                    }
                    if (typeof error === "string") {
                        selected.reject(new Error(error.slice(0, 300)));
                        return;
                    }
                    if (item === undefined) { selected.resolve(undefined); return; }
                    if (typeof item !== "object" || item === null || Array.isArray(item)) {
                        selected.reject(new Error("This page returned invalid context."));
                        return;
                    }
                    const value = item as Record<string, unknown>;
                    if (typeof value.label !== "string" || value.label.length === 0 || typeof value.text !== "string"
                        || value.label.length + value.text.length > CONTEXT_ITEM_SIZE_LIMIT
                        || encoder.encode(value.label).length + encoder.encode(value.text).length > CONTEXT_ITEM_SIZE_LIMIT) {
                        selected.reject(new Error("This page returned invalid or oversized context."));
                        return;
                    }
                    selected.resolve({ kind: "text", label: value.label, text: value.text });
                });
            }
        };
        const cancelPendingDrag = (event: Event): void => {
            if (event instanceof KeyboardEvent) {
                if (event.key === "Escape") void begin();
                return;
            }
            if (dragNonce !== undefined && !dragPublished) {
                dragSerial += 1;
                dragNonce = undefined;
            }
        };
        window.addEventListener("message", receive);
        window.addEventListener("drop", cancelPendingDrag, true);
        window.addEventListener("dragend", cancelPendingDrag, true);
        window.addEventListener("keydown", cancelPendingDrag, true);
        loaded.current = () => { void begin(); };
        updateDraft.current = () => {
            if (!valid() || token === undefined || sentDraftAvailable === currentDraftAvailable.current) return;
            sentDraftAvailable = currentDraftAvailable.current;
            element.contentWindow?.postMessage({ channel: CHANNEL, kind: "hello", token, draftAvailable: sentDraftAvailable }, origin);
        };
        endFocus.current = () => {
            if (valid() && token !== undefined) element.contentWindow?.postMessage({ channel: CHANNEL, kind: "focus-ended", token }, origin);
        };
        request.current = async () => {
            const current = await verify();
            if (!valid() || token === undefined || !sameDocument(identity, current) || current === undefined) {
                void begin();
                throw new Error("This page changed. Try adding its context again.");
            }
            identity = current;
            if (pending !== undefined) throw new Error("This page is already preparing context.");
            const id = crypto.randomUUID();
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    if (pending?.id === id) pending = undefined;
                    reject(new Error("This page did not provide context."));
                }, REQUEST_TIMEOUT_MS);
                pending = { id, timer, identity: current, resolve, reject };
                element.contentWindow?.postMessage({ channel: CHANNEL, kind: "get", token, id }, origin);
            });
        };
        void begin();
        return () => {
            alive = false;
            serial += 1;
            disconnect();
            cancel("This page is no longer visible.");
            request.current = undefined;
            loaded.current = () => {};
            updateDraft.current = () => {};
            endFocus.current = () => {};
            window.removeEventListener("message", receive);
            window.removeEventListener("drop", cancelPendingDrag, true);
            window.removeEventListener("dragend", cancelPendingDrag, true);
            window.removeEventListener("keydown", cancelPendingDrag, true);
        };
    }, [frame, pageServerUrl, path, entry, visible, eligible, round, name, scope?.tab, scope?.view, startFrameItem, endFrameItem]);
    useEffect(() => { updateDraft.current(); }, [draftAvailable]);
    const sidebarShown = workbench.layout?.locations.sidebar.visible;
    const rightPaneShown = workbench.layout?.locations.rightPane.visible;
    useEffect(() => {
        if (workbench.layout !== undefined && pageFocusEnded(workbench)) endFocus.current();
    }, [sidebarShown, rightPaneShown]);

    return { name, loaded: () => loaded.current(), title: pageTitle };
}
