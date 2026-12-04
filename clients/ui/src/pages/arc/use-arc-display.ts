import { useState } from "react";

import { readArcDisplay, writeArcDisplay } from "./helpers.ts";
import type { ArcDisplaySettings, ArcPageName } from "./types.ts";

function storage(): Storage | undefined {
    try {
        return typeof window === "undefined" ? undefined : window.localStorage;
    } catch {
        return undefined;
    }
}

export function useArcDisplay(
    page: ArcPageName,
    savedView?: ArcDisplaySettings,
    startInList = false,
): [ArcDisplaySettings, (value: ArcDisplaySettings) => void] {
    const [value, setValue] = useState(() => {
        const initial = savedView ?? readArcDisplay(storage(), page, true);
        return startInList ? { ...initial, layout: "list" as const } : initial;
    });
    const change = (next: ArcDisplaySettings): void => {
        setValue(next);
        if (savedView === undefined) writeArcDisplay(storage(), page, next);
    };
    return [value, change];
}
