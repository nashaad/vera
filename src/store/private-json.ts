import { randomUUID } from "node:crypto";
import {
    chmodSync,
    mkdirSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { withFileLock } from "./managed-directory.ts";

const LOCK_WAIT_MS = 2_000;
const LOCK_POLL_MS = 15;
const BUSY_PREFIX = "Another operation is using ";

/**
 * Serialises read-modify-write on one private JSON file. The host and a
 * desktop task can touch the same file, so the lock covers the whole action.
 */
export function withPrivateFileLock<T>(path: string, action: () => T): T {
    const lockPath = `${path}.lock`;
    const busyMessage = `${BUSY_PREFIX}${path}`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
        try {
            return withFileLock(
                lockPath,
                action,
                (message) => new Error(message),
                busyMessage,
            );
        } catch (error) {
            const busy = error instanceof Error
                && error.message === busyMessage;
            if (!busy || Date.now() >= deadline) throw error;
            Atomics.wait(
                new Int32Array(new SharedArrayBuffer(4)),
                0,
                0,
                LOCK_POLL_MS,
            );
        }
    }
}

/**
 * Reads one JSON object from a file only the current user should see. A
 * corrupt file is moved aside rather than silently replaced by the next write.
 */
export function readPrivateJson<T>(path: string): T | undefined {
    let text: string;
    try {
        text = readFileSync(path, "utf8");
    } catch {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new Error("private JSON file is not an object");
        }
        return parsed as T;
    } catch {
        quarantinePrivateFile(path);
        return undefined;
    }
}

/**
 * Replaces a private JSON file atomically with mode 0600. The directory is
 * made private too; on Windows the profile ACL is the guard instead.
 */
export function writePrivateJson(path: string, value: unknown): void {
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
        chmodSync(directory, 0o700);
    } catch {
        // Windows does not apply POSIX modes.
    }
    const temporary = join(
        directory,
        `.${basename(path)}.${randomUUID()}.tmp`,
    );
    try {
        writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
            encoding: "utf8",
            flag: "wx",
            mode: 0o600,
        });
        renameSync(temporary, path);
    } catch (error) {
        try {
            unlinkSync(temporary);
        } catch {
            // The temporary file is already gone.
        }
        throw error;
    }
}

// Kept aside rather than silently overwritten by the next write.
export function quarantinePrivateFile(path: string): void {
    try {
        renameSync(
            path,
            `${path}.corrupt-${
                new Date().toISOString().replaceAll(":", "-")
            }`,
        );
    } catch {
        // If it cannot be moved, the next write replaces it.
    }
}
