// Whether this Vera home has Airlock on, for code that has no session config.
import { join } from "node:path";

import { parseAirlockSetting } from "../config/airlock.ts";
import { collectConfigProblem } from "../config/diagnostic.ts";
import { veraHomeDirectory } from "../profile-paths.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";
import { airlockInstalledIn } from "./state-paths.ts";

/**
 * True when config.json turns Airlock on, when it or its `airlock` entry cannot be read or lacks the
 * experimental flag, or when it is missing from a home with Airlock installed.
 */
export function airlockOnInHome(): boolean {
    let config: unknown;
    try {
        config = JSON.parse(readRegularFileTextSync(join(veraHomeDirectory(), "config.json")));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true;
        // The config.json written in its place has Airlock on where Airlock is installed.
        return airlockInstalledIn(veraHomeDirectory());
    }
    if (typeof config !== "object" || config === null || Array.isArray(config)) return true;
    const { value, problem } = collectConfigProblem(() => parseAirlockSetting(config));
    return problem !== undefined || value?.enabled === true;
}
