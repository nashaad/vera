import { useCallback, useSyncExternalStore } from "react";

import type { DesktopBridge, ProviderStatus } from "../protocol/bridge.ts";
import { parseModelSettings } from "./settings.ts";

export const REFRESH_RUNNING_NOTICE = "A refresh is already running.";

export type CatalogRefreshOwner =
    | { readonly kind: "models" }
    | { readonly kind: "provider"; readonly provider: string };

export interface CatalogRefreshNotice {
    readonly text: string;
    readonly tone: "status" | "alert";
}

export interface CatalogRefreshState {
    readonly owner: CatalogRefreshOwner | undefined;
    readonly running: boolean;
    readonly notice: CatalogRefreshNotice | undefined;
}

export const MODELS_REFRESH_OWNER: CatalogRefreshOwner = { kind: "models" };

export function providerRefreshOwner(provider: string): CatalogRefreshOwner {
    return { kind: "provider", provider };
}

export function sameCatalogRefreshOwner(left: CatalogRefreshOwner | undefined, right: CatalogRefreshOwner): boolean {
    if (left === undefined) return false;
    if (left.kind === "models" && right.kind === "models") return true;
    if (left.kind === "provider" && right.kind === "provider") return left.provider === right.provider;
    return false;
}

const IDLE: CatalogRefreshState = { owner: undefined, running: false, notice: undefined };

interface BridgeStore {
    state: CatalogRefreshState;
    readonly listeners: Set<() => void>;
}

// One live refresh and its latest result per bridge, so leaving a settings page does not drop them.
const stores = new WeakMap<object, BridgeStore>();
const reloaders = new WeakMap<object, Set<() => Promise<void> | void>>();

function storeFor(bridge: object): BridgeStore {
    let store = stores.get(bridge);
    if (store === undefined) {
        store = { state: IDLE, listeners: new Set() };
        stores.set(bridge, store);
    }
    return store;
}

function setState(store: BridgeStore, state: CatalogRefreshState): void {
    store.state = state;
    for (const listener of [...store.listeners]) listener();
}

export function catalogRefreshState(bridge: object): CatalogRefreshState {
    return stores.get(bridge)?.state ?? IDLE;
}

export function subscribeCatalogRefresh(bridge: object, listener: () => void): () => void {
    const store = storeFor(bridge);
    store.listeners.add(listener);
    return () => { store.listeners.delete(listener); };
}

export function useCatalogRefresh(bridge: object): CatalogRefreshState {
    const subscribe = useCallback((listener: () => void) => subscribeCatalogRefresh(bridge, listener), [bridge]);
    const read = useCallback(() => catalogRefreshState(bridge), [bridge]);
    return useSyncExternalStore(subscribe, read, read);
}

export function beginCatalogRefresh(bridge: object, owner: CatalogRefreshOwner, text: string): boolean {
    const store = storeFor(bridge);
    if (store.state.running) return false;
    setState(store, { owner, running: true, notice: { text, tone: "status" } });
    return true;
}

export function updateCatalogRefresh(bridge: object, owner: CatalogRefreshOwner, text: string, tone: "status" | "alert" = "status"): void {
    const store = stores.get(bridge);
    if (store === undefined || !store.state.running || !sameCatalogRefreshOwner(store.state.owner, owner)) return;
    if (store.state.notice?.text === text && store.state.notice.tone === tone) return;
    setState(store, { ...store.state, notice: { text, tone } });
}

export function endCatalogRefresh(bridge: object, notice?: CatalogRefreshNotice): void {
    const store = stores.get(bridge);
    if (store === undefined || !store.state.running) return;
    setState(store, { owner: store.state.owner, running: false, notice });
}

export function clearCatalogRefresh(bridge: object, owner: CatalogRefreshOwner, notify = true): void {
    const store = stores.get(bridge);
    if (store === undefined || store.state.running || !sameCatalogRefreshOwner(store.state.owner, owner)) return;
    if (store.state === IDLE) return;
    if (notify) setState(store, IDLE);
    else store.state = IDLE;
}

export function registerCatalogReload(bridge: object, reload: () => Promise<void> | void): () => void {
    let set = reloaders.get(bridge);
    if (set === undefined) {
        set = new Set();
        reloaders.set(bridge, set);
    }
    set.add(reload);
    return () => {
        set.delete(reload);
        if (set.size === 0 && reloaders.get(bridge) === set) reloaders.delete(bridge);
    };
}

export async function reloadCatalogPages(bridge: object): Promise<void> {
    const set = reloaders.get(bridge);
    if (set === undefined) return;
    for (const reload of [...set]) await reload();
}

export function refreshTargets(providers: readonly ProviderStatus[], refreshable: readonly string[] | undefined): readonly ProviderStatus[] {
    const ids = new Set(refreshable ?? []);
    return providers.filter((provider) => provider.enabled && ids.has(provider.id));
}

export interface CatalogRefreshResult {
    readonly succeeded: number;
    readonly failures: readonly string[];
}

export async function refreshCatalogs(
    bridge: Pick<DesktopBridge, "refreshCatalog">,
    targets: readonly ProviderStatus[],
    workspace: string | undefined,
    reload: () => Promise<void>,
    progress: (name: string) => void,
): Promise<CatalogRefreshResult> {
    let succeeded = 0;
    const failures: string[] = [];
    for (const provider of targets) {
        progress(provider.name);
        try {
            const result = await bridge.refreshCatalog(provider.id, workspace);
            if (result.ok) succeeded += 1;
            else failures.push(`${provider.name}: ${result.reason}`);
        } catch {
            failures.push(`${provider.name}: refresh failed`);
        }
        try {
            await reload();
        } catch {
            failures.push(`${provider.name}: could not reload models`);
        }
    }
    return { succeeded, failures };
}

export function refreshFailureNotice(succeeded: number, failures: readonly string[]): string {
    const prefix = succeeded > 0
        ? `Refreshed ${succeeded} ${succeeded === 1 ? "provider" : "providers"}.`
        : "Refresh failed.";
    return `${prefix} ${failures.join("; ")}`;
}

export function refreshedModelCount(settings: unknown, providerIds: readonly string[]): number | undefined {
    const parsed = parseModelSettings(settings);
    if (parsed === undefined) return undefined;
    const ids = new Set(providerIds);
    return parsed.catalog.filter((entry) => ids.has(entry.provider)).length;
}

export function modelsRefreshedNotice(count: number | undefined): string {
    if (count === undefined) return "Models refreshed.";
    return `Models refreshed. ${count} ${count === 1 ? "model" : "models"}.`;
}
