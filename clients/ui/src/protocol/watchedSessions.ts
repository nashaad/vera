import type { DesktopBridge, SessionPane } from "./bridge.ts";

interface WatchedSession {
    readonly agentId: string;
    readonly token: symbol;
}

const watched = new Map<SessionPane, WatchedSession>();

export function watchDesktopSession(bridge: DesktopBridge, pane: SessionPane, agentId: string, token: symbol = Symbol()): void {
    watched.set(pane, { agentId, token });
    bridge.watchSession(pane, agentId);
}

export function isCurrentDesktopWatch(pane: SessionPane, token: symbol): boolean {
    return watched.get(pane)?.token === token;
}

export function unwatchDesktopSession(bridge: DesktopBridge, pane: SessionPane, token?: symbol): void {
    if (token !== undefined && !isCurrentDesktopWatch(pane, token)) return;
    watched.delete(pane);
    bridge.unwatchSession(pane);
}

export function watchedDesktopSessions(): readonly string[] {
    return [...new Set([...watched.values()].map((entry) => entry.agentId))];
}
