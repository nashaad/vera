import { useEffect, useState } from "react";

import type { DesktopBridge, ExtensionFailure } from "../protocol/bridge.ts";

export type FailureState =
    | { readonly phase: "loading" }
    | { readonly phase: "ok"; readonly failures: readonly ExtensionFailure[] }
    | { readonly phase: "failed"; readonly reason: string };

// Read again when the connection attaches, so an answer from a stopped host does not stay.
export function useExtensionFailures(bridge: DesktopBridge | undefined, attached: boolean, reload: number): FailureState {
    const [state, setState] = useState<FailureState>({ phase: "loading" });
    useEffect(() => {
        if (bridge === undefined) {
            setState({ phase: "failed", reason: "This window has no host bridge." });
            return undefined;
        }
        let live = true;
        setState({ phase: "loading" });
        bridge.readExtensionFailures().then(
            (result) => {
                if (!live) return;
                setState(result.ok ? { phase: "ok", failures: result.failures } : { phase: "failed", reason: result.reason });
            },
            () => {
                if (live) setState({ phase: "failed", reason: "The extension list did not load." });
            },
        );
        return () => {
            live = false;
        };
    }, [bridge, attached, reload]);
    return state;
}
