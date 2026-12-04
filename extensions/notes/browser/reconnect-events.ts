interface ReconnectDocument extends EventTarget {
    readonly visibilityState: string;
    readonly documentElement: { getBoundingClientRect(): { width: number; height: number } };
}

interface IntersectionEntry {
    readonly target: object;
    readonly isIntersecting: boolean;
}

interface Observer {
    observe(target: object): void;
    disconnect(): void;
}

interface BrowserGlobals {
    readonly document?: ReconnectDocument;
    readonly window?: EventTarget;
    readonly IntersectionObserver?: new (callback: (entries: readonly IntersectionEntry[]) => void) => Observer;
}

const browser = globalThis as unknown as BrowserGlobals;

export function subscribeReconnect(callback: () => void, visibility = false): () => void {
    const doc = browser.document;
    const win = browser.window;
    if (visibility) doc?.addEventListener?.("visibilitychange", callback);
    win?.addEventListener?.("online", callback);
    win?.addEventListener?.("focus", callback);
    return () => {
        if (visibility) doc?.removeEventListener?.("visibilitychange", callback);
        win?.removeEventListener?.("online", callback);
        win?.removeEventListener?.("focus", callback);
    };
}

export function observeReconnectVisibility(callback: () => void): { visible: () => boolean; stop: () => void } {
    const doc = browser.document;
    const Constructor = browser.IntersectionObserver;
    let paneVisible = Constructor === undefined || doc === undefined;
    const observer = Constructor && doc ? new Constructor(entries => {
        const entry = entries.find(item => item.target === doc.documentElement);
        if (entry && paneVisible !== entry.isIntersecting) {
            paneVisible = entry.isIntersecting;
            callback();
        }
    }) : undefined;
    if (doc) observer?.observe(doc.documentElement);
    return {
        visible: () => {
            if (!paneVisible || (doc !== undefined && doc.visibilityState !== "visible")) return false;
            if (Constructor === undefined || doc === undefined) return true;
            const bounds = doc.documentElement.getBoundingClientRect();
            return bounds.width > 0 && bounds.height > 0;
        },
        stop: () => observer?.disconnect(),
    };
}
