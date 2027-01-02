// Whether an included extension is on, given the config.json settings that switch included extensions.
// Kept free of file access so the desktop window can share it with the host.

export const PROJECTS_EXTENSION_ID = "vera.projects";
export const FEEDBACK_EXTENSION_ID = "vera.feedback";

export const PROJECTS_OFF_MESSAGE = "Projects are off. Remove vera.projects from disabled_included_extensions in config.json.";

export const FEEDBACK_OFF_MESSAGE = "Feedback is off. Set experimental.feedback to true in config.json.";

export interface IncludedExperimentalSettings {
    readonly feedback?: boolean;
}

export interface IncludedExtensionSettings {
    readonly disabled_included_extensions?: readonly string[];
    readonly experimental?: IncludedExperimentalSettings;
}

export function isIncludedExtensionOn(id: string, settings: IncludedExtensionSettings): boolean {
    if ((settings.disabled_included_extensions ?? []).includes(id)) return false;
    if (id === FEEDBACK_EXTENSION_ID) return settings.experimental?.feedback === true;
    return true;
}
