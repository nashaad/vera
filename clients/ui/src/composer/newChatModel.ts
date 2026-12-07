import { useSyncExternalStore } from "react";

import type { ModelChoice } from "../models/settings.ts";
import type { HomeRoute } from "../pages/routes.ts";

// The model New Chat will start on, for panes such as Discover that sit outside the composer.
export interface NewChatModel {
    readonly route: HomeRoute;
    // The current choice, so another pane can tell whether New Chat already uses a model.
    readonly choice?: ModelChoice;
    readonly pick: (choice: ModelChoice) => void;
}

const entries: NewChatModel[] = [];
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) listener();
}

// Returns a function that withdraws this entry; it removes only that entry, so a
// composer that stays mounted keeps publishing after another one goes away.
export function publishNewChatModel(entry: NewChatModel): () => void {
    entries.push(entry);
    notify();
    return () => {
        const index = entries.lastIndexOf(entry);
        if (index === -1) return;
        entries.splice(index, 1);
        if (index === entries.length) notify();
    };
}

export function currentNewChatModel(): NewChatModel | undefined {
    return entries[entries.length - 1];
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useNewChatModel(): NewChatModel | undefined {
    return useSyncExternalStore(subscribe, currentNewChatModel);
}
