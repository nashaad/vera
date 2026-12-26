import { useSyncExternalStore } from "react";

interface OpenSignIn {
    stopped: boolean;
    readonly settled: Promise<void>;
    readonly settle: () => void;
}

// The browser sign-ins still open, by server name. Held outside any view, so a
// sheet or page opened again still shows the one it started.
const open = new Map<string, OpenSignIn>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function announce(): void {
    for (const listener of [...listeners]) listener();
}

export function isSignInOpen(server: string): boolean {
    return open.has(server);
}

export function isAnySignInOpen(): boolean {
    return open.size > 0;
}

// Returns the call that ends the wait. It answers true when the sign-in was stopped.
export function openSignIn(server: string): () => boolean {
    let settle = (): void => {};
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    const signIn: OpenSignIn = { stopped: false, settled, settle };
    open.set(server, signIn);
    announce();
    return () => {
        open.delete(server);
        signIn.settle();
        announce();
        return signIn.stopped;
    };
}

// Cancels the open sign-in when it is for one of these servers, and waits for it to end.
export async function stopSignIn(servers: readonly string[], cancel: () => void): Promise<void> {
    // The desktop holds one sign-in, the oldest. A later one is about to be refused.
    const [held] = open;
    if (held === undefined || !servers.includes(held[0])) return;
    const [, signIn] = held;
    signIn.stopped = true;
    cancel();
    await signIn.settled;
}

export function useSignInOpen(server: string): boolean {
    return useSyncExternalStore(subscribe, () => isSignInOpen(server));
}
