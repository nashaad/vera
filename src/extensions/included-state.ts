// Whether an included extension is on, given the config.json settings that switch included extensions.
// Kept free of file access so the desktop window can share it with the host.

export const PROJECTS_EXTENSION_ID = "vera.projects";

export const PROJECTS_OFF_MESSAGE = "Projects are off. Remove vera.projects from disabled_included_extensions in config.json.";

export interface IncludedExtensionSettings {
    readonly disabled_included_extensions?: readonly string[];
}

export function isIncludedExtensionOn(id: string, settings: IncludedExtensionSettings): boolean {
    return !(settings.disabled_included_extensions ?? []).includes(id);
}
