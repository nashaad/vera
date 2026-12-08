import { useSyncExternalStore } from "react";

import type { DesktopBridge, SessionPane } from "../protocol/bridge.ts";
import type { Route } from "../pages/routes.ts";
import type { SessionWatch } from "./model.ts";

// The session on the page, for the title bar and the right pane, which sit outside the page.
export interface ActiveSession {
    readonly bridge: DesktopBridge;
    readonly agentId: string;
    readonly contentId: string;
    readonly pane: SessionPane;
    readonly title: string;
    // For a chat this is the session's own files folder; show it as Chat, never as a path.
    readonly folder?: string;
    readonly chat: boolean;
    readonly watch: SessionWatch;
    // Writes one command line on the session's watch connection.
    readonly send: (line: string) => void;
    // Starts the session again after its watch ended; see `canStart`.
    readonly start: () => void;
    // True while the mounted composer can take files; absent means the session cannot attach.
    readonly attachEnabled?: boolean;
}

export interface RightSessionPlacement {
    readonly visible: boolean;
    readonly tabs: readonly { readonly id: string }[];
    readonly activeTab?: { readonly id: string } | undefined;
}

export function sessionForPlacement(route: Route, session: ActiveSession | undefined, rightPane?: RightSessionPlacement): ActiveSession | undefined {
    if (session === undefined) return undefined;
    if (route.kind === "session") return route.agentId === session.agentId ? session : undefined;
    return rightPane?.visible === true && rightPane.tabs.some((tab) => tab.id === session.contentId) ? session : undefined;
}

// The session the title bar shows: the right pane's active tab wins over the center page
// because whichever published last is the one the title bar and session menu belong to.
export function sessionForVisiblePlacement(route: Route, session: ActiveSession | undefined, rightPane?: RightSessionPlacement): ActiveSession | undefined {
    if (session === undefined) return undefined;
    if (rightPane?.visible === true && rightPane.activeTab?.id === session.contentId) return session;
    if (route.kind === "session") return route.agentId === session.agentId ? session : undefined;
    return undefined;
}

let current: ActiveSession | undefined;
const listeners = new Set<() => void>();

export function publishActiveSession(session: ActiveSession): void {
    current = session;
    for (const listener of listeners) listener();
}

// Only the page that published a session may clear it, so a page leaving late cannot clear its successor.
export function clearActiveSession(contentId: string): void {
    if (current?.contentId !== contentId) return;
    current = undefined;
    for (const listener of listeners) listener();
}

export function activeSession(): ActiveSession | undefined {
    return current;
}

// Runs once a page has published the given session. A page that never opens drops the wait after waitMs.
export function whenSessionActive(agentId: string, run: () => void, waitMs = 5_000): void {
    if (current?.agentId === agentId) {
        run();
        return;
    }
    const stop = (): void => {
        clearTimeout(timer);
        listeners.delete(listener);
    };
    const listener = (): void => {
        if (current?.agentId !== agentId) return;
        stop();
        run();
    };
    const timer = setTimeout(stop, waitMs);
    listeners.add(listener);
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useActiveSession(): ActiveSession | undefined {
    return useSyncExternalStore(subscribe, () => current);
}
