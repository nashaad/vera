import {
    chmodSync,
    closeSync,
    fchmodSync,
    existsSync,
    mkdirSync,
    openSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { signalVerifiedProcessGroup } from "../process-group.ts";
import { runtimePath } from "../release/runtime-path.ts";
import { sidecarGuardRelativePath } from "../sidecar-guard-path.ts";
import { backgroundWindowsSpawnOptions } from "../windows-background-spawn.ts";
import type { OwnedSidecarContribution } from "../extensions/contribution-set.ts";

export const SIDECAR_BASE_BACKOFF_MS = 1_000;
export const SIDECAR_MAX_BACKOFF_MS = 60_000;
export const SIDECAR_HEALTHY_RUN_MS = 60_000;
export const SIDECAR_FAILURE_WINDOW_MS = 5 * 60_000;
export const SIDECAR_FAILURES_BEFORE_QUARANTINE = 5;
export const SIDECAR_STOP_GRACE_MS = 1_800;
const SIDECAR_FORCE_WAIT_MS = 200;

export type SidecarState =
    | "starting"
    | "running"
    | "backoff"
    | "quarantined"
    | "stopped";

export interface SidecarStatus {
    readonly sidecarId: string;
    readonly extensionId: string;
    readonly state: SidecarState;
    readonly pid: number | null;
    readonly failures: number;
    readonly lastError: string | null;
    readonly nextRetryInMs: number | null;
    readonly logPath: string;
}

interface SidecarTiming {
    readonly baseBackoffMs: number;
    readonly maxBackoffMs: number;
    readonly healthyRunMs: number;
    readonly failureWindowMs: number;
    readonly failuresBeforeQuarantine: number;
    readonly stopGraceMs: number;
}

const DEFAULT_TIMING: SidecarTiming = {
    baseBackoffMs: SIDECAR_BASE_BACKOFF_MS,
    maxBackoffMs: SIDECAR_MAX_BACKOFF_MS,
    healthyRunMs: SIDECAR_HEALTHY_RUN_MS,
    failureWindowMs: SIDECAR_FAILURE_WINDOW_MS,
    failuresBeforeQuarantine: SIDECAR_FAILURES_BEFORE_QUARANTINE,
    stopGraceMs: SIDECAR_STOP_GRACE_MS,
};

export interface SupervisedSidecarOptions {
    readonly sidecar: OwnedSidecarContribution;
    readonly socketPath: string;
    readonly logPath: string;
    readonly guardPath?: string;
    readonly timing?: Partial<SidecarTiming>;
    readonly now?: () => number;
    readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly random?: () => number;
    readonly onStateChange?: (status: SidecarStatus) => void;
}

export class SupervisedSidecar {
    readonly sidecarId: string;

    private readonly sidecar: OwnedSidecarContribution;
    private readonly socketPath: string;
    private readonly logPath: string;
    private readonly guardPath: string;
    private readonly timing: SidecarTiming;
    private readonly clock: () => number;
    private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    private readonly random: () => number;
    private readonly onStateChange: (status: SidecarStatus) => void;

    private controller: AbortController | null = null;
    private loop: Promise<void> | null = null;
    private child: RunningChild | null = null;
    private stopping = false;
    private state: SidecarState = "stopped";
    private consecutiveFailures = 0;
    private failureTimes: number[] = [];
    private lastError: string | null = null;
    private nextRetryInMs: number | null = null;

    constructor(options: SupervisedSidecarOptions) {
        this.sidecar = options.sidecar;
        this.sidecarId = options.sidecar.id;
        this.socketPath = options.socketPath;
        this.logPath = options.logPath;
        this.guardPath = options.guardPath ?? defaultGuardPath();
        this.timing = { ...DEFAULT_TIMING, ...options.timing };
        this.clock = options.now ?? (() => Date.now());
        this.sleep = options.sleep ?? defaultSleep;
        this.random = options.random ?? Math.random;
        this.onStateChange = options.onStateChange ?? ((): void => undefined);
    }

    status(): SidecarStatus {
        return {
            sidecarId: this.sidecarId,
            extensionId: this.sidecar.extensionId,
            state: this.state,
            pid: this.child?.pid ?? null,
            failures: this.consecutiveFailures,
            lastError: this.lastError,
            nextRetryInMs: this.nextRetryInMs,
            logPath: this.logPath,
        };
    }

    start(): void {
        if (this.loop !== null) {
            return;
        }
        this.stopping = false;
        this.controller = new AbortController();
        this.loop = this.supervise(this.controller.signal);
    }

    async stop(): Promise<void> {
        this.stopping = true;
        this.controller?.abort();
        const loop = this.loop;
        this.loop = null;
        this.controller = null;
        const child = this.child;
        if (child !== null && !child.done) {
            child.closeInput();
            const grace = new AbortController();
            await Promise.race([
                child.exited,
                this.sleep(this.timing.stopGraceMs, grace.signal),
            ]);
            grace.abort();
            if (!child.done) {
                child.forceStop();
                const force = new AbortController();
                await Promise.race([
                    child.exited,
                    this.sleep(SIDECAR_FORCE_WAIT_MS, force.signal),
                ]);
                force.abort();
            }
        }
        if (loop !== null) {
            if (child === null || child.done) await loop.catch(() => undefined);
            else void loop.catch(() => undefined);
        }
        this.enter("stopped");
    }

    private async supervise(signal: AbortSignal): Promise<void> {
        try {
            await this.superviseLoop(signal);
        } catch (error) {
            this.lastError = errorMessage(error);
            this.enterUnconditionally("quarantined");
        }
    }

    private async superviseLoop(signal: AbortSignal): Promise<void> {
        while (!signal.aborted) {
            this.enter("starting");
            const startedAt = this.clock();
            const outcome = await this.runChild(signal);
            this.child = null;
            if (signal.aborted || this.stopping) {
                return;
            }
            if (!this.sidecar.definition.restart) {
                if (outcome === null) {
                    this.enter("stopped");
                } else {
                    this.lastError = outcome;
                    this.enter("quarantined");
                }
                return;
            }
            this.noteFailure(
                outcome ?? "sidecar exited cleanly before it was stopped",
            );

            if (this.ranLongEnough(startedAt)) {
                this.resetFailureLadder();
            }
            if (this.shouldQuarantine()) {
                this.enter("quarantined");
                return;
            }
            const delay = this.backoffMs();
            this.nextRetryInMs = delay;
            this.enter("backoff");
            await this.sleep(delay, signal);
            this.nextRetryInMs = null;
        }
    }

    private async runChild(signal: AbortSignal): Promise<string | null> {
        const definition = this.sidecar.definition;
        const cwd = definition.cwd === undefined
            ? this.sidecar.extensionDirectory
            : resolve(this.sidecar.extensionDirectory, definition.cwd);
        if (!existsSync(this.guardPath)) {
            throw new Error(`sidecar guard is missing at ${this.guardPath}; build the guard for this checkout`);
        }
        const log = openLog(this.logPath);
        let child: RunningChild;
        try {
            child = spawnChild({
                guardPath: this.guardPath,
                command: definition.command,
                cwd,
                env: {
                    ...process.env,
                    ...definition.env,
                    VERA_SOCKET: this.socketPath,
                },
                log,
                onStarted: () => {
                    if (this.controller !== null && !this.controller.signal.aborted) this.enter("running");
                },
            });
        } catch (error) {
            closeSync(log);
            throw error;
        }
        this.child = child;
        if (child.pid !== null) {
            this.enter("running");
        }
        let outcome: ChildOutcome;
        try {
            outcome = await child.exited;
        } finally {
            closeSync(log);
        }
        if (signal.aborted || this.stopping) {
            return null;
        }
        if (outcome.error !== null) {
            return `sidecar failed to spawn: ${outcome.error}`;
        }
        if (outcome.signal !== null) {
            return `sidecar was killed by ${outcome.signal}`;
        }
        return outcome.code === 0
            ? null
            : `sidecar exited with code ${outcome.code}`;
    }

    private noteFailure(message: string): void {
        this.lastError = message;
        this.consecutiveFailures += 1;
        const now = this.clock();
        this.failureTimes.push(now);
        this.failureTimes = this.failureTimes.filter(
            (at) => now - at <= this.timing.failureWindowMs,
        );
    }

    private resetFailureLadder(): void {
        this.consecutiveFailures = 1;
        this.failureTimes = [];
    }

    private ranLongEnough(startedAt: number): boolean {
        return this.clock() - startedAt >= this.timing.healthyRunMs;
    }

    private shouldQuarantine(): boolean {
        return this.failureTimes.length >= this.timing.failuresBeforeQuarantine;
    }

    private backoffMs(): number {
        const step = Math.min(
            this.timing.maxBackoffMs,
            this.timing.baseBackoffMs
                * 2 ** Math.max(0, this.consecutiveFailures - 1),
        );
        return Math.max(1, Math.floor(this.random() * step));
    }

    private enter(state: SidecarState): void {
        if (this.state === state) {
            return;
        }
        this.enterUnconditionally(state);
    }

    private enterUnconditionally(state: SidecarState): void {
        this.state = state;
        try {
            this.onStateChange(this.status());
        } catch {
        }
    }
}

export interface SidecarRuntimeOptions {
    readonly sidecars: readonly OwnedSidecarContribution[];
    readonly socketPath: string;
    readonly logDirectory: string;
    readonly guardPath?: string;
    readonly timing?: Partial<SidecarTiming>;
    readonly onStateChange?: (status: SidecarStatus) => void;
}

export interface SidecarRuntime {
    statuses(): readonly SidecarStatus[];
    close(): Promise<void>;
}

export function startSidecarRuntime(
    options: SidecarRuntimeOptions,
): SidecarRuntime {
    const supervised: SupervisedSidecar[] = [];
    for (const sidecar of options.sidecars) {
        const task = new SupervisedSidecar({
            sidecar,
            socketPath: options.socketPath,
            logPath: join(
                options.logDirectory,
                `${sidecar.id.replaceAll("/", ".")}.log`,
            ),
            ...(options.guardPath === undefined ? {} : { guardPath: options.guardPath }),
            ...(options.timing === undefined ? {} : { timing: options.timing }),
            ...(options.onStateChange === undefined
                ? {}
                : { onStateChange: options.onStateChange }),
        });
        supervised.push(task);
        task.start();
    }

    return {
        statuses(): readonly SidecarStatus[] {
            return supervised.map((task) => task.status());
        },
        async close(): Promise<void> {
            await Promise.all(supervised.map((task) => task.stop()));
        },
    };
}

export function startSidecarRuntimeIfNeeded(
    options: SidecarRuntimeOptions,
): SidecarRuntime | null {
    return options.sidecars.length === 0 ? null : startSidecarRuntime(options);
}

interface ChildOutcome {
    readonly code: number | null;
    readonly signal: string | null;
    readonly error: string | null;
}

interface RunningChild {
    readonly pid: number | null;
    readonly exited: Promise<ChildOutcome>;
    readonly done: boolean;
    closeInput(): void;
    forceStop(): void;
}

interface SpawnChildOptions {
    readonly guardPath: string;
    readonly command: readonly string[];
    readonly cwd: string;
    readonly env: Record<string, string | undefined>;
    readonly log: number;
    readonly onStarted: () => void;
}

function defaultGuardPath(): string {
    const relative = sidecarGuardRelativePath(process.platform, process.arch);
    const checkoutRoot = fileURLToPath(new URL("../../", import.meta.url));
    return runtimePath(resolve(checkoutRoot, relative), relative);
}

function spawnChild(options: SpawnChildOptions): RunningChild {
    const startedAt = new Date().toISOString();
    const child = spawn(options.guardPath, ["--report-pid", "--", ...options.command], {
        cwd: options.cwd,
        env: options.env,
        stdio: ["pipe", options.log, options.log, "pipe"],
        ...backgroundWindowsSpawnOptions(),
    });
    child.stdin?.on("error", () => undefined);
    let sidecarPid: number | null = null;
    let pidBuffer = "";
    const pidStream = child.stdio[3];
    pidStream?.on("error", () => undefined);
    pidStream?.on("data", (chunk: Buffer) => {
        if (sidecarPid !== null) return;
        pidBuffer += chunk.toString("utf8");
        if (pidBuffer.length > 64) {
            pidStream.destroy();
            return;
        }
        const newline = pidBuffer.indexOf("\n");
        if (newline < 0) return;
        const reported = pidBuffer.slice(0, newline);
        if (!/^[1-9][0-9]*$/.test(reported)) return;
        const pid = Number(reported);
        if (!Number.isSafeInteger(pid)) return;
        sidecarPid = pid;
        options.onStarted();
    });
    let done = false;
    const exited = new Promise<ChildOutcome>((resolveOutcome) => {
        let settled = false;
        const settle = (outcome: ChildOutcome): void => {
            if (settled) return;
            settled = true;
            done = true;
            resolveOutcome(outcome);
        };
        child.once("error", (error) =>
            settle({ code: null, signal: null, error: error.message }));
        child.once("close", (code, signal) =>
            settle({ code, signal, error: null }));
    });
    return {
        get pid(): number | null {
            return sidecarPid ?? (process.platform === "win32" ? child.pid ?? null : null);
        },
        exited,
        get done(): boolean {
            return done;
        },
        closeInput(): void {
            child.stdin?.end();
        },
        forceStop(): void {
            if (done) return;
            if (process.platform !== "win32" && sidecarPid !== null) {
                signalVerifiedProcessGroup({ pid: sidecarPid, started_at: startedAt }, "SIGKILL");
            }
            try {
                child.kill("SIGKILL");
            } catch {
            }
        },
    };
}

function openLog(path: string): number {
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    const file = openSync(path, "a", 0o600);
    fchmodSync(file, 0o600);
    return file;
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        timer.unref?.();
        const onAbort = (): void => {
            clearTimeout(timer);
            resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
