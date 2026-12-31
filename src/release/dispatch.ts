import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { dirname, join } from "node:path";

import { selectedVeraHome } from "../profile-paths.ts";
import { backgroundWindowsSpawnOptions } from "../windows-background-spawn.ts";
import { existingWindowsPipeName } from "../host/windows-pipe.ts";
import {
    createHostLockfile,
    HostBuildMismatchError,
    HostLockUnreadableError,
    readVerifiedHostLock,
    type HostLockfile,
    type VerifiedHostLock,
} from "../host/lockfile.ts";
import {
    defaultInstallPrefix,
    RELEASE_CLI_NAME,
    releaseDirectory,
    runningInstallPrefix,
} from "./layout.ts";
import { thisProcessBuildId } from "./stamp.ts";
import { windowsReleaseSpawnSpec } from "./wrappers.ts";

import { RetainedReleaseMissingError } from "./dispatch-error.ts";

export { RetainedReleaseMissingError } from "./dispatch-error.ts";

export const RETAINED_DISPATCH_ENV = "VERA_RETAINED_DISPATCH";

export interface DispatchOptions {
    readonly prefix?: string;
    readonly argv?: readonly string[];
    readonly env?: NodeJS.ProcessEnv;
    readonly clientBuildId?: string;
    readonly inspectHost?: () => Promise<string | undefined>;
    readonly lockfile?: HostLockfile;
    readonly onHost?: (host: VerifiedHostLock | undefined) => void;
    readonly exec?: (
        clientPath: string,
        argv: readonly string[],
        env: NodeJS.ProcessEnv,
    ) => Promise<number>;
}

export async function dispatchToHostRelease(
    options: DispatchOptions = {},
): Promise<number | undefined> {
    return resolve(options, false);
}

async function resolve(
    options: DispatchOptions,
    retried: boolean,
): Promise<number | undefined> {
    const env = options.env ?? process.env;
    const prefix = options.prefix ?? runningInstallPrefix() ?? defaultInstallPrefix();
    const clientBuildId = options.clientBuildId ?? thisProcessBuildId();
    const inspect = options.inspectHost ?? (async () => {
        const host = await inspectLiveHost(process.platform, selectedVeraHome(), options.lockfile);
        options.onHost?.(host);
        return host?.record.build_id;
    });
    const exec = options.exec ?? execRetainedClient;
    const argv = options.argv ?? process.argv.slice(2);

    const hostBuildId = await inspect();
    if (hostBuildId === undefined || hostBuildId === clientBuildId) {
        return undefined;
    }

    const alreadyDispatched = env[RETAINED_DISPATCH_ENV] !== undefined;
    const clientPath = retainedClientPath(hostBuildId, prefix);

    if (alreadyDispatched) {
        if (!retried) {
            return resolve(options, true);
        }
        if (clientPath === undefined) {
            throw new RetainedReleaseMissingError(
                clientBuildId,
                hostBuildId,
                releaseDirectory(hostBuildId, prefix),
            );
        }
        throw new HostBuildMismatchError(clientBuildId, hostBuildId);
    }

    if (clientPath === undefined) {
        throw new RetainedReleaseMissingError(
            clientBuildId,
            hostBuildId,
            releaseDirectory(hostBuildId, prefix),
        );
    }

    if (!retried) {
        const again = await inspect();
        if (again !== hostBuildId) {
            return resolve(options, true);
        }
    }

    const childEnv = { ...env, [RETAINED_DISPATCH_ENV]: "1" };
    return exec(clientPath, argv, childEnv);
}

export function retainedClientPath(
    buildId: string,
    prefix = defaultInstallPrefix(),
    platform: NodeJS.Platform = process.platform,
): string | undefined {
    if (platform === "win32") {
        const root = releaseDirectory(buildId, prefix);
        try {
            accessSync(join(root, "bun.exe"), constants.F_OK);
            accessSync(join(root, "clients", "cli", "main.ts"), constants.F_OK);
            return join(root, "bun.exe");
        } catch {
            return undefined;
        }
    }
    const path = join(releaseDirectory(buildId, prefix), RELEASE_CLI_NAME);
    try {
        accessSync(path, constants.X_OK);
        return path;
    } catch {
        return undefined;
    }
}

// A damaged lock names no build, so nothing is dispatched. It must not throw
// here: this runs before 'vera host stop' and 'vera doctor', which handle the lock.
export async function inspectLiveHostBuild(platform: NodeJS.Platform = process.platform, home = selectedVeraHome()): Promise<string | undefined> {
    return (await inspectLiveHost(platform, home))?.record.build_id;
}

async function inspectLiveHost(platform: NodeJS.Platform, home: string, lockfile?: HostLockfile): Promise<VerifiedHostLock | undefined> {
    if (platform === "win32" && existingWindowsPipeName(home, "host") === undefined) return undefined;
    try {
        return await readVerifiedHostLock(lockfile ?? createHostLockfile());
    } catch (error) {
        if (error instanceof HostLockUnreadableError) return undefined;
        throw error;
    }
}

async function execRetainedClient(
    clientPath: string,
    argv: readonly string[],
    env: NodeJS.ProcessEnv,
): Promise<number> {
    if (process.platform === "win32") {
        const client = windowsReleaseSpawnSpec(dirname(clientPath), "cli", argv);
        return await waitForClient(spawn(client.executable, client.args, {
            stdio: "inherit",
            env,
            ...backgroundWindowsSpawnOptions(),
        }));
    }
    const child = spawn(clientPath, [...argv], {
        stdio: "inherit",
        env,
    });
    return await waitForClient(child);
}

async function waitForClient(child: ReturnType<typeof spawn>): Promise<number> {
    return await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => {
            resolve(signal !== null ? 1 : code ?? 0);
        });
    });
}
