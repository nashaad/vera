import { useState, type ReactNode } from "react";

import type { DesktopExtensionsState } from "../customize/useDesktopExtensions.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { removeInstalledPlugin, turnPlugin, type InstalledPluginActions } from "./installedActions.ts";
import { pluginName, pluginOff, type PluginItem } from "./items.ts";
import { itemName } from "./itemNames.ts";
import { RemovePluginSheet } from "./RemovePluginSheet.tsx";
import type { ShowReport } from "./report.ts";

interface Wiring {
    readonly bridge: DesktopBridge | undefined;
    readonly extensions: DesktopExtensionsState;
    // The name a plugin is shown by.
    readonly shownName: (item: PluginItem) => string | undefined;
    readonly beginReport: () => ShowReport;
    readonly changed: () => void;
    // Called once the person has answered that something should be removed.
    readonly onRemoving?: () => void;
}

export interface ItemChanges {
    readonly changesFor: (item: PluginItem) => InstalledPluginActions | undefined;
    // The question asked before anything is removed.
    readonly confirmation: ReactNode;
}

export function useItemChanges({ bridge, extensions, shownName, beginReport, changed, onRemoving }: Wiring): ItemChanges {
    const [removing, setRemoving] = useState<PluginItem | undefined>(undefined);

    const nameOf = (item: PluginItem): string => itemName(shownName(item) ?? pluginName(item));

    function changesFor(item: PluginItem): InstalledPluginActions | undefined {
        if (bridge === undefined) return undefined;
        const extension = item.extension;
        if (extension !== undefined) {
            return {
                off: !extension.enabled,
                onToggle: () => extensions.toggle(extension.id, !extension.enabled),
                onRemove: () => setRemoving(item),
            };
        }
        if (item.kind !== "plugins") return undefined;
        const off = pluginOff(item);
        const plugin = { id: item.name, name: nameOf(item) };
        return {
            off,
            onToggle: () => { void turnPlugin(bridge, plugin, off, beginReport(), changed); },
            onRemove: () => setRemoving(item),
        };
    }

    function remove(item: PluginItem): void {
        setRemoving(undefined);
        onRemoving?.();
        if (item.extension !== undefined) extensions.remove(item.extension.id);
        else if (bridge !== undefined) void removeInstalledPlugin(bridge, { id: item.name, name: nameOf(item) }, beginReport(), changed);
    }

    const confirmation = removing === undefined ? null : (
        <RemovePluginSheet
            name={nameOf(removing)}
            {...(removing.extension === undefined ? {} : { effect: "Its themes and commands stop loading." })}
            onCancel={() => setRemoving(undefined)}
            onConfirm={() => remove(removing)}
        />
    );

    return { changesFor, confirmation };
}
