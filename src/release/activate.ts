import {
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmdirSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import {
    currentReleaseBuildId,
    currentSymlinkPath,
    defaultInstallPrefix,
    launcherPath,
    RELEASE_CLI_NAME,
    releaseDirectory,
    rollbackSymlinkPath,
    veraShareRoot,
} from "./layout.ts";
import { exitAt } from "./exit-at.ts";
import { retryWindowsFileOperation } from "./windows-retry.ts";
import { readStampedRelease } from "./stamp.ts";
import { gcReleases, type GcOptions } from "./gc.ts";

export function recoverCurrentJunction(
    prefix = defaultInstallPrefix(),
    platform: string = process.platform,
): void {
    if (platform !== "win32") return;
    const current = currentSymlinkPath(prefix);
    const backup = join(veraShareRoot(prefix), ".current.previous");
    if (!existsSync(current) && existsSync(backup)) {
        retryWindowsFileOperation(() => renameSync(backup, current), "win32");
    }
}

export function activateRelease(
    releaseRoot: string,
    prefix = defaultInstallPrefix(),
    gcOptions: GcOptions = {},
): void {
    const manifest = readStampedRelease(releaseRoot);
    const expected = releaseDirectory(manifest.build_id, prefix);
    if (realpathSync(releaseRoot) !== realpathSync(expected)) {
        throw new Error(
            `Release ${manifest.build_id} must live at ${expected}`,
        );
    }
    const share = veraShareRoot(prefix);
    mkdirSync(share, { recursive: true, mode: 0o755 });
    recoverCurrentJunction(prefix);
    const previous = currentReleaseBuildId(prefix);
    exitAt("activate:start");
    if (previous !== undefined && previous !== manifest.build_id) {
        writeRelativeReleaseLink(rollbackSymlinkPath(prefix), previous, share);
    }
    exitAt("activate:rollback-linked");
    writeRelativeReleaseLink(currentSymlinkPath(prefix), manifest.build_id, share);
    exitAt("activate:current-linked");
    writeLauncher(prefix);
    exitAt("activate:launcher-written");
    try {
        gcReleases(prefix, { ...gcOptions, onHeld: (reason) => console.error(`Release GC: ${reason}`) });
    } catch (error) {
        console.error(`Release GC: ${String(error)}`);
    }
}

// Points the rollback pin at a retained release without touching current.
export function repointRollbackLink(buildId: string, prefix = defaultInstallPrefix()): void {
    writeRelativeReleaseLink(rollbackSymlinkPath(prefix), buildId, veraShareRoot(prefix));
}

// The build that last started and passed its launcher check. `vera reset` and the launcher's fallback use it.
export function knownGoodSymlinkPath(prefix = defaultInstallPrefix()): string {
    return join(veraShareRoot(prefix), "known-good");
}

export function repointKnownGoodLink(buildId: string, prefix = defaultInstallPrefix()): void {
    writeRelativeReleaseLink(knownGoodSymlinkPath(prefix), buildId, veraShareRoot(prefix));
}

function writeRelativeReleaseLink(
    path: string,
    buildId: string,
    share: string,
    platform: NodeJS.Platform = process.platform,
): void {
    if (platform === "win32") {
        writeWindowsReleaseLink(path, buildId, share);
        return;
    }
    const temporary = join(share, `.${basename(path)}.${process.pid}`);
    try {
        unlinkSync(temporary);
    } catch {
    }
    symlinkSync(join("releases", buildId), temporary);
    renameSync(temporary, path);
}

export function writeWindowsReleaseLink(
    path: string,
    buildId: string,
    share: string,
    operations: WindowsJunctionOperations = windowsJunctionOperations,
): void {
    const temporary = join(share, `.${basename(path)}.${process.pid}`);
    const backup = join(share, `.${basename(path)}.previous`);
    const remove = (name: string): void => {
        try { retryWindowsFileOperation(() => operations.remove(name), "win32"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    };
    remove(temporary);
    operations.symlink(resolve(share, "releases", buildId), temporary, "junction");
    let moved = false;
    try {
        if (operations.exists(path)) {
            remove(backup);
            retryWindowsFileOperation(() => operations.rename(path, backup), "win32");
            moved = true;
        }
        retryWindowsFileOperation(() => operations.rename(temporary, path), "win32");
    } catch (error) {
        if (moved) {
            try { retryWindowsFileOperation(() => operations.rename(backup, path), "win32"); } catch { }
        }
        throw error;
    } finally {
        remove(temporary);
    }
}

export interface WindowsJunctionOperations {
    readonly exists: typeof existsSync;
    readonly symlink: typeof symlinkSync;
    readonly rename: typeof renameSync;
    readonly remove: typeof rmdirSync;
}

const windowsJunctionOperations: WindowsJunctionOperations = {
    exists: existsSync,
    symlink: symlinkSync,
    rename: renameSync,
    remove: rmdirSync,
};

export function windowsLauncherText(): string {
    return '@echo off\r\n'
        + 'setlocal DisableDelayedExpansion\r\n'
        + 'set "release=%~dp0..\\share\\vera\\current"\r\n'
        + 'if not exist "%release%\\bun.exe" set "release=%~dp0..\\share\\vera\\.current.previous"\r\n'
        + 'if not exist "%release%\\bun.exe" (\r\n'
        + '  echo vera: no activated release. Pack this tree first with bun run pack:release. 1>&2\r\n'
        + '  exit /b 1\r\n'
        + ')\r\n'
        + '"%release%\\bun.exe" "%release%\\clients\\cli\\main.ts" %* & call exit /b %%errorlevel%%\r\n';
}

export function writeWindowsLauncher(prefix: string): void {
    const path = launcherPath(prefix, "win32");
    const bytes = Buffer.from(windowsLauncherText(), "utf8");
    try {
        if (readFileSync(path).equals(bytes)) return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
}

// Full reset, in shell so it runs even when no build can start. It stops hosts with whichever build can run, moves the
// Vera home aside (nothing is deleted), and points current at the known-good build. Current is never left pointing at nothing:
// the link is replaced only after known-good has been checked.
const RESET_LAUNCHER_SH = [
    `vera_reset() {`,
    `  assume_yes=0`,
    `  for option in "$@"; do`,
    `    case "$option" in`,
    `      --yes|-y) assume_yes=1 ;;`,
    `      *) echo "vera reset: unknown option $option. Run 'vera reset' or 'vera reset --yes'." >&2; exit 2 ;;`,
    `    esac`,
    `  done`,
    `  home="\${VERA_HOME:-}"`,
    `  if [ -z "$home" ]; then home="\${HOME:-}/.vera"; fi`,
    `  if [ "$assume_yes" -ne 1 ]; then`,
    `    if [ ! -t 0 ]; then echo "vera reset asks before it moves anything. Run it in a terminal, or pass --yes." >&2; exit 1; fi`,
    `    printf '%s' "Back up and reset? [y/N] "`,
    `    answer=""`,
    `    read -r answer || true`,
    `    case "$answer" in y|Y|yes|YES) ;; *) echo "Reset cancelled. Nothing changed."; exit 1 ;; esac`,
    `  fi`,
    `  if [ ! -x "$known_good" ] && ! "$target" --version >/dev/null 2>&1; then`,
    `    echo "vera reset: no known-good build is installed and the current build cannot start, so there is nothing to reset to. Nothing was changed. Reinstall Vera with install.sh." >&2`,
    `    exit 1`,
    `  fi`,
    `  run=""`,
    `  if command -v timeout >/dev/null 2>&1; then run="timeout 60"; fi`,
    `  for engine in "$target" "$known_good"; do`,
    `    if [ -x "$engine" ]; then $run "$engine" host reset --yes >/dev/null 2>&1 || true; fi`,
    `  done`,
    `  stamp=$(date -u +%Y%m%dT%H%M%SZ)`,
    `  moved=""`,
    `  if [ -e "$home" ] || [ -L "$home" ]; then`,
    `    mv "$home" "$home.reset-$stamp" || { echo "vera reset: could not move $home aside. Nothing else was changed." >&2; exit 1; }`,
    `    moved="$home.reset-$stamp"`,
    `  fi`,
    `  status=0`,
    `  if [ -x "$known_good" ]; then`,
    `    rel=$(readlink "$known_good_link") || rel=""`,
    `    if [ -n "$rel" ] && [ "$(readlink "$current_link" 2>/dev/null || true)" != "$rel" ]; then`,
    `      rm -f "$current_link" && ln -s "$rel" "$current_link"`,
    `    fi`,
    `    echo "Vera now runs the known-good build. Run 'vera' to start."`,
    `  else`,
    `    echo "Kept the current build, which starts. No known-good build is installed yet."`,
    `  fi`,
    `  if [ -n "$moved" ]; then echo "Your data was moved to $moved. Nothing was deleted."; fi`,
    `  exit "$status"`,
    `}`,
].join("\n") + "\n";

function writeLauncher(prefix: string, platform: NodeJS.Platform = process.platform): void {
    if (platform === "win32") {
        writeWindowsLauncher(prefix);
        return;
    }
    const path = launcherPath(prefix);
    mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
    const currentLink = currentSymlinkPath(prefix);
    const knownGoodLink = knownGoodSymlinkPath(prefix);
    const target = join(currentLink, RELEASE_CLI_NAME);
    const knownGood = join(knownGoodLink, RELEASE_CLI_NAME);
    // A current build that cannot run hands over to the known-good build, named explicitly. It never searches for another Vera.
    // `vera reset` is handled here, before any build runs, so it still works when both builds are broken.
    const script = `#!/bin/sh\n`
        + `set -eu\n`
        + `target=${shellSingleQuote(target)}\n`
        + `known_good=${shellSingleQuote(knownGood)}\n`
        + `current_link=${shellSingleQuote(currentLink)}\n`
        + `known_good_link=${shellSingleQuote(knownGoodLink)}\n`
        + RESET_LAUNCHER_SH
        + `if [ "\${1-}" = reset ]; then shift; vera_reset "$@"; fi\n`
        + `if [ ! -x "$target" ]; then\n`
        + `  if [ -x "$known_good" ]; then\n`
        + `    echo "vera: the current build cannot start. Running the known-good build instead. Run 'vera reset' to make it current again." >&2\n`
        + `    target="$known_good"\n`
        + `  else\n`
        + `    echo "vera: no working build is installed at $target. Reinstall Vera with install.sh." >&2\n`
        + `    exit 1\n`
        + `  fi\n`
        + `fi\n`
        + `exec "$target" "$@"\n`;
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, script, { encoding: "utf8", mode: 0o755 });
    chmodSync(temporary, 0o755);
    renameSync(temporary, path);
}

function shellSingleQuote(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`;
}

// Removes the rollback pin, so no release is named as the rollback target.
export function removeRollbackLink(prefix = defaultInstallPrefix()): void {
    try {
        unlinkSync(rollbackSymlinkPath(prefix));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
}
