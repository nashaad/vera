import { isIncludedExtensionOn, PROJECTS_EXTENSION_ID } from "../../../src/extensions/included-state.ts";

import { readIncludedSettings } from "./included-settings-file.ts";

// A missing or unreadable file leaves Projects on; an oversized or invalid one leaves it off.
export function projectsFlagIn(configPath: string): boolean {
    const read = readIncludedSettings(configPath);
    if (read.state === "missing") return true;
    if (read.state === "unusable") return false;
    return isIncludedExtensionOn(PROJECTS_EXTENSION_ID, read.settings);
}
