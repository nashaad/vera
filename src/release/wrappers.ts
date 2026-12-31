import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { TERMINAL_RESTORE_SEQUENCE, TERMINAL_RESTORE_WITHOUT_KITTY_SEQUENCE } from "../terminal-restore-sequence.ts";

import {
    RELEASE_PAGE_SERVER_NAME,
    RELEASE_CLI_NAME,
    RELEASE_HOST_NAME,
    RELEASE_SESSION_WORKER_NAME,
    RELEASE_SUPERVISOR_NAME,
    RELEASE_WORKER_NAME,
    releaseManifestPath,
} from "./layout.ts";
import { writeOldWrapperAlias } from "../page-server/older-releases.ts";
import { RELAUNCH_EXIT_CODE, RELAUNCH_LAUNCHER_ENV, RELAUNCH_RESTORE_ARG } from "./relaunch.ts";

export interface ReleaseWrapperSources {
    readonly cli: string;
    readonly host: string;
    readonly worker: string;
    readonly sessionWorker: string;
    readonly pageServer: string;
    readonly supervisor: string;
}

/**
 * Bun reads `.env` and `bunfig.toml` from the folder it is started in, and a
 * `bunfig.toml` can run code. These flags make it use the release's own file.
 */
export function bunFlagsForRelease(releaseRoot: string): string[] {
    return ["--no-env-file", `--config=${join(releaseRoot, "bunfig.toml")}`];
}

export function windowsReleaseSpawnSpec(
    releaseRoot: string,
    role: keyof ReleaseWrapperSources,
    args: readonly string[] = [],
): { readonly executable: string; readonly args: string[] } {
    return {
        executable: join(releaseRoot, "bun.exe"),
        args: [...bunFlagsForRelease(releaseRoot), releaseSourceEntries(releaseRoot)[role], ...args],
    };
}

export interface WindowsReleaseLaunchOptions {
    readonly exists?: (path: string) => boolean;
    readonly warn?: (message: string) => void;
}

export function windowsReleaseLaunch(
    releaseRoot: string,
    role: keyof ReleaseWrapperSources,
    args: readonly string[],
    fallbackEntry: string,
    options: WindowsReleaseLaunchOptions = {},
): { readonly executable: string; readonly args: string[] } {
    const exists = options.exists ?? existsSync;
    if (exists(join(releaseRoot, "bun.exe"))) return windowsReleaseSpawnSpec(releaseRoot, role, args);
    if (exists(releaseManifestPath(releaseRoot))) {
        options.warn?.(`Release ${releaseRoot} has no bun.exe; using the running Bun for ${role}.`);
    }
    return { executable: process.execPath, args: [fallbackEntry, ...args] };
}

export function releaseSourceEntries(sourceRoot: string): ReleaseWrapperSources {
    return {
        cli: join(sourceRoot, "clients", "cli", "main.ts"),
        host: join(sourceRoot, "clients", "host", "main.ts"),
        worker: join(sourceRoot, "src", "host", "worker", "entry.ts"),
        sessionWorker: join(sourceRoot, "clients", "host", "session-worker.ts"),
        pageServer: join(sourceRoot, "src", "page-server", "main.ts"),
        supervisor: join(sourceRoot, "src", "host", "worker-supervisor.ts"),
    };
}

export function writeSelfContainedWrappers(releaseRoot: string, platform: NodeJS.Platform = process.platform): void {
    if (platform === "win32") return;
    const executable = `"$here/vera-bin"`;
    writeLauncher(join(releaseRoot, RELEASE_CLI_NAME), {
        bun: `"$release/vera-bin"`,
        entry: "--vera-role=cli",
        relocatable: true,
    });
    writeWrapper(join(releaseRoot, RELEASE_HOST_NAME), executable, "--vera-role=host");
    writeWrapper(join(releaseRoot, RELEASE_WORKER_NAME), executable, "--vera-role=worker");
    writeWrapper(join(releaseRoot, RELEASE_SESSION_WORKER_NAME), executable, "--vera-role=session-worker");
    writeWrapper(join(releaseRoot, RELEASE_PAGE_SERVER_NAME), executable, "--vera-role=page-server");
    writeOldWrapperAlias(releaseRoot, RELEASE_PAGE_SERVER_NAME);
    writeWrapper(join(releaseRoot, RELEASE_SUPERVISOR_NAME), executable, "--vera-role=supervisor");
}

