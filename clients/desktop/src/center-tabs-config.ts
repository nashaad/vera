import { readFileSync } from "node:fs";

import { parseCenterTabsConfig, type CenterTabsConfig } from "../../ui/src/layout/center-config.ts";

const MAX_CONFIG_BYTES = 1024 * 1024;

// Reads only `desktop.centerTabs` from config.json. A missing, oversized or unreadable file, or a value
// that is not a whole number from 1 to 16, leaves the default.
export function centerTabsIn(configPath: string): CenterTabsConfig {
    try {
        const text = readFileSync(configPath, "utf8");
        if (text.length > MAX_CONFIG_BYTES) return parseCenterTabsConfig(undefined);
        const raw = JSON.parse(text) as { readonly desktop?: { readonly centerTabs?: unknown } } | null;
        return parseCenterTabsConfig(raw?.desktop?.centerTabs);
    } catch {
        return parseCenterTabsConfig(undefined);
    }
}
