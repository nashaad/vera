// Reads the `airlock` entry on its own, so no repair drops it without the person saying so.
import { existsSync } from "node:fs";
import { dirname } from "node:path";

import { airlockInstalledIn } from "../airlock/state-paths.ts";
import { checkVeraConfigValue, VeraConfigError } from "../config.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";
import { parseAirlockConfig } from "./airlock.ts";
import { collectConfigProblem } from "./diagnostic.ts";
import { safeConfigReason } from "./effective.ts";

export function isAirlockField(field: string | undefined): boolean {
    return field !== undefined && /^airlock(?:\.|\[|$)/.test(field);
}

/** The refusal of the `airlock` entry alone; undefined when it reads, or the file is not a JSON object. */
export function airlockEntryProblem(path: string): VeraConfigError | undefined {
    const file = readConfigObject(path);
    if (file === undefined) return undefined;
    const { problem } = collectConfigProblem(() => parseAirlockConfig(file.airlock));
    if (problem === undefined) return undefined;
    const reason = safeConfigReason(problem.reason);
    return new VeraConfigError(path, `${problem.field}: ${reason}`, problem.field, reason);
}

/** What Airlock would be after moving this config.json away; undefined when the move does not touch it. */
export function airlockAfterRemoval(path: string): "on" | "off" | undefined {
    if (airlockInstalledIn(dirname(path))) return "on";
    return airlockWanted(path) ? "off" : undefined;
}

/** Whether losing the `airlock` entry of this config could move tools out of the VM. */
export function airlockWanted(path: string): boolean {
    if (airlockInstalledIn(dirname(path))) return true;
    const file = readConfigObject(path);
    // A file that cannot be parsed may still have said Airlock on.
    if (file === undefined) return readText(path)?.includes('"airlock"') === true;
    return file.airlock !== undefined && parseAirlockConfig(file.airlock)?.enabled !== false;
}

/** What to say when config.json is about to be written afresh in a home with Airlock installed. */
export function missingConfigNotice(path: string): string | undefined {
    if (existsSync(path) || !airlockInstalledIn(dirname(path))) return undefined;
    return "config.json is missing and Airlock is installed in this home, so Airlock stays on: "
        + "tools run only in its VM.";
}

/** The entry a replacement config.json carries over from the one at `path`. */
export function airlockEntryToKeep(path: string): unknown {
    const entry = readConfigObject(path)?.airlock;
    if (entry !== undefined && parseAirlockConfig(entry) !== undefined) return entry;
    return airlockWanted(path) ? { enabled: true } : undefined;
}

/** What else Vera refuses in this file once the `airlock` entry is left out of the check. */
export function errorBesideAirlock(path: string): VeraConfigError | undefined {
    const file = readConfigObject(path);
    if (file === undefined) return undefined;
    const { airlock: _airlock, ...rest } = file;
    try {
        checkVeraConfigValue(path, rest);
        return undefined;
    } catch (error) {
        if (error instanceof VeraConfigError) return error;
        throw error;
    }
}

function readText(path: string): string | undefined {
    try {
        return readRegularFileTextSync(path);
    } catch {
        return undefined;
    }
}

function readConfigObject(path: string): Record<string, unknown> | undefined {
    try {
        const value = JSON.parse(readText(path) ?? "") as unknown;
        return typeof value === "object" && value !== null && !Array.isArray(value)
            ? value as Record<string, unknown>
            : undefined;
    } catch {
        return undefined;
    }
}
