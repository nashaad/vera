// Reads the `airlock` entry on its own, so no repair drops it without the person saying so.
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { airlockInstalledIn } from "../airlock/state-paths.ts";
import { checkVeraConfigValue, VeraConfigError } from "../config.ts";
import { fileReadStamp } from "../store/read-cache.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";
import { airlockFlagSet, parseAirlockConfig, parseAirlockSetting, withAirlockFlagListed } from "./airlock.ts";
import { collectConfigProblem, isPlainObject } from "./diagnostic.ts";
import { safeConfigReason } from "./effective.ts";

export function isAirlockField(field: string | undefined): boolean {
    return field !== undefined && /^airlock(?:\.|\[|$)/.test(field);
}

/** The refusal of the `airlock` entry alone; undefined when it reads, or the file is not a JSON object. */
export function airlockEntryProblem(path: string): VeraConfigError | undefined {
    const file = readConfigObject(path);
    if (file === undefined) return undefined;
    const { problem } = collectConfigProblem(() => parseAirlockSetting(file));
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
    if (file === undefined) return /"airlock"\s*:\s*\{/.test(readText(path) ?? "");
    return file.airlock !== undefined && parseAirlockConfig(file.airlock)?.enabled !== false;
}

/** What to say when config.json is about to be written afresh in a home with Airlock installed. */
export function missingConfigNotice(path: string): string | undefined {
    if (existsSync(path) || !airlockInstalledIn(dirname(path))) return undefined;
    return "config.json is missing and Airlock is installed in this home, so Airlock stays on: "
        + "tools run only in its VM.";
}

export function airlockFlagIn(path: string): boolean {
    return airlockFlagSet(readConfigObject(path)?.experimental);
}

/** Lists the flag in config.json so opting in is one word to change; false when it is not listed. */
export function listAirlockFlag(path: string): boolean {
    try {
        // Renaming over a link would replace it with a plain file.
        if (!lstatSync(path).isFile()) return false;
        const stamp = fileReadStamp(path);
        const file = readConfigObject(path);
        if (file === undefined) return false;
        const listed = withAirlockFlagListed(file);
        if (listed === file) return isPlainObject(file.experimental);
        replaceIfUnchanged(path, stamp, listed);
        return true;
    } catch {
        return false;
    }
}

function replaceIfUnchanged(path: string, stamp: string | undefined, config: object): void {
    const temporaryPath = join(dirname(path), `.config-${randomUUID()}.tmp`);
    try {
        writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx", mode: 0o600 });
        if (fileReadStamp(path) !== stamp) throw new Error("config.json changed while it was being written.");
        renameSync(temporaryPath, path);
    } finally {
        rmSync(temporaryPath, { force: true });
    }
}

/** The Airlock settings a replacement config.json carries over from the one at `path`. */
export function airlockSettingsToKeep(
    path: string,
): { readonly airlock?: unknown; readonly experimental: { readonly airlock: boolean } } {
    const airlock = airlockEntryToKeep(path);
    // Installing needs the flag, so only an installed home may have it filled in, never over a `false`.
    const flagged = airlockFlagIn(path) || (airlockInstalledIn(dirname(path)) && !airlockFlagRefused(path));
    return {
        experimental: { airlock: flagged },
        ...(airlock === undefined ? {} : { airlock }),
    };
}

function airlockFlagRefused(path: string): boolean {
    const experimental = readConfigObject(path)?.experimental;
    return isPlainObject(experimental) && experimental.airlock === false;
}

function airlockEntryToKeep(path: string): unknown {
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
