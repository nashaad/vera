import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
    chmodSync,
    mkdirSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";

import { withFileLock } from "./managed-directory.ts";

const LOCK_WAIT_MS = 2_000;
const LOCK_POLL_MS = 15;
const BUSY_PREFIX = "Another operation is using ";
const restrictedDirectories = new Set<string>();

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
 * corrupt file is moved aside; the last valid copy is read instead so one bad
 * write does not drop every stored token.
 */
export function readPrivateJson<T>(path: string): T | undefined {
    let text: string;
    try {
        text = readFileSync(path, "utf8");
    } catch {
        return undefined;
    }
    const parsed = parsePrivateJson(text);
    if (parsed !== undefined) {
        restrictWindowsFile(path);
        return parsed as T;
    }
    quarantinePrivateFile(path);
    try {
        const backup = parsePrivateJson(
            readFileSync(backupPath(path), "utf8"),
        );
        return backup as T | undefined;
    } catch {
        return undefined;
    }
}

/**
 * Replaces a private JSON file atomically with mode 0600. The directory is
 * made private too; on Windows a best-effort ACL grants only the current
 * user. The same value is written beside it as `.bak` for corruption
 * recovery. Same-user processes can still read either file, as on POSIX.
 */
export function writePrivateJson(path: string, value: unknown): void {
    writePrivateJsonFile(path, value);
    try {
        writePrivateJsonFile(backupPath(path), value);
    } catch {
        // The primary file is written; a backup failure must not fail the save.
    }
}

/** Removes a private JSON file and its backup copy. */
export function deletePrivateJson(path: string): boolean {
    let removed = false;
    for (const file of [path, backupPath(path)]) {
        try {
            unlinkSync(file);
            removed = true;
        } catch {
            // The file is already gone.
        }
    }
    return removed;
}

function backupPath(path: string): string {
    return `${path}.bak`;
}

function parsePrivateJson(text: string): Record<string, unknown> | undefined {
    try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return undefined;
        }
        return parsed as Record<string, unknown>;
    } catch {
        return undefined;
    }
}

function writePrivateJsonFile(path: string, value: unknown): void {
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
        // A directory made by an earlier version keeps its mode; the file
        // inside it must not be group or world readable.
        chmodSync(directory, 0o700);
    } catch {
        // Windows uses the ACL below instead.
    }
    restrictWindowsDirectory(directory);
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
        restrictWindowsFile(path);
    } catch (error) {
        try {
            unlinkSync(temporary);
        } catch {
            // The temporary file is already gone.
        }
        throw error;
    }
}

function privateWindowsAccount(): string | undefined {
    if (process.platform !== "win32") return undefined;
    const username = userInfo().username;
    if (username.length === 0) return undefined;
    const domain = process.env.USERDOMAIN;
    return domain !== undefined && domain.length > 0
        ? `${domain}\\${username}`
        : username;
}

function restrictWindowsDirectory(directory: string): void {
    if (restrictedDirectories.has(directory)) return;
    if (runIcacls(directory, true)) restrictedDirectories.add(directory);
}

function restrictWindowsFile(path: string): void {
    runIcacls(path, false);
}

function runIcacls(path: string, directory: boolean): boolean {
    const account = privateWindowsAccount();
    if (account === undefined) return false;
    const grant = directory ? `${account}:(OI)(CI)F` : `${account}:F`;
    try {
        const result = spawnSync(
            "icacls",
            [path, "/inheritance:r", "/grant:r", grant],
            { windowsHide: true, stdio: "ignore" },
        );
        return result.status === 0;
    } catch {
        return false;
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
