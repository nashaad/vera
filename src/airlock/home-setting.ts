// Whether this Vera home has Airlock on, for code that has no session config.
import { join } from "node:path";

import { parseAirlockConfig } from "../config/airlock.ts";
import { collectConfigProblem } from "../config/diagnostic.ts";
import { veraHomeDirectory } from "../profile-paths.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";
import { airlockInstalledIn } from "./state-paths.ts";

/**
 * True when config.json turns Airlock on, when it or its `airlock` entry cannot be read, or when it is
 * missing from a home with Airlock installed.
 */
export function airlockOnInHome(): boolean {
    let entry: unknown;
    try {
        const config: unknown = JSON.parse(readRegularFileTextSync(join(veraHomeDirectory(), "config.json")));
        if (typeof config !== "object" || config === null || Array.isArray(config)) return true;
        entry = (config as { airlock?: unknown }).airlock;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true;
        // The config.json written in its place has Airlock on where Airlock is installed.
        return airlockInstalledIn(veraHomeDirectory());
    }
    const { value, problem } = collectConfigProblem(() => parseAirlockConfig(entry));
    return problem !== undefined || value?.enabled === true;
}
