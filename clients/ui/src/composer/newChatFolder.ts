import { useSyncExternalStore } from "react";

import type { HomeRoute } from "../pages/routes.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";

export interface NewChatFolder {
    readonly bridge: DesktopBridge;
    readonly folder: string | undefined;
    readonly route: HomeRoute;
}

const entries: NewChatFolder[] = [];
const listeners = new Set<() => void>();
const folders = new WeakMap<HomeRoute, string | undefined>();

export function rememberedNewChatFolder(owner: HomeRoute | undefined, fallback: string | undefined): string | undefined {
    return owner !== undefined && folders.has(owner) ? folders.get(owner) : fallback;
}

export function rememberNewChatFolder(owner: HomeRoute | undefined, folder: string | undefined): void {
    if (owner !== undefined) folders.set(owner, folder);
}

function notify(): void {
    for (const listener of listeners) listener();
}

// Withdrawing removes only this entry, so another mounted New Chat keeps publishing.
export function publishNewChatFolder(entry: NewChatFolder): () => void {
    entries.push(entry);
    notify();
    return () => {
        const index = entries.lastIndexOf(entry);
        if (index === -1) return;
        entries.splice(index, 1);
        if (index === entries.length) notify();
    };
}

export function currentNewChatFolder(): NewChatFolder | undefined {
    return entries[entries.length - 1];
}

export function subscribeNewChatFolder(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function useNewChatFolder(): NewChatFolder | undefined {
    return useSyncExternalStore(subscribeNewChatFolder, currentNewChatFolder);
}
