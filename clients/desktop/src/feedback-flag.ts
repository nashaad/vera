import { FEEDBACK_EXTENSION_ID, isIncludedExtensionOn } from "../../../src/extensions/included-state.ts";

import { readIncludedSettings } from "./included-settings-file.ts";

// Off unless config.json turns experimental.feedback on. Every failure to read the file also leaves it off.
export function feedbackFlagIn(configPath: string): boolean {
    const read = readIncludedSettings(configPath);
    return read.state === "read" && isIncludedExtensionOn(FEEDBACK_EXTENSION_ID, read.settings);
}
