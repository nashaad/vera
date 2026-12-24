import { useEffect, useState } from "react";

import { ownReconnectAsked } from "../plugins/ownReconnect.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import {
    folderReadOutcome,
    LOADING,
    NO_ANSWER_REASON,
    NO_BRIDGE_REASON,
    readingStartState,
    type FolderReadState,
} from "./folderReading.ts";

// Asks the host what a new session in `folder` would load, or in a chat when there is none. `reload` reads again when it changes.
export function useFolderCustomizations(
    bridge: DesktopBridge | undefined,
    folder: string | undefined,
    connected: boolean,
    reload: number,
): FolderReadState {
    const [state, setState] = useState<FolderReadState>(LOADING);
    useEffect(() => {
        if (bridge === undefined) {
            setState({ phase: "failed", reason: NO_BRIDGE_REASON });
            return undefined;
        }
        setState(readingStartState);
        if (!connected) return undefined;
        let live = true;
        const show = (next: FolderReadState): void => {
            if (!live) return;
            // A read cut off by a reconnect this window asked for leaves the list as it was.
            setState((current) => next.phase === "failed" && current.phase === "ready" && ownReconnectAsked() ? current : next);
        };
        bridge.readFolderCustomizations(folder).then(
            (result) => show(folderReadOutcome(result)),
            () => show({ phase: "failed", reason: NO_ANSWER_REASON }),
        );
        return () => {
            live = false;
        };
    }, [bridge, folder, connected, reload]);
    return state;
}
