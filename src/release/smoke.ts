import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { RELEASE_CLI_NAME } from "./layout.ts";

const SMOKE_TIMEOUT_MS = 20_000;

// Runs the release's own launcher with --version before it is made current. Returns the reason it failed, or undefined.
// Windows has its own launcher layout and is not checked here yet.
export function smokeCheckRelease(releaseRoot: string, platform: NodeJS.Platform = process.platform): string | undefined {
    if (platform === "win32") return undefined;
    const launcher = join(releaseRoot, RELEASE_CLI_NAME);
    const result = spawnSync(launcher, ["--version"], {
        encoding: "utf8",
        timeout: SMOKE_TIMEOUT_MS,
    });
    if (result.error !== undefined) return result.error.message;
    if (result.signal !== null) return `stopped by ${result.signal}`;
    if (result.status !== 0) {
        const detail = (result.stderr ?? "").trim().split("\n").slice(-1)[0] ?? "";
        return detail.length > 0 ? `exit ${result.status}: ${detail}` : `exit ${result.status}`;
    }
    return undefined;
}
