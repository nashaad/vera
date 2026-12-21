import type { DesktopEvent } from "../../protocol/bridge.ts";
import type { ArcPageVisibility } from "./page-controller.ts";

export interface RouteVisibility {
    getSnapshot(): boolean;
    subscribe(listener: () => void): () => void;
}

export interface WindowEvents {
    getWindowShown(): boolean | undefined;
    onEvent(listener: (event: DesktopEvent) => void): () => void;
}

export interface VisibilitySource extends ArcPageVisibility {
    getSnapshot(): boolean;
    subscribe(listener: () => void): () => void;
    dispose(): void;
}

export interface ShownState extends RouteVisibility {
    set(shown: boolean): void;
}

export function createShownState(initial: boolean): ShownState {
    let shown = initial;
    const listeners = new Set<() => void>();
    return {
        getSnapshot: () => shown,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        set: (next) => {
            if (next === shown) return;
            shown = next;
            for (const listener of listeners) listener();
        },
    };
}

// Visible while both the page and the window are. The window's source stays owned by whoever made it.
export function pageAndWindowVisibility(page: RouteVisibility, window: VisibilitySource): VisibilitySource {
    const visible = () => page.getSnapshot() && window.getSnapshot();
    return {
        isVisible: visible,
        getSnapshot: visible,
        subscribe: (listener) => {
            const offPage = page.subscribe(listener);
            const offWindow = window.subscribe(listener);
            return () => {
                offPage();
                offWindow();
            };
        },
        dispose: () => {},
    };
}

type VisibilityDocument = Pick<Document, "visibilityState">
    & Partial<Pick<Document, "addEventListener" | "removeEventListener">>;

export function createVisibilitySource(
    route: RouteVisibility,
    windowEvents: WindowEvents,
    doc: VisibilityDocument = document,
): VisibilitySource {
    let windowShown = windowEvents.getWindowShown();
    let receivedWindowEvent = false;
    let visible = false;
    let disposed = false;
    const listeners = new Set<() => void>();
    const update = (): void => {
        if (disposed) return;
        const next = route.getSnapshot() && (windowShown ?? doc.visibilityState === "visible");
        if (next === visible) return;
        visible = next;
        for (const listener of listeners) listener();
    };
    const offRoute = route.subscribe(update);
    const offWindow = windowEvents.onEvent((event) => {
        if (disposed || event.type !== "window_shown") return;
        receivedWindowEvent = true;
        windowShown = event.shown;
        update();
    });
    const latestWindowShown = windowEvents.getWindowShown();
    if (!receivedWindowEvent) windowShown = latestWindowShown;
    doc.addEventListener?.("visibilitychange", update);
    update();
    return {
        isVisible: () => visible,
        getSnapshot: () => visible,
        subscribe: (listener) => {
            if (disposed) return () => {};
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        dispose: () => {
            if (disposed) return;
            disposed = true;
            listeners.clear();
            offRoute();
            offWindow();
            doc.removeEventListener?.("visibilitychange", update);
        },
    };
}
