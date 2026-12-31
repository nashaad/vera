import { useMemo, useState } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import { listingNeedsSignIn, type PluginListing } from "./catalog.ts";
import { removeInstalledPlugin, turnPlugin } from "./installedActions.ts";
import { useInstallStates } from "./installState.ts";
import { usePluginReport } from "./report.ts";
import { usePluginInstall } from "./usePluginInstall.ts";
import { usePluginSignIn } from "./usePluginSignIn.ts";
import { itemName } from "./itemNames.ts";

// Everything the plugin page reads and does.
export function usePluginDetail(bridge: DesktopBridge | undefined, listing: PluginListing, visible: boolean) {
    const ids = useMemo(() => [listing.id], [listing]);
    const states = useInstallStates(bridge, ids);
    const state = states.stateOf(listing.id);
    const { report, begin, changed } = usePluginReport(visible);
    const install = usePluginInstall(bridge, begin, changed);
    const target = { server: listing.mcp[0]?.name ?? listing.id, name: itemName(listing.name), needed: listingNeedsSignIn(listing) };
    const signIn = usePluginSignIn(bridge, target, states.revision, begin, changed);
    const [removing, setRemoving] = useState(false);
    const record = state.phase === "installed" ? state.record : undefined;
    const plugin = { id: listing.id, name: itemName(listing.name) };

    function toggle(): void {
        if (bridge === undefined || record === undefined) return;
        void turnPlugin(bridge, plugin, !record.enabled, begin(), changed);
    }

    function confirmRemove(): void {
        if (bridge === undefined) return;
        setRemoving(false);
        void removeInstalledPlugin(bridge, plugin, begin(), changed);
    }

    function openFolder(): void {
        if (record?.installed_path !== undefined) void bridge?.revealFolder(record.installed_path);
    }

    return {
        state,
        record,
        report,
        install,
        signIn,
        retry: states.reread,
        toggle,
        removing,
        askRemove: () => setRemoving(true),
        cancelRemove: () => setRemoving(false),
        confirmRemove,
        openFolder,
    };
}
