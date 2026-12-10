import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RELEASE_CLI_NAME } from "./layout.ts";

const SMOKE_TIMEOUT_MS = 20_000;
const SELF_CHECK_TIMEOUT_MS = 90_000;

// A config that names a provider nothing answers. The check starts the host and never calls the provider.
const SELF_CHECK_CONFIG = {
    schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
    providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
};

// Runs the release's own launcher before it is made current: --version first, then a real start of the host in a
// throwaway Vera home, so the daily home is never touched. Returns the reason it failed, or undefined.
// Windows has its own launcher layout and is not checked here yet.
export function smokeCheckRelease(releaseRoot: string, platform: NodeJS.Platform = process.platform): string | undefined {
    if (platform === "win32") return undefined;
    const launcher = join(releaseRoot, RELEASE_CLI_NAME);
    const version = spawnSync(launcher, ["--version"], {
        encoding: "utf8",
        timeout: SMOKE_TIMEOUT_MS,
    });
    const versionProblem = describeFailure(version, "");
    if (versionProblem !== undefined) return versionProblem;
    return selfCheckRelease(launcher);
}

// Starts the host of this build in a temporary home and stops it again. Only a build that reports ready passes.
export function selfCheckRelease(launcher: string): string | undefined {
    const home = mkdtempSync(join(tmpdir(), "vera-self-check-"));
    try {
        writeFileSync(join(home, "config.json"), JSON.stringify(SELF_CHECK_CONFIG));
        const env = { ...process.env, VERA_HOME: home };
        const boot = spawnSync(launcher, ["boot", "--json"], {
            encoding: "utf8",
            env,
            stdio: ["ignore", "pipe", "pipe"],
            timeout: SELF_CHECK_TIMEOUT_MS,
        });
        const problem = describeFailure(boot, "start");
        if (problem !== undefined) return problem;
        const ready = lastJsonLine(boot.stdout ?? "");
        if (ready?.type !== "ready") {
            return ready?.type === "failed" && typeof ready.message === "string"
                ? `the host did not start: ${ready.message}`
                : "the host did not report ready";
        }
        // Stop the throwaway host. A failure here is reported, because a host left running blocks the next start.
        const stop = spawnSync(launcher, ["host", "reset", "--yes"], {
            encoding: "utf8",
            env,
            stdio: ["ignore", "pipe", "pipe"],
            timeout: SMOKE_TIMEOUT_MS,
        });
        const stopProblem = describeFailure(stop, "stop");
        return stopProblem === undefined ? undefined : `the check host did not stop: ${stopProblem}`;
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

function describeFailure(result: { error?: Error; signal: NodeJS.Signals | null; status: number | null; stderr?: string | Buffer | null }, verb: string): string | undefined {
    if (result.error !== undefined) return result.error.message;
    if (result.signal !== null) return `${verb === "" ? "stopped" : `could not ${verb}`} (${result.signal})`;
    if (result.status !== 0) {
        const detail = String(result.stderr ?? "").trim().split("\n").slice(-1)[0] ?? "";
        return detail.length > 0 ? `exit ${result.status}: ${detail}` : `exit ${result.status}`;
    }
    return undefined;
}

function lastJsonLine(text: string): { type?: unknown; message?: unknown } | undefined {
    const lines = text.trim().split("\n").filter((line) => line.trim().length > 0);
    const last = lines[lines.length - 1];
    if (last === undefined) return undefined;
    try {
        return JSON.parse(last) as { type?: unknown; message?: unknown };
    } catch {
        return undefined;
    }
}