export function writeExternalWrappers(
    releaseRoot: string,
    bunPath: string,
    sources: ReleaseWrapperSources,
    platform: NodeJS.Platform = process.platform,
): void {
    if (platform === "win32") return;
    const bun = shellSingleQuote(bunPath);
    writeLauncher(join(releaseRoot, RELEASE_CLI_NAME), {
        bun: shellSingleQuote(bunPath),
        entry: shellSingleQuote(sources.cli),
        relocatable: false,
    });
    writeWrapper(join(releaseRoot, RELEASE_HOST_NAME), bun, shellSingleQuote(sources.host));
    writeWrapper(
        join(releaseRoot, RELEASE_WORKER_NAME),
        bun,
        shellSingleQuote(sources.worker),
    );
    writeWrapper(join(releaseRoot, RELEASE_SESSION_WORKER_NAME), bun, shellSingleQuote(sources.sessionWorker));
    writeWrapper(
        join(releaseRoot, RELEASE_PAGE_SERVER_NAME),
        bun,
        shellSingleQuote(sources.pageServer),
    );
    writeOldWrapperAlias(releaseRoot, RELEASE_PAGE_SERVER_NAME);
    writeWrapper(
        join(releaseRoot, RELEASE_SUPERVISOR_NAME),
        bun,
        shellSingleQuote(sources.supervisor),
    );
}

// The top-level wrapper files writeCheckoutPackWrappers creates.
export const CHECKOUT_PACK_WRAPPER_NAMES: readonly string[] = [
    RELEASE_WORKER_NAME,
    RELEASE_SESSION_WORKER_NAME,
    RELEASE_PAGE_SERVER_NAME,
    RELEASE_SUPERVISOR_NAME,
];

export function writeCheckoutPackWrappers(
    releaseRoot: string,
    bunPath: string,
    sources: Pick<ReleaseWrapperSources, "worker" | "sessionWorker" | "pageServer" | "supervisor">,
    platform: NodeJS.Platform = process.platform,
): void {
    if (platform === "win32") return;
    const bun = shellSingleQuote(bunPath);
    writeWrapper(
        join(releaseRoot, RELEASE_WORKER_NAME),
        bun,
        shellSingleQuote(sources.worker),
    );
    writeWrapper(join(releaseRoot, RELEASE_SESSION_WORKER_NAME), bun, shellSingleQuote(sources.sessionWorker));
    writeWrapper(
        join(releaseRoot, RELEASE_PAGE_SERVER_NAME),
        bun,
        shellSingleQuote(sources.pageServer),
    );
    writeWrapper(
        join(releaseRoot, RELEASE_SUPERVISOR_NAME),
        bun,
        shellSingleQuote(sources.supervisor),
    );
}

interface LauncherTarget {
    readonly bun: string;
    readonly entry: string;
    // A relocatable launcher re-resolves `current` after a relaunch exit.
    readonly relocatable: boolean;
}

// The CLI launcher stays a shell so a TUI can ask for a restart into the new build
// in the same terminal. Bun has no in-place exec. Only the relaunch code loops; any
// other status ends the loop with that status. Ctrl+C reaches the child in the
// foreground and the shell ignores it.
// Runs before every start of the release launcher. When the current build's binary is missing or not executable, it runs
// the known-good build instead, names what happened, and leaves current alone. The self-check and `vera reset` set
// VERA_NO_FALLBACK=1 so they judge the build itself and never a stand-in.
const KNOWN_GOOD_FALLBACK_SH =
    `    if [ ! -x "$release/vera-bin" ]; then\n`
    + `        if [ -n "\${VERA_NO_FALLBACK:-}" ]; then\n`
    + `            echo "vera: this build has no binary at $release/vera-bin." >&2\n`
    + `            exit 1\n`
    + `        fi\n`
    + `        fb=\n`
    + `        for alt in known-good factory; do\n`
    + `            kg=$(CDPATH= cd -P -- "$root/$alt" 2>/dev/null && pwd) || kg=\n`
    + `            if [ -n "$kg" ] && [ "$kg" != "$release" ] && [ -x "$kg/vera-bin" ]; then fb=$kg; break; fi\n`
    + `        done\n`
    + `        if [ -n "$fb" ]; then\n`
    + `            echo "vera: the current build cannot start. Running the $alt build instead. Run 'vera reset' to make it current again." >&2\n`
    + `            release=$fb\n`
    + `        else\n`
    + `            echo "vera: no working build is installed. Reinstall Vera with install.sh." >&2\n`
    + `            exit 1\n`
    + `        fi\n`
    + `    fi\n`;

