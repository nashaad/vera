import { useEffect, useState } from "react";

import type { DesktopBridge, ExtensionFailure } from "../protocol/bridge.ts";
import { ownReconnectAsked } from "./ownReconnect.ts";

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
        // The last answer stays up until the host is there to give the next one.
        if (!attached) return undefined;
        let live = true;
        setState((current) => current.phase === "ok" ? current : { phase: "loading" });
        const show = (next: FailureState): void => {
            if (!live) return;
            setState((current) => next.phase === "failed" && current.phase === "ok" && ownReconnectAsked() ? current : next);
        };
        bridge.readExtensionFailures().then(
            (result) => show(result.ok ? { phase: "ok", failures: result.failures } : { phase: "failed", reason: result.reason }),
            () => show({ phase: "failed", reason: "The extension list did not load." }),
        );
        return () => {
            live = false;
        };
    }, [bridge, attached, reload]);
    return state;
}
