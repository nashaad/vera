import { readFileSync } from "node:fs";

import { isIncludedExtensionOn, PROJECTS_EXTENSION_ID } from "../../../src/extensions/included-state.ts";

const MAX_CONFIG_BYTES = 1024 * 1024;

// Reads only `experimental.projects` from config.json. A missing, oversized or unreadable file leaves Projects off.
export function projectsFlagIn(configPath: string): boolean {
    try {
        const text = readFileSync(configPath, "utf8");
        if (text.length > MAX_CONFIG_BYTES) return false;
        const raw = JSON.parse(text) as { readonly experimental?: { readonly projects?: unknown } } | null;
        return isIncludedExtensionOn(PROJECTS_EXTENSION_ID, { experimental: { projects: raw?.experimental?.projects === true } });
    } catch {
        return false;
    }
}
