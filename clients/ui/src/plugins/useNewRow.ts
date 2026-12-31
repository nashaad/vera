import { useEffect, useRef } from "react";

import type { PluginItem } from "./items.ts";

// Calls `onNew` with the key of a plugin that was not there at the previous read. `ready` is false while reading.
export function useNewRow(items: readonly PluginItem[], ready: boolean, onNew: (key: string) => void): void {
    const known = useRef<ReadonlySet<string> | undefined>(undefined);
    useEffect(() => {
        if (!ready) return;
        const keys = new Set(items.filter((item) => item.kind !== "skills").map((item) => item.key));
        const before = known.current;
        known.current = keys;
        if (before === undefined) return;
        const added = [...keys].find((key) => !before.has(key));
        if (added !== undefined) onNew(added);
    }, [items, ready, onNew]);
}
