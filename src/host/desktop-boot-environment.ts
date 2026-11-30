import { existsSync } from "node:fs";

import { hostEnvironmentPath } from "./host-environment.ts";
import { createHostLogger, defaultHostLogPath } from "./host-log.ts";
import { loginShellEnvironment } from "./login-shell-path.ts";

const BARE_PATHS = new Set(["/usr/bin", "/bin", "/usr/sbin", "/sbin", "/usr/local/bin"]);

export function needsLoginShellPath(home: string, requester: string, source: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
    if (requester !== "desktop" || platform === "win32") return false;
    if (existsSync(hostEnvironmentPath(home))) return false;
    return !source.PATH || source.PATH.split(":").every((part) => BARE_PATHS.has(part));
}

export function createDesktopBootSource(
    probe: typeof loginShellEnvironment = loginShellEnvironment,
    platform: NodeJS.Platform = process.platform,
): (home: string, requester: string, source: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv | undefined> {
    let result: Promise<NodeJS.ProcessEnv> | undefined;
    return async (home, requester, source) => {
        if (!needsLoginShellPath(home, requester, source, platform)) return undefined;
        if (result === undefined) {
            const log = createHostLogger({ path: defaultHostLogPath(home) });
            result = probe(source, {
                home,
                log: (message) => { log({ type: "login_shell_environment_fallback", level: "warn", message }); },
            });
        }
        return result;
    };
}
