import { CONTEXT_ITEM_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";
import type { VeraAnnexDesktopContext, VeraAnnexContextProvider } from "../../src/sdk/annex-page-context.ts";

const CHANNEL = "vera-pane-context-v1";
const MAX_OUTSTANDING = 8;
const SAVE_CHANNEL = "vera-pane-save-v1";
const SAVE_TIMEOUT_MS = 120_000;
const encoder = new TextEncoder();

export function setupDesktopPageContext(target: Window = window): {
    readonly desktop: VeraAnnexDesktopContext;
    readonly dispose: () => void;
} {
    let provider: VeraAnnexContextProvider | undefined;
    let token: string | undefined;
    let generation = 0;
    let draftAvailable = false;
    const draftListeners = new Set<(available: boolean) => void>();
    const outstanding = new Map<string, string>();
    let disposed = false;
    let save: { id: string; timer: ReturnType<typeof setTimeout>; resolve: (value: "saved" | "cancelled") => void; reject: (error: Error) => void; prepare: () => Promise<string>; phase: "begin" | "prepare" | "complete" } | undefined;
    const cancelSave = (error: Error): void => {
        const current = save;
        if (current === undefined) return;
        save = undefined;
        clearTimeout(current.timer);
        post({ channel: SAVE_CHANNEL, kind: "cancel", id: current.id });
        current.reject(error);
    };

    const setDraftAvailable = (available: boolean): void => {
        if (draftAvailable === available) return;
        draftAvailable = available;
        for (const listener of draftListeners) listener(available);
    };
    const post = (message: object): void => {
        target.parent.postMessage(message, "file://");
    };
    const ready = (): void => {
        if (token !== undefined) post({ channel: CHANNEL, kind: "ready", token, hasContext: provider !== undefined });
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
            if (token !== message.token) {
                token = message.token;
                generation++;
                outstanding.clear();
            }
            setDraftAvailable(message.draftAvailable === true);
            ready();
            return;
        }
        if (message.kind === "disconnect" && token !== undefined && message.token === token) {
            token = undefined;
            generation++;
            outstanding.clear();
            setDraftAvailable(false);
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
    target.addEventListener("message", onMessage);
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
                    const timer = setTimeout(() => cancelSave(new Error("File save timed out.")), SAVE_TIMEOUT_MS);
                    save = { id, timer, resolve, reject, prepare, phase: "begin" };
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
            offerDraft(text) {
                if (disposed || token === undefined) return;
                if (typeof text !== "string" || text.length > CONTEXT_ITEM_SIZE_LIMIT || encoder.encode(text).length > CONTEXT_ITEM_SIZE_LIMIT) throw new Error("Draft exceeds the 64 KiB limit.");
                post({ channel: CHANNEL, kind: "draft", token, text });
            },
        },
        dispose() {
            cancelSave(new Error("This page was disposed."));
            disposed = true;
            generation++;
            token = undefined;
            provider = undefined;
            outstanding.clear();
            setDraftAvailable(false);
            draftListeners.clear();
            target.removeEventListener("message", onMessage);
        },
    };
}
