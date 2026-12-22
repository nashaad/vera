import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostLaunchEnvironment, PARENT_OWNED_HOST_ENV } from "../host/host-environment.ts";
import { readSavedPageServerPort } from "../host/page-server-port.ts";
import { readHostStartupFailure } from "../host/startup-failure.ts";
import { RELEASE_CLI_NAME, RELEASE_HOST_NAME } from "./layout.ts";
import { windowsReleaseSpawnSpec } from "./wrappers.ts";

// The whole check, as the caller sees it. The steps inside have shorter limits of their own.
export const CHECK_LIMIT_MS = 4 * 60_000;
const BOOT_LIMIT_MS = 90_000;
// What a host started with --pool prints once it is serving, see clients/host/main.ts.
const HOST_READY_LINE = "Session worker ready";
const STEP_LIMIT_MS = 30_000;
const PAGE_SERVER_WAIT_MS = 20_000;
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
// reports ready with its page server answering and a worker alive, then stop it. Returns the problem, or undefined.
// The host is this process's child and closes when its stdin does, so it cannot outlive a check that is killed.
export async function selfCheckRelease(releaseRoot: string): Promise<string | undefined> {
    const home = mkdtempSync(join(tmpdir(), "vera-self-check-"));
    let problem: string | undefined;
    try {
        writeFileSync(join(home, "config.json"), JSON.stringify(SELF_CHECK_CONFIG));
        const host = startCheckHost(releaseRoot, home);
        try {
            problem = await waitForReady(host, home) ?? await probePageServer(home) ?? probeWorker(join(home, "runtime"));
        } finally {
            const stopProblem = await stopCheckHost(host);
            problem ??= stopProblem;
        }
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
    return problem;
}

interface CheckHost {
    readonly child: ChildProcess;
    // Resolves with the reason once the host process is gone, or could not be started.
    readonly gone: Promise<string>;
    // Resolves once the host says it is serving.
    readonly ready: Promise<void>;
}

function startCheckHost(releaseRoot: string, home: string): CheckHost {
    const env = hostLaunchEnvironment(home, {
        source: { ...process.env, VERA_HOME: home },
        extra: { VERA_NO_FALLBACK: "1", [PARENT_OWNED_HOST_ENV]: "1" },
    });
    const spec = process.platform === "win32"
        ? windowsReleaseSpawnSpec(releaseRoot, "host", ["--pool"])
        : { executable: join(releaseRoot, RELEASE_HOST_NAME), args: ["--pool"] };
    const child = spawn(spec.executable, [...spec.args], { cwd: home, env, stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-65_536); });
    child.stdin?.on("error", () => {});
    let stdout = "";
    const ready = new Promise<void>((resolve) => {
        child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
            stdout = (stdout + chunk).slice(-65_536);
            if (stdout.includes(HOST_READY_LINE)) resolve();
        });
    });
    const gone = new Promise<string>((resolve) => {
        child.once("error", (error) => resolve(error.message));
        const report = (): void => {
            const reason = crashReason(stderr);
            const how = child.signalCode ?? `exit ${child.exitCode}`;
            resolve(reason.length > 0 ? `${how}: ${reason}` : how);
        };
        // "close" comes once all output is read. A worker left behind can hold the output open, so the exit sets a limit.
        child.once("close", report);
        child.once("exit", () => { setTimeout(report, PIPE_GRACE_MS).unref(); });
    });
    return { child, gone, ready };
}

// A crash ends its output with the runtime's version line, so the error line is preferred over the last one.
function crashReason(stderr: string): string {
    const lines = stderr.trim().split("\n");
    return lines.findLast((line) => line.startsWith("error:")) ?? lines.at(-1) ?? "";
}

async function waitForReady(host: CheckHost, home: string): Promise<string | undefined> {
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((resolve) => { timer = setTimeout(() => resolve("the host did not start in time"), BOOT_LIMIT_MS); });
    try {
        return await Promise.race([
            host.ready.then(() => undefined),
            host.gone.then((how) => `the host did not start: ${readHostStartupFailure(started, home)?.message ?? how}`),
            late,
        ]);
    } finally {
        clearTimeout(timer);
    }
}

// Closing stdin is the request to stop. The host then closes its workers and page server itself.
async function stopCheckHost(host: CheckHost): Promise<string | undefined> {
    const { child } = host;
    const alreadyExited = child.exitCode !== null || child.signalCode !== null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), STEP_LIMIT_MS); });
    child.stdin?.end();
    const how = await Promise.race([host.gone, late]);
    clearTimeout(timer);
    if (how === "late") child.kill("SIGKILL");
    child.stdout?.destroy();
    child.stderr?.destroy();
    if (alreadyExited) return `the host stopped during the check: ${how}`;
    if (how === "late") return "the check host did not stop: the stop did not finish";
    return child.exitCode === 0 ? undefined : `the check host did not stop: ${how}`;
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

// The page server saves its port under the home once it is up, so the check waits for that and then for an answer.
export async function probePageServer(home: string): Promise<string | undefined> {
    const deadline = Date.now() + PAGE_SERVER_WAIT_MS;
    let port = readSavedPageServerPort(home);
    while (port === undefined) {
        if (Date.now() >= deadline) return "the page server did not record a port";
        await sleep(500);
        port = readSavedPageServerPort(home);
    }
    // Any HTTP answer counts: the page server serves its pages on named routes, so "/" may be a 404 from a live one.
    while (Date.now() < deadline + PAGE_SERVER_WAIT_MS) {
        try {
            await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) });
            return undefined;
        } catch {
            await sleep(500);
        }
    }
    return "the page server did not answer on its port";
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
