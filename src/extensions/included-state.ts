// Whether an included extension is on, given the config.json settings that switch included extensions.
// Kept free of file access so the desktop window can share it with the host.

import type { VeraExperimentalConfig } from "../config.ts";

export const PROJECTS_EXTENSION_ID = "vera.projects";

export const PROJECTS_OFF_MESSAGE = "Projects are off. Set experimental.projects to true in config.json.";

export interface IncludedExtensionSettings {
    readonly disabled_included_extensions?: readonly string[];
    readonly experimental?: Pick<VeraExperimentalConfig, "projects">;
}

export function isIncludedExtensionOn(id: string, settings: IncludedExtensionSettings): boolean {
    if (id === PROJECTS_EXTENSION_ID && settings.experimental?.projects !== true) return false;
    return !(settings.disabled_included_extensions ?? []).includes(id);
}
