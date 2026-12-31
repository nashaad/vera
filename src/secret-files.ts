// Which files hold a Vera home's secrets. Kept small: configuration loading imports it.
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { defaultVeraHomeDirectory, extensionDataDirectoryIn, selectedVeraHome, veraMachineDirectoryIn, veraRuntimeDirectoryIn } from "./profile-paths.ts";

// Returns the refusal for a file tool, or undefined to allow the path.
// `path` must already have its symlinks resolved.
export function secretFileRefusal(path: string, requestedPath: string): string | undefined {
    if (!isSecretFile(path)) return undefined;
    const reason = `Refused: ${requestedPath} holds a Vera home's secrets, which tools do not read or change.`;
    const name = basename(path).toLowerCase();
    if (name !== "env") {
        return name.startsWith("tokens.json")
            ? `${reason} The user signs in to an MCP server with /mcp-login.`
            : `${reason} Sign in with vera login to change credentials.`;
    }
    return `${reason} To add a line, append it with a shell command that prints nothing, `
        + `for example: printf 'NAME=%s\\n' "$NAME" >> '${path}'`;
}

export function knownHomes(): string[] {
    return [selectedVeraHome(), defaultVeraHomeDirectory()];
}

// Written by the vera.mcp extension.
export function mcpLoginsPathIn(machine: string): string {
    return join(extensionDataDirectoryIn(machine, "vera.mcp"), "tokens.json");
}

function knownSecretFiles(): string[] {
    return knownHomes().flatMap((home) => {
        const machine = veraMachineDirectoryIn(home);
        return [join(machine, "env"), join(machine, "auth.json"), mcpLoginsPathIn(machine)];
    });
}

// The Vera homes and secret files that no sandbox may share with its guest.
export function veraSecretPaths(): string[] {
    return [...new Set([...knownHomes(), ...knownSecretFiles()].map((path) => resolve(path)))];
}

function isSecretFile(path: string): boolean {
    // By identity, so a secret file that is itself a link, or a hard link to one, is caught.
    if (knownSecretFiles().some((file) => sameFile(file, path))) return true;

    const name = basename(path).toLowerCase();
    if (name.startsWith("tokens.json") && basename(dirname(path)).toLowerCase() === "vera.mcp") return true;
    const isSecretName = name === "env" || name === "auth.json" || name.startsWith("auth.json.");
    if (!isSecretName || basename(dirname(path)).toLowerCase() !== "machine") return false;
    const home = dirname(dirname(path));
    return basename(home).toLowerCase().startsWith(".vera")
        || knownHomes().some((known) => resolvedPath(known).toLowerCase() === home.toLowerCase())
        || existsSync(veraRuntimeDirectoryIn(home))
        || existsSync(join(veraMachineDirectoryIn(home), "auth.json"));
}

function sameFile(left: string, right: string): boolean {
    try {
        const first = statSync(left);
        const second = statSync(right);
        return first.ino === second.ino && first.dev === second.dev;
    } catch {
        return false;
    }
}

export function resolvedPath(path: string): string {
    try {
        return realpathSync(path);
    } catch {
        return resolve(path);
    }
}
