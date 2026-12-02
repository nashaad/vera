import { useSyncExternalStore } from "react";

import { promptShown } from "../overlays/sheetStack.ts";

let open = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
    if (next === open) return;
    open = next;
    for (const listener of listeners) listener();
}

export function openBackgroundTasks(): void {
    if (promptShown()) return;
    set(true);
}

export function closeBackgroundTasks(): void {
    set(false);
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useBackgroundTasksOpen(): boolean {
    return useSyncExternalStore(subscribe, () => open);
}
