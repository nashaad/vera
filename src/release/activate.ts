import { spawnSync } from "node:child_process";
import {
    chmodSync,
    closeSync,
    existsSync,
    fsyncSync,
    lstatSync,
    mkdirSync,
    openSync,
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
    factorySymlinkPath,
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

export interface ActivateOptions {
    // A restore after a failed build keeps known-good as it was: the build being left never passed its check.
    readonly keepKnownGood?: boolean;
    // false defers garbage collection, so the caller can run it once the outcome is known (see collectReleases).
    readonly collect?: boolean;
}

export function activateRelease(
    releaseRoot: string,
    prefix = defaultInstallPrefix(),
    gcOptions: GcOptions = {},
    options: ActivateOptions = {},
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
    migrateLegacyRollbackLink(prefix);
    const previous = currentReleaseBuildId(prefix);
    exitAt("activate:start");
    // known-good moves first, then current. A crash after current moves leaves known-good on the build it replaced,
    // so a rerun has nothing to repair. A crash between the two writes leaves current where it was, and the update
    // journal puts the earlier known-good back (upgrade.ts restoreRollbackPin).
    if (!options.keepKnownGood && previous !== undefined && previous !== manifest.build_id) {
        writeRelativeReleaseLink(rollbackSymlinkPath(prefix), previous, share);
    }
    exitAt("activate:rollback-linked");
    writeRelativeReleaseLink(currentSymlinkPath(prefix), manifest.build_id, share);
    exitAt("activate:current-linked");
    // Only a build that passed its check reaches activation, so the first one becomes the last-resort build.
    setFactoryIfAbsent(manifest.build_id, prefix);
    writeLauncher(prefix);
    exitAt("activate:launcher-written");
    if (options.collect !== false) collectReleases(prefix, gcOptions);
}

// factory is the first build that ran on this install. Once set, nothing replaces it.
export function setFactoryIfAbsent(buildId: string, prefix = defaultInstallPrefix()): void {
    if (existsSync(factorySymlinkPath(prefix))) return;
    writeRelativeReleaseLink(factorySymlinkPath(prefix), buildId, veraShareRoot(prefix));
}

// Removes releases no link, the newest few, or a running host still needs.
export function collectReleases(prefix = defaultInstallPrefix(), gcOptions: GcOptions = {}): void {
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
    // The rename is what makes the switch. Flush the directory so a power cut after this point keeps the new link.
    syncDirectory(share);
}

// Puts freshly unpacked release files on disk, once, before any link can name them. Without it, a power cut on a
// filesystem with delayed allocation can leave current pointing at a folder of empty files. Best effort: a missing
// or slow sync must not block the update.
export function flushFilesystems(platform: NodeJS.Platform = process.platform): void {
    if (platform === "win32") return;
    spawnSync("sync", [], { stdio: "ignore", timeout: 60_000 });
}

function syncDirectory(directory: string): void {
    let descriptor: number | undefined;
    try {
        descriptor = openSync(directory, "r");
        fsyncSync(descriptor);
    } catch {
        // Some filesystems refuse a directory sync. The rename has still happened, so the switch is not undone here.
    } finally {
        if (descriptor !== undefined) closeSync(descriptor);
    }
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
    // The same known-good, then factory, fallback as the POSIX launcher. Reset on Windows is not handled here yet.
    return '@echo off\r\n'
        + 'setlocal DisableDelayedExpansion\r\n'
        + 'set "share=%~dp0..\\share\\vera"\r\n'
        + 'set "release=%share%\\current"\r\n'
        + 'if not exist "%release%\\bun.exe" set "release=%share%\\.current.previous"\r\n'
        + 'if not exist "%release%\\bun.exe" if exist "%share%\\known-good\\bun.exe" (\r\n'
        + '  echo vera: the current build cannot start. Running the known-good build instead. 1>&2\r\n'
        + '  set "release=%share%\\known-good"\r\n'
        + ')\r\n'
        + 'if not exist "%release%\\bun.exe" if exist "%share%\\factory\\bun.exe" (\r\n'
        + '  echo vera: the current and known-good builds cannot start. Running the factory build instead. 1>&2\r\n'
        + '  set "release=%share%\\factory"\r\n'
        + ')\r\n'
        + 'if not exist "%release%\\bun.exe" (\r\n'
        + '  echo vera: no working build is installed. Reinstall Vera with install.ps1. 1>&2\r\n'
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

// Full reset, in shell so it runs even when no build can start. It keeps the current build when that build starts. Otherwise
// it points current at known-good, then at factory, and refuses before changing anything when none of them starts.
// The Vera home is moved aside, never deleted.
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
    `  share=\${current_link%/*}`,
    `  holder=""`,
    `  if [ -f "$share/.update.lock" ]; then`,
    `    holder=$(sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p' "$share/.update.lock" 2>/dev/null | head -n 1)`,
    `  fi`,
    `  if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then`,
    `    echo "vera reset: an update is running (process $holder). Wait for it to finish, then run 'vera reset' again. Nothing was changed." >&2`,
    `    exit 1`,
    `  fi`,
    `  if [ "$assume_yes" -ne 1 ]; then`,
    `    if [ ! -t 0 ]; then echo "vera reset asks before it moves anything. Run it in a terminal, or pass --yes." >&2; exit 1; fi`,
    `    printf '%s' "Back up and reset? [y/N] "`,
    `    answer=""`,
    `    read -r answer || true`,
    `    case "$answer" in y|Y|yes|YES) ;; *) echo "Reset cancelled. Nothing changed."; exit 1 ;; esac`,
    `  fi`,
    `  export VERA_NO_FALLBACK=1`,
    `  limited() {`,
    `    seconds=$1`,
    `    shift`,
    `    if command -v timeout >/dev/null 2>&1; then timeout "$seconds" "$@"; return $?; fi`,
    `    "$@" &`,
    `    pid=$!`,
    `    ( sleep "$seconds"; kill -9 "$pid" 2>/dev/null ) >/dev/null 2>&1 &`,
    `    watcher=$!`,
    `    code=0; wait "$pid" || code=$?`,
    `    kill "$watcher" 2>/dev/null || true`,
    `    return "$code"`,
    `  }`,
    `  # A build works only when it answers --version and then starts its host in a throwaway home, as the update self-check does.`,
    `  starts() {`,
    `    [ -x "$1" ] || return 1`,
    `    limited 60 "$1" --version >/dev/null 2>&1 || return 1`,
    `    check_home=$(mktemp -d "\${TMPDIR:-/tmp}/vera-self-check-XXXXXX" 2>/dev/null) || return 1`,
    `    printf '%s\\n' '{"schema_version":1,"provider":"stub","model":"stub-model","approval_mode":"auto","curated_models_url":"","providers":{"stub":{"protocol":"openai-chat","base_url":"http://127.0.0.1:1/v1","credential":"none"}}}' >"$check_home/config.json"`,
    `    ready=$(export VERA_HOME="$check_home"; limited 120 "$1" boot --json 2>/dev/null | tail -n 1)`,
    `    (export VERA_HOME="$check_home"; limited 60 "$1" host reset --yes) >/dev/null 2>&1 || true`,
    `    rm -rf "$check_home"`,
    `    case "$ready" in *'"type":"ready"'*) return 0 ;; *) return 1 ;; esac`,
    `  }`,
    `  if starts "$target"; then`,
    `    pick_link="$current_link"; pick_name="current"`,
    `  elif starts "$known_good"; then`,
    `    pick_link="$known_good_link"; pick_name="known-good"`,
    `  elif starts "$factory"; then`,
    `    pick_link="$factory_link"; pick_name="factory"`,
    `  else`,
    `    echo "vera reset: no build can start, so there is nothing to reset to. Nothing was changed. Reinstall Vera with install.sh." >&2`,
    `    exit 1`,
    `  fi`,
    `  for engine in "$target" "$known_good" "$factory"; do`,
    `    if [ -x "$engine" ]; then limited 60 "$engine" host reset --yes >/dev/null 2>&1 || true; fi`,
    `  done`,
    `  stamp=$(date -u +%Y%m%dT%H%M%SZ)`,
    `  moved=""`,
    `  if [ -e "$home" ] || [ -L "$home" ]; then`,
    `    mv "$home" "$home.reset-$stamp" || { echo "vera reset: could not move $home aside. Nothing else was changed." >&2; exit 1; }`,
    `    moved="$home.reset-$stamp"`,
    `  fi`,
    `  if [ "$pick_link" != "$current_link" ]; then`,
    `    rel=$(readlink "$pick_link") || rel=""`,
    `    if [ -n "$rel" ]; then`,
    `      swap="$current_link.reset.$$"`,
    `      rm -f "$swap"`,
    `      ln -s "$rel" "$swap" && { mv -fT "$swap" "$current_link" 2>/dev/null || mv -fh "$swap" "$current_link"; }`,
    `    fi`,
    `    echo "Vera now runs the $pick_name build. Run 'vera' to start."`,
    `  else`,
    `    echo "Kept the current build, which starts. Run 'vera' to start."`,
    `  fi`,
    `  # An interrupted update's journal would move current again on the next update. Reset has chosen current, so it goes.`,
    `  rm -f "$share/upgrade.json"`,
    `  sync 2>/dev/null || true`,
    `  if [ -n "$moved" ]; then echo "Your data was moved to $moved. Nothing was deleted."; fi`,
    `  exit 0`,
    `}`,
].join("\n") + "\n";

export function writeLauncher(prefix: string, platform: NodeJS.Platform = process.platform): void {
    if (platform === "win32") {
        writeWindowsLauncher(prefix);
        return;
    }
    const path = launcherPath(prefix);
    mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
    const currentLink = currentSymlinkPath(prefix);
    const knownGoodLink = knownGoodSymlinkPath(prefix);
    const factoryLink = factorySymlinkPath(prefix);
    const target = join(currentLink, RELEASE_CLI_NAME);
    const knownGood = join(knownGoodLink, RELEASE_CLI_NAME);
    const factory = join(factoryLink, RELEASE_CLI_NAME);
    // A current build that cannot run hands over to known-good, then to factory, each named explicitly. It never searches for another Vera.
    // `vera reset` is handled here, before any build runs, so it still works when the builds are broken.
    const script = `#!/bin/sh\n`
        + `set -eu\n`
        + `target=${shellSingleQuote(target)}\n`
        + `known_good=${shellSingleQuote(knownGood)}\n`
        + `factory=${shellSingleQuote(factory)}\n`
        + `current_link=${shellSingleQuote(currentLink)}\n`
        + `known_good_link=${shellSingleQuote(knownGoodLink)}\n`
        + `factory_link=${shellSingleQuote(factoryLink)}\n`
        + RESET_LAUNCHER_SH
        + `if [ "\${1-}" = reset ]; then shift; vera_reset "$@"; fi\n`
        + `if [ ! -x "$target" ]; then\n`
        + `  if [ -x "$known_good" ]; then\n`
        + `    echo "vera: the current build cannot start. Running the known-good build instead. Run 'vera reset' to make it current again." >&2\n`
        + `    target="$known_good"\n`
        + `  elif [ -x "$factory" ]; then\n`
        + `    echo "vera: the current and known-good builds cannot start. Running the factory build instead. Run 'vera reset' to make it current again." >&2\n`
        + `    target="$factory"\n`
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

// Installs made before the known-good link had a `rollback` link with the same meaning. Move it across once.
function migrateLegacyRollbackLink(prefix: string, platform: NodeJS.Platform = process.platform): void {
    if (platform === "win32") return;
    const legacy = join(veraShareRoot(prefix), "rollback");
    const knownGood = knownGoodSymlinkPath(prefix);
    try {
        if (!lstatSync(legacy).isSymbolicLink()) return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
    }
    if (existsSync(knownGood) || isLink(knownGood)) {
        unlinkSync(legacy);
        return;
    }
    renameSync(legacy, knownGood);
}

function isLink(path: string): boolean {
    try {
        return lstatSync(path).isSymbolicLink();
    } catch {
        return false;
    }
}

// Removes the rollback pin, so no release is named as the rollback target.
export function removeRollbackLink(prefix = defaultInstallPrefix()): void {
    try {
        unlinkSync(rollbackSymlinkPath(prefix));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
}
