import { fstatSync } from "node:fs";

import { PARENT_OWNED_HOST_ENV } from "../../src/host/host-environment.ts";
import type { ShutdownSignalWait } from "./process-lifecycle.ts";

// A parent that closes stdin while the host is still starting gets this long before the process exits outright.
const ORPHANED_START_LIMIT_MS = 60_000;

/**
 * Undefined for a normal host. A host told to be parent-owned gets a wait that ends when its parent closes stdin,
 * or dies, SIGKILL included. The setting is removed so nothing this host starts inherits it.
 */
export function claimParent(env: NodeJS.ProcessEnv = process.env): ShutdownSignalWait | undefined {
    const requested = env[PARENT_OWNED_HOST_ENV] === "1";
    delete env[PARENT_OWNED_HOST_ENV];
    if (!requested) return undefined;
    if (!stdinIsAParentsLifeline()) {
        throw new Error("This host was started as parent-owned, but its stdin is not a pipe from a parent.");
    }
    return watchStdinClose();
}

function stdinIsAParentsLifeline(): boolean {
    try {
        const stats = fstatSync(0);
        return stats.isFIFO() || stats.isSocket();
    } catch {
        return false;
    }
}

// Reading starts now, not once the host is up, so a parent that dies during startup is still noticed.
function watchStdinClose(): ShutdownSignalWait {
    let orphaned: ReturnType<typeof setTimeout> | undefined;
    const promise = new Promise<void>((resolve) => {
        const closed = (): void => {
            resolve();
            orphaned ??= setTimeout(() => process.exit(1), ORPHANED_START_LIMIT_MS);
            orphaned.unref();
        };
        // The data listener is what starts the read; without it the end never arrives.
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", () => {});
        process.stdin.on("end", closed);
        process.stdin.on("close", closed);
    });
    return { promise, dispose: () => {} };
}
