import { join } from "node:path";

import { DEFAULT_ARC_HOME_SETTINGS, parseArcHomeSettings, type ArcHomeSettings } from "../../ui/src/protocol/arcHomeSettings.ts";
import { JsonFileStore } from "./json-file-store.ts";

// Room for 20 notes with titles of up to 300 characters, plus the sections.
const MAX_ARC_HOME_SETTINGS_BYTES = 16_384;

// The Arc Home page's settings sit beside the sidebar's in the desktop's directory under the home.
export function arcHomeSettingsPath(home: string): string {
    return join(home, "machine", "desktop", "arc-home.json");
}

export class ArcHomeSettingsStore extends JsonFileStore<ArcHomeSettings> {
    constructor(path: string) {
        super(path, MAX_ARC_HOME_SETTINGS_BYTES, parseArcHomeSettings);
    }

    // The build's default when the file is missing or damaged.
    read(): ArcHomeSettings {
        return this.load() ?? DEFAULT_ARC_HOME_SETTINGS;
    }
}
