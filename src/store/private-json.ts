import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
    chmodSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";

import { takeFileLock, withFileLock } from "./managed-directory.ts";

const LOCK_WAIT_MS = 2_000;
const LOCK_POLL_MS = 15;
const BUSY_PREFIX = "Another operation is using ";
const restrictedDirectories = new Set<string>();
const heldLocks = new Set<string>();

/**
 * Serialises read-modify-write on one private JSON file. The host and a
 * desktop task can touch the same file, so the lock covers the whole action.
 */
export function withPrivateFileLock<T>(path: string, action: () => T): T {
    if (heldLocks.has(path)) return action();
    const lockPath = `${path}.lock`;
    const busyMessage = `${BUSY_PREFIX}${path}`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
        try {
            return withFileLock(
                lockPath,
                () => markedHeld(path, action),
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

function markedHeld<T>(path: string, action: () => T): T {
    heldLocks.add(path);
    try {
        return action();
    } finally {
        heldLocks.delete(path);
    }
}

/**
 * Holds a lock across asynchronous work without blocking the thread while
 * waiting for it. A lock left by a process that died is taken over; a live
 * holder is waited on for `waitMs`, so it must bound its own work below that.
 */
export async function withPrivateAsyncLock<T>(
    path: string,
    waitMs: number,
    action: () => Promise<T>,
): Promise<T> {
    const release = await takePrivateLock(path, waitMs);
    try {
        return await action();
    } finally {
        release();
    }
}

async function takePrivateLock(path: string, waitMs: number): Promise<() => void> {
    const busyMessage = `${BUSY_PREFIX}${path}`;
    const deadline = Date.now() + waitMs;
    for (;;) {
        try {
            return takeFileLock(
                `${path}.lock`,
                (message) => new Error(message),
                busyMessage,
            );
        } catch (error) {
            const busy = error instanceof Error
                && error.message === busyMessage;
            if (!busy || Date.now() >= deadline) throw error;
            await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
        }
    }
}

/**
 * Reads one JSON object from a file only the current user should see. A
 * corrupt file is moved aside and replaced by the last valid copy, so one bad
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
    return withPrivateFileLock(path, () => restoreFromBackup(path)) as T | undefined;
}

function restoreFromBackup(path: string): Record<string, unknown> | undefined {
    // Another process may have repaired the file before the lock was free.
    const current = readJsonObjectFile(path);
    if (current !== undefined) return current;
    quarantinePrivateFile(path);
    const backup = readJsonObjectFile(backupPath(path));
    if (backup !== undefined) writePrivateJsonFile(path, backup);
    return backup;
}

function readJsonObjectFile(path: string): Record<string, unknown> | undefined {
    try {
        return parsePrivateJson(readFileSync(path, "utf8"));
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
        // An old backup may hold what this write removed.
        rmSync(backupPath(path), { force: true });
    }
}

/** Removes a private JSON file and every copy of it. */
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
    removeStrayCopies(path);
    return removed;
}

/**
 * Removes quarantined and half-written copies, which may hold values since
 * deleted from the file. Call under the file's lock.
 */
export function removeStrayCopies(path: string): void {
    const directory = dirname(path);
    const name = basename(path);
    let entries: string[];
    try {
        entries = readdirSync(directory);
    } catch {
        return;
    }
    for (const entry of entries) {
        const stray = entry.startsWith(`${name}.corrupt-`)
            || (entry.startsWith(`.${name}.`) && entry.endsWith(".tmp"));
        if (stray) rmSync(join(directory, entry), { force: true });
    }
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
