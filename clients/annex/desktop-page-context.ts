import { CONTEXT_ITEM_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";
import type { VeraAnnexDesktopContext, VeraAnnexContextProvider } from "../../src/sdk/annex-page-context.ts";

const CHANNEL = "vera-pane-context-v1";
const MAX_OUTSTANDING = 8;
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
        if (message === null || typeof message !== "object" || message.channel !== CHANNEL) return;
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
