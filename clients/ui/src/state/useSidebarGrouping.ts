import { useEffect, useSyncExternalStore } from "react";

import {
    DEFAULT_SIDEBAR_SETTINGS,
    parseSidebarSettings,
    type SidebarSettings,
    type WorkGrouping,
} from "../protocol/sidebarSettings.ts";
import type { SidebarGrouping } from "../protocol/sidebarTree.ts";

let settings: SidebarSettings = DEFAULT_SIDEBAR_SETTINGS;
let loading: Promise<void> | undefined;
// A choice made before the file is read wins over the file.
let earlySidebar: SidebarGrouping | undefined;
let earlyWork: WorkGrouping | undefined;
let loaded = false;
const listeners = new Set<() => void>();

function publish(next: SidebarSettings): void {
    settings = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function load(): void {
    if (loading !== undefined) return;
    const bridge = window.veraDesktop;
    if (bridge === undefined) {
        loaded = true;
        loading = Promise.resolve();
        return;
    }
    loading = bridge.loadSidebarSettings()
        .then((saved) => parseSidebarSettings(saved) ?? DEFAULT_SIDEBAR_SETTINGS, () => DEFAULT_SIDEBAR_SETTINGS)
        .then((saved) => {
            loaded = true;
            const next: SidebarSettings = {
                ...saved,
                ...(earlySidebar === undefined ? {} : { groupBy: earlySidebar }),
                ...(earlyWork === undefined ? {} : { workGroupBy: earlyWork }),
            };
            if (earlySidebar !== undefined || earlyWork !== undefined) bridge.saveSidebarSettings(next);
            earlySidebar = undefined;
            earlyWork = undefined;
            publish(next);
        });
}

export function setSidebarGrouping(groupBy: SidebarGrouping): void {
    if (settings.groupBy === groupBy) return;
    const next: SidebarSettings = { ...settings, groupBy };
    if (!loaded) earlySidebar = groupBy;
    else window.veraDesktop?.saveSidebarSettings(next);
    publish(next);
}

export function useSidebarGrouping(): SidebarGrouping {
    useEffect(load, []);
    return useSyncExternalStore(subscribe, () => settings.groupBy);
}

export function setWorkGrouping(workGroupBy: WorkGrouping): void {
    if ((settings.workGroupBy ?? "state") === workGroupBy && loaded) return;
    const next: SidebarSettings = { ...settings, workGroupBy };
    if (!loaded) earlyWork = workGroupBy;
    else window.veraDesktop?.saveSidebarSettings(next);
    publish(next);
}

export function useWorkGrouping(): WorkGrouping {
    useEffect(load, []);
    return useSyncExternalStore(subscribe, () => settings.workGroupBy ?? "state");
}
