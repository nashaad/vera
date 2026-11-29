import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";

import type { PaneContextItem } from "../composer/pane-context.ts";

export interface PaneContextScope {
    readonly tab: string;
    readonly view: string;
}

export type PaneContextProvider = () => PaneContextItem | undefined | Promise<PaneContextItem | undefined>;

export const PaneContextScopeContext = createContext<PaneContextScope | undefined>(undefined);

interface Registration {
    readonly token: object;
    readonly provider: PaneContextProvider;
}

const providers = new Map<string, Map<string, Registration>>();
const listeners = new Set<() => void>();
const draftListeners = new Set<(scope: PaneContextScope, text: string) => void>();
let version = 0;

function changed(): void {
    version += 1;
    for (const listener of listeners) listener();
}

export function usePaneContextScope(): PaneContextScope | undefined {
    return useContext(PaneContextScopeContext);
}

export function registerPaneContext(scope: PaneContextScope, provider: PaneContextProvider): () => void {
    let views = providers.get(scope.tab);
    if (views === undefined) {
        views = new Map();
        providers.set(scope.tab, views);
    }
    const registration = { token: {}, provider };
    views.set(scope.view, registration);
    changed();
    return () => {
        const current = providers.get(scope.tab);
        if (current?.get(scope.view)?.token !== registration.token) return;
        current.delete(scope.view);
        if (current.size === 0) providers.delete(scope.tab);
        changed();
    };
}

export function usePaneContextProvider(provider: PaneContextProvider | undefined): void {
    const scope = usePaneContextScope();
    const current = useRef(provider);
    current.current = provider;
    const enabled = provider !== undefined;
    useEffect(() => {
        if (scope === undefined || !enabled) return undefined;
        return registerPaneContext(scope, () => current.current?.());
    }, [scope?.tab, scope?.view, enabled]);
}

export function paneContextProvider(scope: PaneContextScope): PaneContextProvider | undefined {
    return providers.get(scope.tab)?.get(scope.view)?.provider;
}

export function usePaneContextVersion(): number {
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => version,
        () => 0,
    );
}

export function requestPaneDraft(scope: PaneContextScope, text: string): void {
    for (const listener of draftListeners) listener(scope, text);
}

export function subscribePaneDrafts(listener: (scope: PaneContextScope, text: string) => void): () => void {
    draftListeners.add(listener);
    return () => draftListeners.delete(listener);
}
