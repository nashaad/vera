import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const BUNDLED_ARCHITECTURES: ReadonlySet<string> = new Set(["x64", "arm64"]);

export interface RipgrepLookup {
    readonly platform: NodeJS.Platform;
    readonly arch: string;
    readonly modulesDirectory: string;
    readonly onPath: () => string | null;
    readonly exists: (path: string) => boolean;
}

// src/tools sits beside node_modules in a checkout or release, and inside it
// at node_modules/vera/tools in the SDK copy of a Windows release.
export function veraModulesDirectory(toolsDirectory: string = import.meta.dir): string {
    const parent = resolve(toolsDirectory, "..", "..");
    return basename(parent) === "node_modules" ? parent : join(parent, "node_modules");
}

function processLookup(): RipgrepLookup {
    return {
        platform: process.platform,
        arch: process.arch,
        modulesDirectory: veraModulesDirectory(),
        onPath: () => Bun.which("rg", { PATH: process.env.PATH ?? "" }),
        exists: existsSync,
    };
}

// Outside Windows the answer is always the bare name `rg`; the bundled file is never considered.
export function findRipgrep(lookup: RipgrepLookup = processLookup()): string | null {
    const onPath = lookup.onPath();
    if (lookup.platform !== "win32") {
        return onPath === null ? null : "rg";
    }
    if (onPath !== null) {
        return onPath;
    }
    if (!BUNDLED_ARCHITECTURES.has(lookup.arch)) {
        return null;
    }
    const bundled = join(
        lookup.modulesDirectory,
        "@vscode",
        `ripgrep-win32-${lookup.arch}`,
        "bin",
        "rg.exe",
    );
    return lookup.exists(bundled) ? bundled : null;
}
