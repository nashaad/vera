import { accessSync, constants, existsSync } from "node:fs";

import { launcherPath } from "../../../src/release/layout.ts";

export interface BootCommand {
    readonly command: string;
    readonly args: readonly string[];
    readonly label: string;
}

export interface MissingBootCommand {
    readonly message: string;
    readonly checked: readonly string[];
}

export type BootCommandResolution =
    | { readonly command: BootCommand }
    | { readonly missing: MissingBootCommand };

function devCliEntry(env: NodeJS.ProcessEnv): string | undefined {
    const entry = env.VERA_DESKTOP_DEV_CLI?.trim();
    return entry !== undefined && entry.length > 0 ? entry : undefined;
}

export function bootsFromSource(env: NodeJS.ProcessEnv = process.env): boolean {
    return devCliEntry(env) !== undefined;
}

export function resolveBootCommand(
    env: NodeJS.ProcessEnv = process.env,
): BootCommandResolution {
    return resolveVeraCommand(["boot", "--json"], env);
}

// The Vera CLI this window runs, with the given arguments: the source entry in development, else the installed launcher.
export function resolveVeraCommand(
    args: readonly string[],
    env: NodeJS.ProcessEnv = process.env,
): BootCommandResolution {
    const devEntry = devCliEntry(env);
    if (devEntry !== undefined) {
        if (!existsSync(devEntry)) {
            return {
                missing: {
                    message: "The development Vera CLI was not found.",
                    checked: [devEntry],
                },
            };
        }
        const bun = env.VERA_DESKTOP_BUN?.trim();
        return {
            command: {
                command: bun !== undefined && bun.length > 0 ? bun : "bun",
                args: [devEntry, ...args],
                label: devEntry,
            },
        };
    }

    const launcher = launcherPath();
    if (isExecutable(launcher)) {
        return {
            command: {
                command: launcher,
                args,
                label: launcher,
            },
        };
    }
    return {
        missing: {
            message: "Vera is not installed. Install Vera, then choose Reconnect.",
            checked: [launcher],
        },
    };
}

function isExecutable(path: string): boolean {
    try {
        accessSync(path, constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

// The command that runs `vera update`: VERA_DESKTOP_UPDATE_COMMAND when set, else the installed launcher the boot uses.
// A window started from source has no installed launcher, so it has none.
export function resolveUpdateCommand(env: NodeJS.ProcessEnv = process.env, launcher: string = launcherPath()): string | undefined {
    const named = env.VERA_DESKTOP_UPDATE_COMMAND?.trim();
    if (named !== undefined && named.length > 0) return isExecutable(named) ? named : undefined;
    if (bootsFromSource(env)) return undefined;
    return isExecutable(launcher) ? launcher : undefined;
}
