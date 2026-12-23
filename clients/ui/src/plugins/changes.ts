import { useEffect } from "react";

// `page` marks the page that made a change. Without one there is only something to read again.
type Listener = (page: object | undefined) => void;

// Tab pages stay mounted while hidden, so each one hears what the others change.
const listeners = new Set<Listener>();

export function announcePluginsChanged(page?: object): void {
    for (const listener of [...listeners]) listener(page);
}

// `listener` must keep its identity between renders.
export function usePluginsChanged(listener: Listener): void {
    useEffect(() => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    }, [listener]);
}
