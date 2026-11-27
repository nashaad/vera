import { useSyncExternalStore } from "react";

import type { HomeRoute } from "../pages/routes.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";

export interface NewChatFolder {
    readonly bridge: DesktopBridge;
    readonly folder: string | undefined;
    readonly route: HomeRoute;
}

let current: NewChatFolder | undefined;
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

export function publishNewChatFolder(entry: NewChatFolder): () => void {
    current = entry;
    notify();
    return () => {
        if (current !== entry) return;
        current = undefined;
        notify();
    };
}

export function currentNewChatFolder(): NewChatFolder | undefined {
    return current;
}

export function subscribeNewChatFolder(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function useNewChatFolder(): NewChatFolder | undefined {
    return useSyncExternalStore(subscribeNewChatFolder, currentNewChatFolder);
}
