import { useSyncExternalStore } from "react";

import type { ModelChoice } from "../models/settings.ts";

// The model New Chat will start on, for panes such as Discover that sit outside the composer.
export interface NewChatModel {
    readonly pick: (choice: ModelChoice) => void;
}

let current: NewChatModel | undefined;
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) listener();
}

// Returns a function that withdraws this entry; one that a later entry replaced is left alone.
export function publishNewChatModel(entry: NewChatModel): () => void {
    current = entry;
    notify();
    return () => {
        if (current !== entry) return;
        current = undefined;
        notify();
    };
}

export function currentNewChatModel(): NewChatModel | undefined {
    return current;
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useNewChatModel(): NewChatModel | undefined {
    return useSyncExternalStore(subscribe, () => current);
}
