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

import { withFileLock } from "../../src/store/managed-directory.ts";

export interface StoredToken {
    readonly accessToken: string;
    readonly refreshToken?: string;
    readonly expiresAt?: number;
    readonly tokenEndpoint: string;
    readonly clientId: string;
    readonly resource: string;
    /** The MCP endpoint, kept so a status check can reach it without a config lookup. */
    readonly serverUrl?: string;
    /** Set when the server publishes a token revocation URL. */
    readonly revokeUrl?: string;
}

const TOKENS_FILE = "tokens.json";
const LOCK_WAIT_MS = 2_000;
const LOCK_POLL_MS = 15;

/**
 * One JSON file per Vera home, mode 0600, replaced atomically. A corrupt file
 * is moved aside instead of being emptied, so one bad write cannot drop every
 * server's token.
 */
export class TokenStore {
    private readonly path: string;

    constructor(storageDirectory: string) {
        this.path = join(storageDirectory, TOKENS_FILE);
    }

    read(server: string): StoredToken | undefined {
        return this.readAll()[server];
    }

    write(server: string, token: StoredToken): void {
        this.withLock(() => {
            const all = this.readAll();
            all[server] = token;
            this.writeAll(all);
        });
    }

    /** Removes one server's token; false when there was nothing to remove. */
    delete(server: string): boolean {
        return this.withLock(() => {
            const all = this.readAll();
            if (!Object.hasOwn(all, server)) return false;
            delete all[server];
            this.writeAll(all);
            return true;
        });
    }

    // Two writers (the host and a task process) read, change and replace the
    // whole file, so the lock covers the read as well as the write.
    private withLock<T>(action: () => T): T {
        const lockPath = `${this.path}.lock`;
        const deadline = Date.now() + LOCK_WAIT_MS;
        for (;;) {
            try {
                return withFileLock(
                    lockPath,
                    action,
                    (message) => new Error(message),
                );
            } catch (error) {
                const busy = error instanceof Error
                    && error.message.startsWith("Another operation is using");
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

    private writeAll(all: Readonly<Record<string, StoredToken>>): void {
        const directory = dirname(this.path);
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        try {
            // A directory made by an earlier version keeps its mode; the token
            // file inside it must not be group or world readable.
            chmodSync(directory, 0o700);
        } catch {
            // Windows does not apply POSIX modes; the profile ACL is the guard.
        }
        const temporary = join(
            directory,
            `.${basename(this.path)}.${randomUUID()}.tmp`,
        );
        try {
            writeFileSync(temporary, `${JSON.stringify(all, null, 2)}\n`, {
                encoding: "utf8",
                flag: "wx",
                mode: 0o600,
            });
            renameSync(temporary, this.path);
        } catch (error) {
            try {
                unlinkSync(temporary);
            } catch {
                // The temporary file is already gone.
            }
            throw error;
        }
    }

    private readAll(): Record<string, StoredToken> {
        let text: string;
        try {
            text = readFileSync(this.path, "utf8");
        } catch {
            return {};
        }
        try {
            const parsed: unknown = JSON.parse(text);
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                throw new Error("token store is not an object");
            }
            return parsed as Record<string, StoredToken>;
        } catch {
            this.quarantine();
            return {};
        }
    }

    // Kept aside rather than silently overwritten by the next write.
    private quarantine(): void {
        try {
            renameSync(
                this.path,
                `${this.path}.corrupt-${
                    new Date().toISOString().replaceAll(":", "-")
                }`,
            );
        } catch {
            // If it cannot be moved, the next write replaces it.
        }
    }
}
