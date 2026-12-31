import { useState, useSyncExternalStore } from "react";

import type { UiPhase } from "../state/connection.ts";

let underWay = 0;
const listeners = new Set<() => void>();

function count(step: 1 | -1): void {
    underWay += step;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function ownReconnectAsked(): boolean {
    return underWay > 0;
}

// Marks the connection drops during `reconnect` as ones this window asked for.
export async function duringOwnReconnect<T>(reconnect: () => Promise<T>): Promise<T> {
    count(1);
    try {
        return await reconnect();
    } finally {
        count(-1);
    }
}

// True while a reconnect this window asked for has the connection down.
export function useDownForOwnReconnect(phase: UiPhase): boolean {
    const asked = useSyncExternalStore(subscribe, ownReconnectAsked);
    // Stays set until the window has attached again, which can be after the request has answered.
    const [expected, setExpected] = useState(false);
    const connecting = phase === "starting" || phase === "waiting";
    if (asked && !expected) setExpected(true);
    else if (!asked && expected && !connecting) setExpected(false);
    if (connecting) return expected || asked;
    return asked && phase === "disconnected";
}
