import { randomUUID } from "node:crypto";
import {
    closeSync,
    constants,
    fstatSync,
    fsyncSync,
    lstatSync,
    openSync,
    readSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { checkVeraConfigValue, VERA_CONFIG_SCHEMA_VERSION, type VeraConfig } from "../config.ts";
import { fileReadStamp } from "../store/read-cache.ts";
import { DEFAULT_REGULAR_FILE_LIMIT_BYTES } from "../store/regular-file.ts";
import { airlockEntryToKeep } from "./airlock-repair.ts";
import { loadEffectiveVeraConfig } from "./effective.ts";

export interface SetupConfigSelection {
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort?: VeraConfig["reasoning_effort"];
    readonly declaration?: NonNullable<VeraConfig["providers"]>[string];
    readonly endpoint?: string;
}

export function replaceInvalidConfigForSetup(
    path: string,
    expectedStamp: string,
    selection: SetupConfigSelection,
    commit: (replace: () => void) => void = (replace) => replace(),
): string {
    if (fileReadStamp(path) !== expectedStamp || loadEffectiveVeraConfig({ path })?.setupRequired !== true) {
        throw new Error("The home config changed during setup. Review it and try again.");
    }
    const original = readOriginal(path, expectedStamp);
    const airlock = airlockEntryToKeep(path);
    const document = {
        ...(airlock === undefined ? {} : { airlock }),
        schema_version: VERA_CONFIG_SCHEMA_VERSION,
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoning_effort: selection.reasoningEffort }),
        ...(selection.declaration === undefined ? {} : { providers: { [selection.provider]: selection.declaration } }),
        ...(selection.endpoint === undefined ? {} : { provider_endpoints: { [selection.provider]: selection.endpoint } }),
    };
    checkVeraConfigValue(path, document);
    const directory = dirname(path);
    const token = randomUUID();
    const backupPath = join(directory, `${basename(path)}.${token}.bak`);
    const temporaryPath = join(directory, `.config-setup-${token}.tmp`);
    let backupCreated = false;
    try {
        writeExclusive(backupPath, original);
        backupCreated = true;
        writeExclusive(temporaryPath, Buffer.from(`${JSON.stringify(document, null, 2)}\n`));
        if (fileReadStamp(path) !== expectedStamp || !lstatSync(path).isFile()) {
            throw new Error("The home config changed during setup. Review it and try again.");
        }
        commit(() => {
            if (fileReadStamp(path) !== expectedStamp) throw new Error("The home config changed during setup. Review it and try again.");
            renameSync(temporaryPath, path);
        });
        return backupPath;
    } catch (error) {
        if (backupCreated) try { unlinkSync(backupPath); } catch {}
        throw error;
    } finally {
        try { unlinkSync(temporaryPath); } catch {}
    }
}

function readOriginal(path: string, expectedStamp: string): Buffer {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.size > DEFAULT_REGULAR_FILE_LIMIT_BYTES) {
            throw new Error("The home config is not a readable regular file. Repair it before setup.");
        }
        const chunks: Buffer[] = [];
        let total = 0;
        while (true) {
            const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, DEFAULT_REGULAR_FILE_LIMIT_BYTES + 1 - total));
            const count = readSync(fd, chunk, 0, chunk.length, null);
            if (count === 0) break;
            total += count;
            if (total > DEFAULT_REGULAR_FILE_LIMIT_BYTES) throw new Error("The home config is too large. Repair it before setup.");
            chunks.push(chunk.subarray(0, count));
        }
        const after = fstatSync(fd);
        const named = lstatSync(path);
        if (fileReadStamp(path) !== expectedStamp || !named.isFile()
            || info.dev !== after.dev || info.ino !== after.ino || after.dev !== named.dev || after.ino !== named.ino) {
            throw new Error("The home config changed during setup. Review it and try again.");
        }
        return Buffer.concat(chunks, total);
    } finally {
        closeSync(fd);
    }
}

function writeExclusive(path: string, bytes: Buffer): void {
    const fd = openSync(path, "wx", 0o600);
    try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
        closeSync(fd);
    } catch (error) {
        try { closeSync(fd); } catch {}
        try { unlinkSync(path); } catch {}
        throw error;
    }
}
