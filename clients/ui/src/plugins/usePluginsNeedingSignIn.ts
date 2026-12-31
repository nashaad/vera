import { useCallback, useEffect, useRef, useState } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import { usePluginsChanged } from "./changes.ts";

// The names of plugins that are on but have a server with no usable sign-in. Read while `visible`, again after
// a plugin change and when the window gets focus. Only the latest read is kept; a failed read means none.
export function usePluginsNeedingSignIn(bridge: DesktopBridge | undefined, visible: boolean): readonly string[] {
    const [names, setNames] = useState<readonly string[]>([]);
    const reads = useRef(0);

    const read = useCallback(() => {
        if (bridge === undefined) return;
        const mine = ++reads.current;
        const keep = (list: readonly string[]): void => {
            if (mine === reads.current) setNames(list);
        };
        bridge.pluginsNeedingSignIn().then(keep, () => keep([]));
    }, [bridge]);

    const readIfVisible = useCallback(() => {
        if (visible) read();
    }, [visible, read]);

    usePluginsChanged(readIfVisible);

    useEffect(() => {
        readIfVisible();
    }, [readIfVisible]);

    useEffect(() => {
        window.addEventListener("focus", readIfVisible);
        return () => window.removeEventListener("focus", readIfVisible);
    }, [readIfVisible]);

    return names;
}
