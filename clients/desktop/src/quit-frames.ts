import { isPageServerFrameUrl } from "./page-server-frame.ts";
import type { QuitFrame } from "./quit-barrier.ts";

interface DesktopFrame {
    readonly detached: boolean;
    readonly url: string;
    readonly processId: number;
    readonly routingId: number;
    readonly parent: DesktopFrame | null;
    executeJavaScript(script: string): Promise<unknown>;
}

interface DesktopContents {
    readonly mainFrame: { readonly framesInSubtree: readonly DesktopFrame[] };
    isDestroyed(): boolean;
}

const NOTIFY_QUIT = `
(async () => {
    const pending = [];
    const fetchBefore = window.fetch;
    const sendBefore = XMLHttpRequest.prototype.send;
    const fetchDuring = function (...args) {
        const request = fetchBefore.apply(this, args);
        pending.push(Promise.resolve(request));
        return request;
    };
    const sendDuring = function (...args) {
        let done;
        const request = new Promise(resolve => { done = resolve; });
        this.addEventListener("loadend", done, { once: true });
        pending.push(request);
        try {
            return sendBefore.apply(this, args);
        } catch (error) {
            done();
            throw error;
        }
    };
    window.fetch = fetchDuring;
    XMLHttpRequest.prototype.send = sendDuring;
    try {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
        await Promise.allSettled(pending);
    } finally {
        if (window.fetch === fetchDuring) window.fetch = fetchBefore;
        if (XMLHttpRequest.prototype.send === sendDuring) XMLHttpRequest.prototype.send = sendBefore;
    }
})()
`;

const RESTORE_PAGE = `window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`;

export function extensionFrameId(frame: DesktopFrame, pageServerUrl: string | undefined): string | undefined {
    if (pageServerUrl === undefined) return undefined;
    try {
        if (frame.detached) return undefined;
        const path = new URL(frame.url).pathname;
        if (!path.startsWith("/x/") || !isPageServerFrameUrl(frame.url, pageServerUrl, path)) return undefined;
        return `${frame.processId}:${frame.routingId}`;
    } catch {
        return undefined;
    }
}

export function requestFrameOwner(frame: DesktopFrame | null | undefined, pageServerUrl: string | undefined): string | null | undefined {
    if (frame == null) return undefined;
    try {
        let current: DesktopFrame | null = frame;
        while (current !== null) {
            if (current.detached) return undefined;
            const owner = extensionFrameId(current, pageServerUrl);
            if (owner !== undefined) return owner;
            current = current.parent;
        }
        return null;
    } catch {
        return undefined;
    }
}

export function quitFrames(contents: DesktopContents, pageServerUrl: string | undefined): readonly QuitFrame[] {
    if (contents.isDestroyed()) return [];
    const frames: QuitFrame[] = [];
    try {
        for (const frame of contents.mainFrame.framesInSubtree) {
            const id = extensionFrameId(frame, pageServerUrl);
            if (id === undefined) continue;
            frames.push({ id, notify: async () => { await frame.executeJavaScript(NOTIFY_QUIT); } });
        }
    } catch {
        return frames;
    }
    return frames;
}

export function restoreQuitFrames(contents: DesktopContents, pageServerUrl: string | undefined): void {
    if (contents.isDestroyed()) return;
    try {
        for (const frame of contents.mainFrame.framesInSubtree) {
            if (extensionFrameId(frame, pageServerUrl) === undefined) continue;
            void frame.executeJavaScript(RESTORE_PAGE).catch(() => {});
        }
    } catch {
        return;
    }
}
