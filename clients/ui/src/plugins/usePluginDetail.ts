import { useMemo, useState } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import type { PluginListing } from "./catalog.ts";
import { removeInstalledPlugin, turnPlugin } from "./installedActions.ts";
import { useInstallStates } from "./installState.ts";
import { usePluginReport } from "./report.ts";
import { usePluginInstall } from "./usePluginInstall.ts";
import { usePluginSignIn } from "./usePluginSignIn.ts";

// Everything the plugin page reads and does.
export function usePluginDetail(bridge: DesktopBridge | undefined, listing: PluginListing) {
    const ids = useMemo(() => [listing.id], [listing]);
    const states = useInstallStates(bridge, ids);
    const state = states.stateOf(listing.id);
    const [report, beginReport] = usePluginReport();
    const install = usePluginInstall(bridge, beginReport, states.reread);
    const signIn = usePluginSignIn(bridge, listing, states.revision, beginReport);
    const [removing, setRemoving] = useState(false);
    const record = state.phase === "installed" ? state.record : undefined;
    const plugin = { id: listing.id, name: listing.name };

    function toggle(): void {
        if (bridge === undefined || record === undefined) return;
        void turnPlugin(bridge, plugin, !record.enabled, beginReport(), states.reread);
    }

    function confirmRemove(): void {
        if (bridge === undefined) return;
        setRemoving(false);
        void removeInstalledPlugin(bridge, plugin, beginReport(), states.reread);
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
