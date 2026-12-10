import { spawn } from "node:child_process";
import { readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultInstallPrefix, launcherPath } from "../../../src/release/layout.ts";

// Full reset from the desktop. The reset itself is shell, in the installed launcher, so it works even when the
// build behind this window cannot start.
//
// The app must be gone before the reset moves the Vera home, or the app could write into the home after it moved.
// So the desktop starts a small detached helper and quits. The helper waits for the app to exit, runs the reset,
// writes what the reset said to a result file, and opens the app again. The new app shows that result.

export interface ResetRun {
    readonly command: string;
    readonly args: readonly string[];
}

export type ResetOutcome =
    | { readonly ok: true; readonly message: string }
    | { readonly ok: false; readonly message: string };

// How long the helper waits for the app to quit before it gives up and changes nothing.
export const APP_EXIT_WAIT_SECONDS = 120;

// A result older than this is from an earlier reset the app never showed, so it is dropped unread.
const RESULT_MAX_AGE_MS = 30 * 60_000;

// $1 the app's pid, $2 the launcher, $3 the result file, $4 seconds to wait for the app to quit, then the command
// that opens the app again.
export const DETACHED_RESET_SH = [
    `pid=$1; launcher=$2; result=$3; wait_seconds=$4; shift 4`,
    `waited=0`,
    `while kill -0 "$pid" 2>/dev/null; do`,
    `  waited=$((waited + 1))`,
    `  if [ "$waited" -gt $((wait_seconds * 5)) ]; then`,
    `    printf 'exit 1\\nVera did not quit, so the reset did not run. Nothing was changed.\\n' >"$result.tmp" && mv -f "$result.tmp" "$result"`,
    `    exit 1`,
    `  fi`,
    `  sleep 0.2`,
    `done`,
    `out=$("$launcher" reset --yes 2>&1); code=$?`,
    `printf 'exit %s\\n%s\\n' "$code" "$out" >"$result.tmp" && mv -f "$result.tmp" "$result"`,
    `if [ "$#" -gt 0 ]; then exec "$@" >/dev/null 2>&1; fi`,
].join("\n");

export function resetPrefix(env: NodeJS.ProcessEnv = process.env): string {
    const custom = env.VERA_INSTALL_PREFIX;
    return custom !== undefined && custom.length > 0 ? custom : defaultInstallPrefix();
}

export function resetResultFile(directory = tmpdir()): string {
    return join(directory, "vera-reset-result.txt");
}

export function detachedResetRun(options: {
    readonly waitPid: number;
    readonly launcher?: string;
    readonly resultFile?: string;
    readonly waitSeconds?: number;
    readonly relaunch: readonly string[];
}): ResetRun {
    return {
        command: "sh",
        args: [
            "-c",
            DETACHED_RESET_SH,
            "vera-reset",
            String(options.waitPid),
            options.launcher ?? launcherPath(resetPrefix()),
            options.resultFile ?? resetResultFile(),
            String(options.waitSeconds ?? APP_EXIT_WAIT_SECONDS),
            ...options.relaunch,
        ],
    };
}

// The helper outlives the app: its own session, no shared pipes.
export function startDetachedReset(run: ResetRun): void {
    const child = spawn(run.command, [...run.args], { detached: true, stdio: "ignore" });
    child.unref();
}

// Reads and removes the result a reset left for this app. undefined when there is none, or it is stale.
export function takeResetResult(file = resetResultFile(), now = Date.now()): ResetOutcome | undefined {
    let text: string;
    try {
        if (now - statSync(file).mtimeMs > RESULT_MAX_AGE_MS) {
            rmSync(file, { force: true });
            return undefined;
        }
        text = readFileSync(file, "utf8");
    } catch {
        return undefined;
    }
    rmSync(file, { force: true });
    const [status = "", ...rest] = text.split("\n");
    const code = Number(/^exit (\d+)$/.exec(status.trim())?.[1] ?? "1");
    const lines = rest.map((line) => line.trim()).filter((line) => line.length > 0);
    if (code === 0) {
        return { ok: true, message: lines.length > 0 ? lines.join("\n") : "Vera was reset." };
    }
    const reason = lines.pop();
    return {
        ok: false,
        message: reason ?? `The reset did not finish (exit ${code}). Nothing else was changed.`,
    };
}
