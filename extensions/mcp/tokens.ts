import { join } from "node:path";

import {
    extensionDataDirectoryIn,
    veraMachineDirectoryIn,
} from "../../src/profile-paths.ts";
import {
    readPrivateJson,
    removeStrayCopies,
    withPrivateAsyncLock,
    withPrivateFileLock,
    writePrivateJson,
} from "../../src/store/private-json.ts";

/** The included extension that owns every MCP server and its tokens. */
export const MCP_EXTENSION_ID = "vera.mcp";

/**
 * The one directory the host's `vera.mcp` extension and the desktop tasks
 * both read. Keeping it here stops the two sides from drifting apart.
 */
export function mcpTokenStoreDirectory(veraHome: string): string {
    return extensionDataDirectoryIn(
        veraMachineDirectoryIn(veraHome),
        MCP_EXTENSION_ID,
    );
}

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

/** How long one refresh request may take while holding the refresh lock. */
export const REFRESH_TIMEOUT_MS = 10_000;
const REFRESH_LOCK_WAIT_MS = REFRESH_TIMEOUT_MS + 2_000;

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

    /** Lets one process at a time spend a server's refresh token. */
    withRefreshLock<T>(server: string, action: () => Promise<T>): Promise<T> {
        return withPrivateAsyncLock(
            `${this.path}.refresh-${encodeURIComponent(server)}`,
            REFRESH_LOCK_WAIT_MS,
            action,
        );
    }

    /**
     * Stores a refreshed token only over the one that was spent, so a sign-out
     * or a new sign-in made meanwhile stands. Returns what is stored after.
     */
    replace(
        server: string,
        spent: StoredToken,
        refreshed: StoredToken,
    ): StoredToken | undefined {
        return this.withLock(() => {
            const all = this.readAll();
            const current = all[server];
            if (current === undefined) return undefined;
            if (current.refreshToken !== spent.refreshToken) return current;
            all[server] = refreshed;
            this.writeAll(all);
            return refreshed;
        });
    }

    /** Removes one server's token; false when there was nothing to remove. */
    delete(server: string): boolean {
        return this.remove(server) !== undefined;
    }

    /** Removes one server's token and returns it, so it can be revoked. */
    remove(server: string): StoredToken | undefined {
        return this.withLock(() => {
            const all = this.readAll();
            const removed = Object.hasOwn(all, server) ? all[server] : undefined;
            if (removed !== undefined) {
                delete all[server];
                this.writeAll(all);
            }
            removeStrayCopies(this.path);
            return removed;
        });
    }

    // Two writers (the host and a task process) read, change and replace the
    // whole file, so the lock covers the read as well as the write.
    private withLock<T>(action: () => T): T {
        return withPrivateFileLock(this.path, action);
    }

    private writeAll(all: Readonly<Record<string, StoredToken>>): void {
        writePrivateJson(this.path, all);
    }

    private readAll(): Record<string, StoredToken> {
        return readPrivateJson<Record<string, StoredToken>>(this.path) ?? {};
    }
}
