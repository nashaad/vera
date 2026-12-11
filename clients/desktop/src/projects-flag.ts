import { readFileSync } from "node:fs";

import { isIncludedExtensionOn, PROJECTS_EXTENSION_ID } from "../../../src/extensions/included-state.ts";

const MAX_CONFIG_BYTES = 1024 * 1024;

// Reads only `disabled_included_extensions` from config.json. A missing or unreadable file leaves Projects on; an oversized one leaves it off.
export function projectsFlagIn(configPath: string): boolean {
    try {
        const text = readFileSync(configPath, "utf8");
        if (text.length > MAX_CONFIG_BYTES) return false;
        const raw = JSON.parse(text) as { readonly disabled_included_extensions?: unknown } | null;
        const disabled = Array.isArray(raw?.disabled_included_extensions)
            ? raw.disabled_included_extensions.filter((id): id is string => typeof id === "string")
            : [];
        return isIncludedExtensionOn(PROJECTS_EXTENSION_ID, { disabled_included_extensions: disabled });
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
}