function writeLauncher(path: string, target: LauncherTarget): void {
    const resolve = target.relocatable
        ? `    release=$(CDPATH= cd -P -- "$root/current" 2>/dev/null && pwd) || release=$here\n`
        : "";
    const setup = target.relocatable
        ? `here=$(CDPATH= cd -P -- "\${0%/*}" && pwd)\n`
            + `root=\${here%/*/*}\n`
            + `release=$here\n`
        : `here=$(CDPATH= cd -P -- "\${0%/*}" && pwd)\n`;
    const restoreSequence = TERMINAL_RESTORE_SEQUENCE.replaceAll("\x1b", "\\033");
    const relaunchRestoreSequence = TERMINAL_RESTORE_WITHOUT_KITTY_SEQUENCE.replaceAll("\x1b", "\\033");
    writeFileSync(
        path,
        `#!/bin/sh\n`
            + setup
            + (target.relocatable ? `if [ "$1" = arc ] && [ -x "$here/vera-arc" ]; then\n`
                + `    "$here/vera-arc" "$@"\n`
                + `    code=$?\n`
                + `    if [ "$code" -ne 86 ]; then exit "$code"; fi\n`
                + `fi\n` : "")
            + `stop=0\n`
            + `relaunched=0\n`
            + `saved_tty=\n`
            + `if [ -t 0 ]; then saved_tty=$(stty -g <&0 2>/dev/null) || saved_tty=; fi\n`
            + `named=0\n`
            + `if (exec -a vera true) 2>/dev/null; then named=1; fi\n`
            + `trap ':' INT\n`
            + `trap 'stop=1' TERM HUP\n`
            + `base_node_path=\${NODE_PATH-}\n`
            + `while :; do\n`
            + (target.relocatable ? KNOWN_GOOD_FALLBACK_SH : "")
            + (target.relocatable ? `    NODE_PATH="$release/node_modules\${base_node_path:+:$base_node_path}"; export NODE_PATH\n` : "")
            + `    if [ "$named" -eq 1 ]; then\n`
            + `        ( ${RELAUNCH_LAUNCHER_ENV}=$$ exec -a vera ${target.bun} ${target.entry} "$@" )\n`
            + `    else\n`
            + `        ${RELAUNCH_LAUNCHER_ENV}=$$ ${target.bun} ${target.entry} "$@"\n`
            + `    fi\n`
            + `    code=$?\n`
            + `    if [ "$code" -gt 128 ] && [ "$code" -ne 129 ] && [ "$code" -ne 131 ] && [ "$code" -ne 143 ]; then\n`
            + `        if [ -n "$saved_tty" ]; then stty "$saved_tty" <&0 2>/dev/null || :; fi\n`
            + `        if [ -t 1 ]; then printf '%b' '${restoreSequence}'; fi\n`
            + `    elif [ "$relaunched" -eq 1 ] && [ "$code" -ne ${RELAUNCH_EXIT_CODE} ]; then\n`
            + `        if [ -n "$saved_tty" ]; then stty "$saved_tty" <&0 2>/dev/null || :; fi\n`
            + `        ${target.bun} ${target.entry} ${RELAUNCH_RESTORE_ARG} "$$"\n`
            + `        helper_code=$?\n`
            + `        # 0 means the helper restored or had nothing to restore; any other status leaves it to this script.\n`
            + `        if [ "$helper_code" -ne 0 ]; then\n`
            + `            if [ -t 1 ]; then printf '%b' '${relaunchRestoreSequence}'; fi\n`
            + `        fi\n`
            + `    fi\n`
            + `    if [ "$code" -ne ${RELAUNCH_EXIT_CODE} ] || [ "$stop" -ne 0 ]; then\n`
            + `        exit "$code"\n`
            + `    fi\n`
            + `    relaunched=1\n`
            + resolve
            + `done\n`,
        { encoding: "utf8", mode: 0o755 },
    );
    chmodSync(path, 0o755);
}

function writeWrapper(path: string, bun: string, entry: string): void {
    // ps names the process after argv[0]; a plain exec would show bun.
    const name = shellSingleQuote(basename(path));
    writeFileSync(
        path,
        `#!/bin/sh\n`
            + `set -eu\n`
            + `here=$(CDPATH= cd -P -- "\${0%/*}" && pwd)\n`
            + (bun.includes("vera-bin") ? `NODE_PATH="$here/node_modules\${NODE_PATH:+:$NODE_PATH}"; export NODE_PATH\n` : "")
            + `if (exec -a x true) 2>/dev/null; then\n`
            + `    exec -a ${name} ${bun} ${entry} "$@"\n`
            + `fi\n`
            + `exec ${bun} ${entry} "$@"\n`,
        { encoding: "utf8", mode: 0o755 },
    );
    chmodSync(path, 0o755);
}

function shellSingleQuote(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`;
}
