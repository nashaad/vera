import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runtimePath } from "./release/runtime-path.ts";

export function sidecarGuardRelativePath(platform: string, arch: string): string {
    const executable = platform === "win32" ? "vera-sidecar-guard.exe" : "vera-sidecar-guard";
    return `go/bin/${platform}-${arch}/${executable}`;
}

/** The guard built for this platform, from the checkout or the packed release. */
export function sidecarGuardPath(): string {
    const relative = sidecarGuardRelativePath(process.platform, process.arch);
    const checkoutRoot = fileURLToPath(new URL("../", import.meta.url));
    return runtimePath(resolve(checkoutRoot, relative), relative);
}
