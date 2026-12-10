import { execFile } from "node:child_process";

import { defaultInstallPrefix, launcherPath } from "../../../src/release/layout.ts";

// Full reset from the desktop. The reset itself is shell, in the installed launcher, so it works even when the
// build behind this window cannot start. This module only runs the launcher and reads what it said.

export const RESET_TIMEOUT_MS = 180_000;

export interface ResetRun {
    readonly command: string;
    readonly args: readonly string[];
}

export interface ResetResult {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
}

export type ResetExec = (run: ResetRun, timeoutMs: number) => Promise<ResetResult>;

export type ResetOutcome =
    | { readonly ok: true; readonly message: string }
    | { readonly ok: false; readonly message: string };

// `--yes` skips the launcher's own question. The desktop asks first, in its own dialog.
export function resetRun(prefix = defaultInstallPrefix()): ResetRun {
    return { command: launcherPath(prefix), args: ["reset", "--yes"] };
}

export function defaultResetExec(run: ResetRun, timeoutMs: number): Promise<ResetResult> {
    return new Promise((resolve) => {
        execFile(run.command, [...run.args], { timeout: timeoutMs, encoding: "utf8" }, (error, stdout, stderr) => {
            const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
            resolve({ code, stdout: String(stdout), stderr: String(stderr) });
        });
    });
}

// Runs the reset and turns what the launcher printed into a message the person can read.
export async function runVeraReset(
    exec: ResetExec = defaultResetExec,
    run: ResetRun = resetRun(),
): Promise<ResetOutcome> {
    const result = await exec(run, RESET_TIMEOUT_MS);
    const lastLine = (text: string): string => text.trim().split("\n").filter((line) => line.trim().length > 0).pop() ?? "";
    if (result.code === 0) {
        const kept = lastLine(result.stdout) || "Vera was reset.";
        return { ok: true, message: kept };
    }
    const reason = lastLine(result.stderr);
    return {
        ok: false,
        message: reason.length > 0 ? reason : `The reset did not finish (exit ${result.code}). Nothing else was changed.`,
    };
}
