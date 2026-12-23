export const INSTALL_SOURCE_LIMIT = 16;

export interface HeldInstall {
    readonly source: string;
    /** Set only when the preview was opened from a catalog id. */
    readonly catalog?: string;
}

export interface InstallSources {
    add(token: string, install: HeldInstall): void;
    /** Returns the held install for an unexpired token and forgets the token either way. */
    take(token: string): HeldInstall | undefined;
}

interface HeldEntry {
    readonly install: HeldInstall;
    readonly expiresAt: number;
}

/**
 * Folder sources held for install sheets that are open. Expired entries are
 * dropped when a new one is added, and the oldest entry goes once the map
 * holds more than `limit`.
 */
export function createInstallSources(options: {
    readonly ttlMs: number;
    readonly limit?: number;
    readonly now?: () => number;
}): InstallSources {
    const limit = options.limit ?? INSTALL_SOURCE_LIMIT;
    const now = options.now ?? Date.now;
    const held = new Map<string, HeldEntry>();

    function dropExpired(at: number): void {
        for (const [token, entry] of held) {
            if (entry.expiresAt <= at) held.delete(token);
        }
    }

    function dropOldest(): void {
        for (const token of held.keys()) {
            held.delete(token);
            return;
        }
    }

    return {
        add(token, install) {
            const at = now();
            dropExpired(at);
            held.set(token, { install, expiresAt: at + options.ttlMs });
            while (held.size > limit) dropOldest();
        },
        take(token) {
            const entry = held.get(token);
            held.delete(token);
            if (entry === undefined || entry.expiresAt <= now()) return undefined;
            return entry.install;
        },
    };
}
