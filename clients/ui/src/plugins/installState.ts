import { useCallback, useEffect, useState } from "react";

import type { DesktopBridge, PluginRecordState, PluginStateResult } from "../protocol/bridge.ts";
import { usePluginsChanged } from "./changes.ts";

export type InstallState =
    | { readonly phase: "unavailable" }
    | { readonly phase: "loading" }
    | { readonly phase: "failed"; readonly reason: string }
    | { readonly phase: "absent" }
    | { readonly phase: "installed"; readonly record: PluginRecordState }
    // A plugin with this name is installed, but not from this build's catalog.
    | { readonly phase: "other"; readonly record: PluginRecordState };

const UNAVAILABLE: InstallState = { phase: "unavailable" };
const LOADING: InstallState = { phase: "loading" };

export function installState(result: PluginStateResult): InstallState {
    if (!result.ok) return { phase: "failed", reason: result.reason };
    if (result.record === null) return { phase: "absent" };
    return { phase: result.record.from_catalog ? "installed" : "other", record: result.record };
}

export interface InstallStates {
    readonly stateOf: (id: string) => InstallState;
    // Reads the records again; the last answers stay on screen meanwhile.
    readonly reread: () => void;
    // Changes each time the records are read again.
    readonly revision: number;
}

// `ids` must keep its identity between renders.
export function useInstallStates(bridge: DesktopBridge | undefined, ids: readonly string[]): InstallStates {
    const [states, setStates] = useState<Readonly<Record<string, InstallState>>>({});
    const [revision, setRevision] = useState(0);
    const reread = useCallback(() => setRevision((current) => current + 1), []);
    usePluginsChanged(reread);

    useEffect(() => {
        if (bridge === undefined) return undefined;
        let live = true;
        const keep = (id: string, state: InstallState): void => {
            if (live) setStates((current) => ({ ...current, [id]: state }));
        };
        for (const id of ids) {
            bridge.readPluginState(id).then(
                (result) => keep(id, installState(result)),
                () => keep(id, { phase: "failed", reason: "Vera could not check whether this plugin is installed." }),
            );
        }
        return () => {
            live = false;
        };
    }, [bridge, ids, revision]);

    useEffect(() => {
        window.addEventListener("focus", reread);
        return () => window.removeEventListener("focus", reread);
    }, [reread]);

    const stateOf = (id: string): InstallState => bridge === undefined ? UNAVAILABLE : states[id] ?? LOADING;
    return { stateOf, reread, revision };
}
