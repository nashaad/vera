import { useEffect, useState, useSyncExternalStore } from "react";

import { DEFAULT_ARC_HOME_SETTINGS, type ArcHomeSettings } from "../../../protocol/arcHomeSettings.ts";
import type { DesktopBridge } from "../../../protocol/bridge.ts";

export interface HomeSettingsState {
    readonly settings: ArcHomeSettings;
    update(next: ArcHomeSettings): void;
}

interface SettingsStore {
    subscribe(listener: () => void): () => void;
    getSnapshot(): ArcHomeSettings;
    update(next: ArcHomeSettings): void;
    load(): void;
}

// One store per bridge, so every Arc tab shows the same settings and saves the newest copy.
const storesByBridge = new WeakMap<DesktopBridge, SettingsStore>();

function createSettingsStore(bridge: DesktopBridge | undefined): SettingsStore {
    let settings = DEFAULT_ARC_HOME_SETTINGS;
    let changed = false;
    let loaded = false;
    let loading: Promise<void> | undefined;
    const listeners = new Set<() => void>();
    const notify = () => {
        for (const listener of listeners) listener();
    };
    return {
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        getSnapshot() {
            return settings;
        },
        update(next) {
            changed = true;
            settings = next;
            notify();
            bridge?.saveArcHomeSettings(next);
        },
        // A failed load clears `loading`, so the next mount asks again.
        load() {
            if (!bridge || loaded || loading) return;
            loading = bridge.loadArcHomeSettings().then((saved) => {
                loaded = true;
                if (changed) return;
                settings = saved;
                notify();
            }, () => {
                loading = undefined;
            });
        },
    };
}

function storeFor(bridge: DesktopBridge): SettingsStore {
    let store = storesByBridge.get(bridge);
    if (!store) {
        store = createSettingsStore(bridge);
        storesByBridge.set(bridge, store);
    }
    return store;
}

// A change made before the saved settings arrive wins over them.
export function useHomeSettings(bridge: DesktopBridge | undefined): HomeSettingsState {
    const [ownStore] = useState(() => createSettingsStore(undefined));
    const store = bridge ? storeFor(bridge) : ownStore;
    const settings = useSyncExternalStore(store.subscribe, store.getSnapshot);
    useEffect(() => {
        store.load();
    }, [store]);
    return { settings, update: store.update };
}
