import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RELEASE_CLI_NAME } from "./layout.ts";

const SMOKE_TIMEOUT_MS = 20_000;
const SELF_CHECK_TIMEOUT_MS = 90_000;
const ANNEX_WAIT_MS = 20_000;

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
        env: { ...process.env, VERA_NO_FALLBACK: "1" },
        timeout: SMOKE_TIMEOUT_MS,
    });
    const versionProblem = describeFailure(version, "");
    if (versionProblem !== undefined) return versionProblem;
    return selfCheckRelease(launcher);
}

// Starts the host of this build in a temporary home and stops it again. Only a build that reports ready passes.
export function selfCheckRelease(launcher: string): string | undefined {
    const home = mkdtempSync(join(tmpdir(), "vera-self-check-"));
    const env = { ...process.env, VERA_HOME: home, VERA_NO_FALLBACK: "1" };
    let problem: string | undefined;
    try {
        writeFileSync(join(home, "config.json"), JSON.stringify(SELF_CHECK_CONFIG));
        problem = bootAndProbe(launcher, home, env);
    } finally {
        // Stop the throwaway host on every path, including a failed or timed-out boot. A host left running blocks the next start.
        const stop = spawnSync(launcher, ["host", "reset", "--yes"], {
            encoding: "utf8",
            env,
            stdio: ["ignore", "pipe", "pipe"],
            timeout: SMOKE_TIMEOUT_MS,
        });
        const stopProblem = describeFailure(stop, "stop");
        rmSync(home, { recursive: true, force: true });
        if (problem === undefined && stopProblem !== undefined) problem = `the check host did not stop: ${stopProblem}`;
    }
    return problem;
}

// Starts the host in the throwaway home and checks that it reports ready, with its annex answering and a worker alive.
function bootAndProbe(launcher: string, home: string, env: NodeJS.ProcessEnv): string | undefined {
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
    // "ready" alone is not enough: the annex and a worker must be running too.
    const runtime = join(home, "runtime");
    return probeAnnex(runtime) ?? probeWorker(runtime);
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

// The annex records its port in runtime/annex.json once it is up, so the check waits for that and then for an answer.
function probeAnnex(runtime: string): string | undefined {
    const deadline = Date.now() + ANNEX_WAIT_MS;
    let port: number | undefined;
    while (port === undefined) {
        try {
            const recorded = (JSON.parse(readFileSync(join(runtime, "annex.json"), "utf8")) as { port?: unknown }).port;
            if (typeof recorded === "number" && Number.isInteger(recorded) && recorded > 0) port = recorded;
        } catch {
            // Not written yet.
        }
        if (port !== undefined) break;
        if (Date.now() >= deadline) return "the annex did not record a port";
        spawnSync("sleep", ["0.5"]);
    }
    const url = `http://127.0.0.1:${port}/`;
    // Any HTTP answer counts: the annex serves its pages on named routes, so "/" may be a 404 from a live annex.
    // curl or wget, whichever the machine has. wget exits 4 only when nothing answered, so any other status counts as an answer.
    const script = [
        `i=0`,
        `while [ "$i" -lt 20 ]; do`,
        `  if command -v curl >/dev/null 2>&1; then`,
        `    code=$(curl -s --max-time 2 -o /dev/null -w '%{http_code}' "$1") || code=000`,
        `  elif command -v wget >/dev/null 2>&1; then`,
        `    wget -q -T 2 -t 1 -O /dev/null "$1" >/dev/null 2>&1; rc=$?`,
        `    if [ "$rc" -ne 4 ]; then code=200; else code=000; fi`,
        `  else exit 1; fi`,
        `  if [ "$code" != 000 ]; then exit 0; fi`,
        `  i=$((i + 1)); sleep 0.5`,
        `done`,
        `exit 1`,
    ].join("\n");
    const result = spawnSync("sh", ["-c", script, "sh", url], { stdio: "ignore", timeout: SMOKE_TIMEOUT_MS });
    return result.status === 0 ? undefined : "the annex did not answer on its port";
}

// At least one worker record must name a live process.
function probeWorker(runtime: string): string | undefined {
    let records: string[];
    try {
        records = readdirSync(join(runtime, "workers")).filter((name) => name.endsWith(".json"));
    } catch {
        return "no worker started";
    }
    for (const name of records) {
        try {
            const pid = (JSON.parse(readFileSync(join(runtime, "workers", name), "utf8")) as { pid?: unknown }).pid;
            if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
                process.kill(pid, 0);
                return undefined;
            }
        } catch {
            // A record for a process that is gone does not count.
        }
    }
    return "no worker is running";
}
