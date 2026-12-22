import { CONTEXT_ITEM_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";
import { isVeraPageArea, pageTargetQuery, type VeraPageTarget } from "../../src/sdk/page-open.ts";
import type {
    VeraPageCloseTabHandler,
    VeraPageContextProvider,
    VeraPageDesktopContext,
    VeraPageOpenHandler,
    VeraPageOpenQuery,
} from "../../src/sdk/page-context.ts";

const CHANNEL = "vera-pane-context-v1";
const MAX_TITLE_CHARS = 200;
const MAX_OUTSTANDING = 8;
const SAVE_CHANNEL = "vera-pane-save-v1";
const SAVE_TIMEOUT_MS = 120_000;
const MAX_SEARCH_CHARS = 1000;
const MAX_ITEM_TYPE_CHARS = 200;
const MAX_ITEM_ID_CHARS = 2048;
const encoder = new TextEncoder();

function openQuery(value: unknown): VeraPageOpenQuery | undefined {
    const query = pageTargetQuery(value);
    return query === undefined ? undefined : Object.fromEntries(new URLSearchParams(query));
}

interface OpenRequest {
    readonly token: string;
    readonly id: string;
    readonly query: VeraPageOpenQuery;
    readonly history: boolean;
}

interface PendingPage {
    readonly timer: ReturnType<typeof setTimeout>;
    readonly resolve: (opened: boolean) => void;
    readonly target: VeraPageTarget;
    sent: boolean;
}

export function setupDesktopPageContext(target: Window = window): {
    readonly desktop: VeraPageDesktopContext;
    readonly dispose: () => void;
} {
    let provider: VeraPageContextProvider | undefined;
    let token: string | undefined;
    let drag: { readonly nonce: string } | undefined;
    let dragSequence = 0;
    let generation = 0;
    let draftAvailable = false;
    const draftListeners = new Set<(available: boolean) => void>();
    const focusEndListeners = new Set<() => void>();
    const outstanding = new Map<string, string>();
    let disposed = false;
    let save: { id: string; timer?: ReturnType<typeof setTimeout>; resolve: (value: "saved" | "cancelled") => void; reject: (error: Error) => void; prepare: () => Promise<string>; phase: "begin" | "prepare" | "complete" } | undefined;
    const cancelSave = (error: Error): void => {
        const current = save;
        if (current === undefined) return;
        save = undefined;
        clearTimeout(current.timer);
        post({ channel: SAVE_CHANNEL, kind: "cancel", id: current.id });
        current.reject(error);
    };
    // The page server sets a generic title before page code runs; only a change from it names the tab.
    const titleDocument = target.document as Document | undefined;
    const baselineTitle = titleDocument?.title ?? "";
    // Unset until the desktop connects, so a document with no title of its own clears the one the last document left on the tab.
    let sentTitle: string | undefined;
    const currentTitle = (): string => {
        const title = (titleDocument?.title ?? "").trim().slice(0, MAX_TITLE_CHARS);
        return title === baselineTitle.trim() ? "" : title;
    };
    const sendTitle = (): void => {
        if (token === undefined || titleDocument === undefined) return;
        const title = currentTitle();
        if (title === sentTitle) return;
        sentTitle = title;
        post({ channel: CHANNEL, kind: "title", token, title });
    };
    const titleObserver = titleDocument !== undefined && typeof MutationObserver === "function" ? new MutationObserver(sendTitle) : undefined;
    titleObserver?.observe(titleDocument?.head ?? titleDocument!.documentElement, { childList: true, subtree: true, characterData: true });
    let openHandler: VeraPageOpenHandler | undefined;
    let waitingVisit: { readonly query: VeraPageOpenQuery; readonly replace: boolean } | undefined;
    // One request at most waits for a handler; a newer one replaces it.
    let waitingOpen: OpenRequest | undefined;
    const answerOpen = (request: OpenRequest): void => {
        const handler = openHandler;
        if (handler === undefined) {
            if (waitingOpen !== undefined) post({ channel: CHANNEL, kind: "show-result", token: waitingOpen.token, id: waitingOpen.id, shown: false });
            waitingOpen = request;
            return;
        }
        void Promise.resolve().then(() => {
            if (disposed || token !== request.token) return false;
            return handler(request.query, { history: request.history });
        }).then(
            (shown) => shown === true,
            () => false,
        ).then((shown) => {
            if (!disposed && token === request.token) post({ channel: CHANNEL, kind: "show-result", token: request.token, id: request.id, shown });
        });
    };
    let closeTabHandler: VeraPageCloseTabHandler | undefined;
    const answerCloseTab = (requestToken: string, id: string): void => {
        const handler = closeTabHandler;
        void Promise.resolve().then(() => handler?.()).then(
            (closed) => closed === true,
            () => false,
        ).then((closed) => {
            if (!disposed && token === requestToken) post({ channel: CHANNEL, kind: "close-tab-result", token: requestToken, id, closed });
        });
    };
    const pendingPages = new Map<string, PendingPage>();
    const cancelPages = (): void => {
        for (const pending of pendingPages.values()) {
            clearTimeout(pending.timer);
            pending.resolve(false);
        }
        pendingPages.clear();
    };

    const setDraftAvailable = (available: boolean): void => {
        if (draftAvailable === available) return;
        draftAvailable = available;
        for (const listener of draftListeners) listener(available);
    };
    const post = (message: object): void => {
        target.parent.postMessage(message, "file://");
    };
    const endCurrentItemDrag = (): void => {
        const current = drag;
        drag = undefined;
        if (!disposed && token !== undefined && current !== undefined) {
            post({ channel: CHANNEL, kind: "item-drag-end", token, nonce: current.nonce });
        }
    };
    const ready = (): void => {
        if (token !== undefined) post({ channel: CHANNEL, kind: "ready", token, hasContext: provider !== undefined });
    };
    const sendPage = (id: string, pending: PendingPage): void => {
        if (disposed || token === undefined || pending.sent) return;
        pending.sent = true;
        try {
            post({ channel: CHANNEL, kind: "open", token, id, ...pending.target });
        } catch {
            clearTimeout(pending.timer);
            pendingPages.delete(id);
            pending.resolve(false);
        }
    };
    const onMessage = (event: MessageEvent): void => {
        if (disposed || target.parent === target || event.source !== target.parent || event.origin !== "file://") return;
        const message = event.data;
        if (message === null || typeof message !== "object") return;
        if (message.channel === SAVE_CHANNEL) {
            const current = save;
            if (current === undefined || message.id !== current.id) return;
            if (message.kind === "cancelled" && current.phase === "begin") {
                save = undefined;
                clearTimeout(current.timer);
                current.resolve("cancelled");
            } else if (message.kind === "ready" && current.phase === "begin") {
                current.timer = setTimeout(() => cancelSave(new Error("File save timed out.")), SAVE_TIMEOUT_MS);
                current.phase = "prepare";
                void Promise.resolve().then(current.prepare).then((value) => {
                    if (save !== current) return;
                    if (typeof value !== "string") throw new Error("Invalid save URL.");
                    const url = new URL(value, target.location.href);
                    const page = new URL(target.location.href);
                    const api = `${page.pathname.replace(/\/$/, "")}/api/`;
                    if (url.origin !== page.origin || !url.pathname.startsWith(api) || url.username || url.password || url.hash) throw new Error("Save URL must belong to this page's API.");
                    current.phase = "complete";
                    post({ channel: SAVE_CHANNEL, kind: "prepared", id: current.id, url: url.href });
                }).catch((error: unknown) => {
                    if (save === current) cancelSave(error instanceof Error ? error : new Error("File preparation failed."));
                });
            } else if (message.kind === "saved" && current.phase === "complete") {
                save = undefined;
                clearTimeout(current.timer);
                current.resolve("saved");
            } else if (message.kind === "error") {
                save = undefined;
                clearTimeout(current.timer);
                current.reject(new Error("This file could not be saved."));
            }
            return;
        }
        if (message.channel !== CHANNEL) return;
        if (message.kind === "hello" && typeof message.token === "string" && message.token.length > 0 && message.token.length <= 128) {
            endCurrentItemDrag();
            if (token !== message.token) {
                waitingOpen = undefined;
                dragSequence = 0;
                if (token !== undefined) cancelPages();
                token = message.token;
                generation++;
                outstanding.clear();
            }
            setDraftAvailable(message.draftAvailable === true);
            ready();
            if (waitingVisit !== undefined) {
                post({ channel: CHANNEL, kind: "visit", token, ...waitingVisit });
                waitingVisit = undefined;
            }
            sentTitle = undefined;
            sendTitle();
            for (const [id, pending] of pendingPages) sendPage(id, pending);
            return;
        }
        if (message.kind === "disconnect" && token !== undefined && message.token === token) {
            endCurrentItemDrag();
            token = undefined;
            waitingOpen = undefined;
            generation++;
            outstanding.clear();
            cancelPages();
            setDraftAvailable(false);
            return;
        }
        if (message.kind === "focus-ended" && token !== undefined && message.token === token) {
            for (const listener of focusEndListeners) listener();
            return;
        }
        if (message.kind === "show" && token !== undefined && message.token === token
            && typeof message.id === "string" && message.id.length > 0 && message.id.length <= 128) {
            const query = openQuery(message.query);
            if (query === undefined) post({ channel: CHANNEL, kind: "show-result", token, id: message.id, shown: false });
            else answerOpen({ token, id: message.id, query, history: message.history === true });
            return;
        }
        if (message.kind === "close-tab" && token !== undefined && message.token === token
            && typeof message.id === "string" && message.id.length > 0 && message.id.length <= 128) {
            answerCloseTab(token, message.id);
            return;
        }
        if (message.kind === "open-result" && token !== undefined && message.token === token && typeof message.id === "string") {
            const pending = pendingPages.get(message.id);
            if (pending !== undefined) {
                pendingPages.delete(message.id);
                clearTimeout(pending.timer);
                pending.resolve(message.opened === true);
            }
            return;
        }
        if (message.kind !== "get" || token === undefined || message.token !== token || typeof message.id !== "string" || message.id.length === 0 || message.id.length > 128 || outstanding.has(message.id)) return;
        const requestToken = token;
        const requestGeneration = generation;
        const id = message.id;
        if (outstanding.size >= MAX_OUTSTANDING) {
            post({ channel: CHANNEL, kind: "result", token, id, error: "Too many context requests are already in progress." });
            return;
        }
        outstanding.set(id, requestToken);
        const currentProvider = provider;
        void Promise.resolve().then(() => {
            if (disposed || generation !== requestGeneration) return undefined;
            return currentProvider?.();
        }).then((item) => {
            if (disposed || generation !== requestGeneration) return;
            if (item !== undefined && (typeof item.label !== "string" || typeof item.text !== "string")) {
                throw new Error("The context provider returned an invalid item.");
            }
            if (item !== undefined && (item.label.length + item.text.length > CONTEXT_ITEM_SIZE_LIMIT
                || encoder.encode(item.label).length + encoder.encode(item.text).length > CONTEXT_ITEM_SIZE_LIMIT)) {
                throw new Error("Context item exceeds the 64 KiB limit.");
            }
            post({ channel: CHANNEL, kind: "result", token: requestToken, id, ...(item === undefined ? {} : { item }) });
        }).catch((error: unknown) => {
            if (disposed || generation !== requestGeneration) return;
            const text = error instanceof Error ? error.message : "Context provider failed.";
            post({ channel: CHANNEL, kind: "result", token: requestToken, id, error: encoder.encode(text).length <= CONTEXT_ITEM_SIZE_LIMIT ? text : "Context provider failed." });
        }).finally(() => {
            if (outstanding.get(id) === requestToken) outstanding.delete(id);
        });
    };
    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === "Escape") endCurrentItemDrag();
    };
    target.addEventListener("message", onMessage);
    target.addEventListener("keydown", onKeyDown, true);
    if (target.parent !== target) target.parent.postMessage({ channel: CHANNEL, kind: "available" }, "*");
    return {
        desktop: {
            setContextProvider(next) {
                if (disposed) return;
                if (provider !== next) {
                    generation++;
                    for (const [id, requestToken] of outstanding) {
                        post({ channel: CHANNEL, kind: "result", token: requestToken, id, error: "This page changed before its context was ready." });
                    }
                    outstanding.clear();
                    provider = next;
                }
                ready();
            },
            saveFile(suggestedName, prepare) {
                if (disposed || target.parent === target) return Promise.reject(new Error("Desktop file saving is unavailable."));
                if (save !== undefined) return Promise.reject(new Error("A file save is already in progress."));
                if (typeof suggestedName !== "string" || suggestedName.length === 0 || suggestedName.length > 255 || typeof prepare !== "function") return Promise.reject(new Error("Invalid file save request."));
                const id = crypto.randomUUID();
                return new Promise((resolve, reject) => {
                    save = { id, resolve, reject, prepare, phase: "begin" };
                    post({ channel: SAVE_CHANNEL, kind: "begin", id, name: suggestedName });
                });
            },
            subscribeDraftAvailability(listener) {
                if (disposed) {
                    listener(false);
                    return () => {};
                }
                draftListeners.add(listener);
                listener(draftAvailable);
                return () => { draftListeners.delete(listener); };
            },
            openPage(targetPage) {
                try {
                    if (disposed || pendingPages.size >= MAX_OUTSTANDING || targetPage === null || typeof targetPage !== "object") return Promise.resolve(false);
                    const query = pageTargetQuery(targetPage.query);
                    const preferredArea = targetPage.preferredArea;
                    if (typeof targetPage.extensionId !== "string" || targetPage.extensionId.length === 0 || targetPage.extensionId.length > 200 || typeof targetPage.pageId !== "string" || targetPage.pageId.length === 0 || targetPage.pageId.length > 200 || query === undefined || (preferredArea !== undefined && !isVeraPageArea(preferredArea))) return Promise.resolve(false);
                    const target: VeraPageTarget = {
                        extensionId: targetPage.extensionId,
                        pageId: targetPage.pageId,
                        ...(targetPage.query === undefined ? {} : { query: Object.fromEntries(new URLSearchParams(query)) }),
                        ...(preferredArea === undefined ? {} : { preferredArea }),
                    };
                    const id = crypto.randomUUID();
                    return new Promise<boolean>((resolve) => {
                        const timer = setTimeout(() => { pendingPages.delete(id); resolve(false); }, 10_000);
                        const pending: PendingPage = { timer, resolve, target, sent: false };
                        pendingPages.set(id, pending);
                        sendPage(id, pending);
                    });
                } catch {
                    return Promise.resolve(false);
                }
            },
            startItemDrag(event, item) {
                if (disposed || token === undefined || event?.type !== "dragstart" || !event.dataTransfer
                    || item === null || typeof item !== "object"
                    || typeof item.type !== "string" || item.type.length === 0 || item.type.length > MAX_ITEM_TYPE_CHARS
                    || typeof item.id !== "string" || item.id.length === 0 || item.id.length > MAX_ITEM_ID_CHARS
                    || dragSequence >= Number.MAX_SAFE_INTEGER) return false;
                const nonce = crypto.randomUUID();
                try {
                    event.dataTransfer.setData("application/x-vera-item", JSON.stringify({ type: item.type, id: item.id, nonce }));
                    event.dataTransfer.setData(`application/x-vera-item-${nonce}`, "");
                    event.dataTransfer.effectAllowed = "move";
                } catch {
                    return false;
                }
                endCurrentItemDrag();
                drag = { nonce };
                post({ channel: CHANNEL, kind: "item-drag-start", token, type: item.type, id: item.id, nonce, sequence: ++dragSequence });
                return true;
            },
            endItemDrag(event) {
                if (event?.type === "dragend" && drag !== undefined
                    && event.dataTransfer?.types.includes(`application/x-vera-item-${drag.nonce}`)) endCurrentItemDrag();
            },
            setOpenHandler(handler) {
                if (disposed) return;
                openHandler = typeof handler === "function" ? handler : undefined;
                const waiting = waitingOpen;
                if (openHandler === undefined || waiting === undefined) return;
                waitingOpen = undefined;
                if (waiting.token === token) answerOpen(waiting);
            },
            setCloseTabHandler(handler) {
                if (!disposed) closeTabHandler = typeof handler === "function" ? handler : undefined;
            },
            recordVisit(query, options) {
                if (disposed || openQuery(query) === undefined) return;
                // Before the desktop connects only the newest visit matters; it replaces the entry the page opened as.
                if (token === undefined) waitingVisit = { query: { ...query }, replace: true };
                else post({ channel: CHANNEL, kind: "visit", token, query, replace: options?.replace === true });
            },
            openSearch(request) {
                if (disposed || token === undefined || request === null || typeof request !== "object") return false;
                const query = request.query ?? "";
                const options = openQuery(request.options);
                if (typeof request.tab !== "string" || request.tab.length === 0 || request.tab.length > 64
                    || typeof query !== "string" || query.length > MAX_SEARCH_CHARS || options === undefined) return false;
                post({ channel: CHANNEL, kind: "search", token, tab: request.tab, query, options });
                return true;
            },
            setFocusMode(on) {
                if (disposed || token === undefined || typeof on !== "boolean") return false;
                post({ channel: CHANNEL, kind: "focus", token, on });
                return true;
            },
            subscribeFocusEnd(listener) {
                if (disposed) return () => {};
                focusEndListeners.add(listener);
                return () => { focusEndListeners.delete(listener); };
            },
            offerDraft(text) {
                if (disposed || token === undefined) return;
                if (typeof text !== "string" || text.length > CONTEXT_ITEM_SIZE_LIMIT || encoder.encode(text).length > CONTEXT_ITEM_SIZE_LIMIT) throw new Error("Draft exceeds the 64 KiB limit.");
                post({ channel: CHANNEL, kind: "draft", token, text });
            },
        },
        dispose() {
            endCurrentItemDrag();
            cancelSave(new Error("This page was disposed."));
            disposed = true;
            generation++;
            token = undefined;
            provider = undefined;
            outstanding.clear();
            cancelPages();
            setDraftAvailable(false);
            draftListeners.clear();
            focusEndListeners.clear();
            openHandler = undefined;
            waitingOpen = undefined;
            waitingVisit = undefined;
            closeTabHandler = undefined;
            titleObserver?.disconnect();
            target.removeEventListener("message", onMessage);
            target.removeEventListener("keydown", onKeyDown, true);
        },
    };
}
