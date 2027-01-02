import { readFileSync } from "node:fs";

import type { IncludedExtensionSettings } from "../../../src/extensions/included-state.ts";

const MAX_CONFIG_BYTES = 1024 * 1024;

export type IncludedSettingsRead =
    | { readonly state: "missing" }
    | { readonly state: "unusable" }
    | { readonly state: "read"; readonly settings: IncludedExtensionSettings };

// Reads the included-extension switches from config.json. A missing file is its own state, because the callers disagree on what it means.
export function readIncludedSettings(configPath: string): IncludedSettingsRead {
    let text: string;
    try {
        text = readFileSync(configPath, "utf8");
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? { state: "missing" } : { state: "unusable" };
    }
    if (text.length > MAX_CONFIG_BYTES) return { state: "unusable" };
    try {
        return { state: "read", settings: settingsOf(JSON.parse(text)) };
    } catch {
        return { state: "unusable" };
    }
}

function settingsOf(raw: unknown): IncludedExtensionSettings {
    if (typeof raw !== "object" || raw === null) return {};
    const fields = raw as { readonly disabled_included_extensions?: unknown; readonly experimental?: unknown };
    const disabled = Array.isArray(fields.disabled_included_extensions)
        ? fields.disabled_included_extensions.filter((id): id is string => typeof id === "string")
        : [];
    const experimental = typeof fields.experimental === "object" && fields.experimental !== null
        ? { feedback: (fields.experimental as { readonly feedback?: unknown }).feedback === true }
        : undefined;
    return { disabled_included_extensions: disabled, experimental };
}
