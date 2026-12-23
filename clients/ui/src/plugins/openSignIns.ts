import { useSyncExternalStore } from "react";

// The browser sign-ins still open, by server name. Held outside any view, so a
// sheet or page opened again still shows the one it started.
const open = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function isSignInOpen(server: string): boolean {
    return open.has(server);
}

export function markSignIn(server: string, isOpen: boolean): void {
    if (isOpen) open.add(server);
    else open.delete(server);
    for (const listener of [...listeners]) listener();
}

export function useSignInOpen(server: string): boolean {
    return useSyncExternalStore(subscribe, () => isSignInOpen(server));
}
