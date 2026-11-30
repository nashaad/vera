import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
    childReleaseRoot,
    RELEASE_SESSION_WORKER_NAME,
    releaseBinaryPath,
} from "../../release/layout.ts";

import { windowsReleaseLaunch } from "../../release/wrappers.ts";

export function sessionWorkerSpawnSpec(
    releaseRoot: string | undefined = childReleaseRoot(),
    platform: NodeJS.Platform = process.platform,
    warn?: (message: string) => void,
): { readonly command: string; readonly args: readonly string[] } {
    if (releaseRoot !== undefined) {
        if (platform === "win32") {
            const entry = fileURLToPath(new URL("../../../clients/host/session-worker.ts", import.meta.url));
            const spec = windowsReleaseLaunch(releaseRoot, "sessionWorker", [], entry, { warn });
            return { command: spec.executable, args: spec.args };
        }
        const packed = releaseBinaryPath(RELEASE_SESSION_WORKER_NAME, releaseRoot);
        if (existsSync(packed)) return { command: packed, args: [] };
    }
    return { command: process.execPath, args: [fileURLToPath(new URL("../../../clients/host/session-worker.ts", import.meta.url))] };
}
