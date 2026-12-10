import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RELEASE_CLI_NAME } from "./layout.ts";

// The whole check, as the caller sees it. The steps inside have shorter limits of their own.
export const CHECK_LIMIT_MS = 4 * 60_000;
const BOOT_LIMIT_MS = 90_000;
const STEP_LIMIT_MS = 30_000;
const ANNEX_WAIT_MS = 20_000;
// After a command exits, a child it left behind may still hold its output open. The run ends this long after the exit.
const PIPE_GRACE_MS = 2_000;

// A config that names a provider nothing answers. The check starts the host and never calls the provider.
const SELF_CHECK_CONFIG = {
    schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
    providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
};

export interface LimitedRun {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly timedOut: boolean;
    readonly stdout: string;
    readonly stderr: string;
    readonly error?: Error;
}

// Runs a command in its own process group. At the limit the whole group is killed, so a build that hangs, ignores
// SIGTERM or leaves a child holding its output cannot outlast the limit.
export function runLimited(
    command: string,
    args: readonly string[],
    options: { readonly env?: NodeJS.ProcessEnv; readonly limitMs: number; readonly signal?: AbortSignal },
): Promise<LimitedRun> {
    return new Promise((resolve) => {
        const ownGroup = process.platform !== "win32";
        let child: ReturnType<typeof spawn>;
        try {
            child = spawn(command, [...args], { env: options.env ?? process.env, stdio: ["ignore", "pipe", "pipe"], detached: ownGroup });
        } catch (error) {
            resolve({ code: null, signal: null, timedOut: false, stdout: "", stderr: "", error: error as Error });
            return;
        }
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
        let settled = false;
        let grace: ReturnType<typeof setTimeout> | undefined;
        const killGroup = (): void => {
            if (child.pid === undefined) return;
            try {
                process.kill(ownGroup ? -child.pid : child.pid, "SIGKILL");
            } catch {
                // Already gone.
            }
        };
        const onAbort = (): void => {
            killGroup();
            settle(new Error("cancelled"));
        };
        const settle = (error?: Error): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            options.signal?.removeEventListener("abort", onAbort);
            if (grace !== undefined) clearTimeout(grace);
            child.stdout?.destroy();
            child.stderr?.destroy();
            resolve({
                code: exit?.code ?? null,
                signal: exit?.signal ?? (timedOut ? "SIGKILL" : null),
                timedOut,
                stdout,
                stderr,
                ...(error === undefined ? {} : { error }),
            });
        };
        child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-65_536); });
        child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-65_536); });
        const timer = setTimeout(() => {
            timedOut = true;
            killGroup();
            settle();
        }, options.limitMs);
        if (options.signal?.aborted === true) onAbort();
        else options.signal?.addEventListener("abort", onAbort, { once: true });
        child.on("error", (error) => settle(error));
        child.on("exit", (code, signal) => {
            exit = { code, signal };
            grace = setTimeout(() => settle(), PIPE_GRACE_MS);
        });
        child.on("close", () => settle());
    });
}

// Asks a release to check itself before it is made current: `vera self-check` starts its host in a throwaway home,
// so the daily home is never touched. Returns the reason it failed, or undefined. This is the same command
// `vera reset` and install.sh run. Windows has its own launcher layout and is not checked here yet.
export async function smokeCheckRelease(
    releaseRoot: string,
    signal?: AbortSignal,
    platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
    if (platform === "win32") return undefined;
    // VERA_HOME points at an empty folder too, so a build that does not know the command never touches the user's home.
    const home = mkdtempSync(join(tmpdir(), "vera-check-"));
    let run: LimitedRun;
    try {
        run = await runLimited(join(releaseRoot, RELEASE_CLI_NAME), ["self-check"], {
            env: { ...process.env, VERA_HOME: home, VERA_NO_FALLBACK: "1" },
            limitMs: CHECK_LIMIT_MS,
            ...(signal === undefined ? {} : { signal }),
        });
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
    if (run.timedOut) return `the check did not finish in ${Math.round(CHECK_LIMIT_MS / 60_000)} minutes`;
    return describeFailure(run, "");
}

// The body of `vera self-check`, run by the build being checked: start its host in a temporary home, check that it
// reports ready with its annex answering and a worker alive, then stop it. Returns the problem, or undefined.
export async function selfCheckRelease(launcher: string): Promise<string | undefined> {
    const home = mkdtempSync(join(tmpdir(), "vera-self-check-"));
    const env = { ...process.env, VERA_HOME: home, VERA_NO_FALLBACK: "1" };
    let problem: string | undefined;
    try {
        writeFileSync(join(home, "config.json"), JSON.stringify(SELF_CHECK_CONFIG));
        problem = await bootAndProbe(launcher, home, env);
    } finally {
        // Stop the throwaway host on every path, including a failed or timed-out boot. A host left running blocks the next start.
        const stop = await runLimited(launcher, ["host", "reset", "--yes"], { env, limitMs: STEP_LIMIT_MS });
        const stopProblem = stop.timedOut ? "the stop did not finish" : describeFailure(stop, "stop");
        rmSync(home, { recursive: true, force: true });
        if (problem === undefined && stopProblem !== undefined) problem = `the check host did not stop: ${stopProblem}`;
    }
    return problem;
}

async function bootAndProbe(launcher: string, home: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
    const boot = await runLimited(launcher, ["boot", "--json"], { env, limitMs: BOOT_LIMIT_MS });
    if (boot.timedOut) return "the host did not start in time";
    const problem = describeFailure(boot, "start");
    if (problem !== undefined) return problem;
    const ready = lastJsonLine(boot.stdout);
    if (ready?.type !== "ready") {
        return ready?.type === "failed" && typeof ready.message === "string"
            ? `the host did not start: ${ready.message}`
            : "the host did not report ready";
    }
    // "ready" alone is not enough: the annex and a worker must be running too.
    const runtime = join(home, "runtime");
    return await probeAnnex(runtime) ?? probeWorker(runtime);
}

function describeFailure(result: LimitedRun, verb: string): string | undefined {
    if (result.error !== undefined) return result.error.message;
    if (result.signal !== null) return `${verb === "" ? "stopped" : `could not ${verb}`} (${result.signal})`;
    if (result.code !== 0) {
        const detail = result.stderr.trim().split("\n").slice(-1)[0] ?? "";
        return detail.length > 0 ? `exit ${result.code}: ${detail}` : `exit ${result.code}`;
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
async function probeAnnex(runtime: string): Promise<string | undefined> {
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
        await sleep(500);
    }
    // Any HTTP answer counts: the annex serves its pages on named routes, so "/" may be a 404 from a live annex.
    while (Date.now() < deadline + ANNEX_WAIT_MS) {
        try {
            await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) });
            return undefined;
        } catch {
            await sleep(500);
        }
    }
    return "the annex did not answer on its port";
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

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
