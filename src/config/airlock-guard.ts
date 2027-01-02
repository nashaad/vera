// A config.json that cannot be used must not leave tools on the computer of a home that uses Airlock.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import type { VeraConfig } from "../config.ts";
import { AIRLOCK_FLAG_FIELD } from "./airlock.ts";

/** Stands in `airlock_unreadable` for the whole file rather than one field. */
export const WHOLE_CONFIG = "config.json";

// By config path: whether this process has seen Airlock on there.
const usedAirlock = new Set<string>();

export function noteAirlockUse(path: string, config: VeraConfig): void {
    const on = config.airlock?.enabled === true || config.airlock_unreadable === AIRLOCK_FLAG_FIELD;
    if (on) usedAirlock.add(path);
}

/** The config to run with when the file at `path` cannot be used and `config` stands in for it. */
export function guardUnusableConfig(path: string, config: VeraConfig): VeraConfig {
    const usesAirlock = usedAirlock.has(path) || existsSync(join(dirname(path), "airlock", "install.json"));
    return usesAirlock ? { ...config, airlock_unreadable: WHOLE_CONFIG } : config;
}
