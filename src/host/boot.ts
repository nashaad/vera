import { HostReplacementBusyError, HostStartDeadlineError } from "./discovery.ts";
import {
    HostBuildMismatchError,
    HostLockUnreadableError,
    HostProtocolMismatchError,
    HostUnresponsiveError,
    type HostLockRecord,
} from "./lockfile.ts";

function isDiscoveryRefusal(error: unknown): boolean {
    return error instanceof HostReplacementBusyError
        || error instanceof HostBuildMismatchError
        || error instanceof HostLockUnreadableError
        || error instanceof HostProtocolMismatchError
        || error instanceof HostUnresponsiveError;
}

export type BootStatus = "ok" | "fixed" | "warn" | "failed";
// "single" runs the host as one process with no session workers.
export type HostMode = "default" | "single";

export interface BootCheck {
    readonly label: string;
    readonly status: BootStatus;
    readonly detail?: string;
}

export interface BootInspection {
    // The Vera home this boot serves; always shown first.
    readonly home: string;
    // Set when the home's filesystem cannot host Vera, such as a Windows drive under WSL.
    readonly homeProblem?: string;
    // A host answered on this home's socket.
    readonly hostAnswers: boolean;
    readonly lock: "absent" | "live" | "stale" | "damaged";
    // When the lock was written, so a host that is still starting is not mistaken for an intruder.
    readonly hostStartedAt?: string;
    // Vera processes for this home with no answering host behind them.
    readonly orphans: number;
    // Processes that may belong to this home but could not be proven to.
    readonly unproven: number;
    // One line per unidentified process, with any session files it holds open.
    readonly unknownProcesses?: readonly string[];
    // A message when the active release cannot run; undefined when it can or when no release is installed.
    readonly releaseProblem?: string;
    readonly bootLoop: boolean;
    // A fault no repair here can fix, such as a refused config or an unusable home; boot reports it as it is.
    readonly startBlocker?: { readonly label: string; readonly error: Error };
}

export interface RecoveryResult {
    readonly ok: boolean;
    // False when there was nothing to repair.
    readonly changed?: boolean;
    readonly lines: readonly string[];
}

export interface BootHostIdentity {
    readonly pid: number;
    readonly started_at: string;
}

export interface BootDependencies {
    // Cheap test for a published, live host; when true the full inspection is skipped.
    hostPublished?(): Promise<boolean | HostLockRecord | undefined>;
    hostAnswer(): Promise<BootHostIdentity | undefined>;
    inspect(): Promise<BootInspection>;
    now?(): number;
    wait?(delayMs: number): Promise<void>;
    adopt?(): Promise<HostLockRecord | undefined>;
    // Backs up records, stops this home's leftover processes and clears stale runtime files.
    recover(): Promise<RecoveryResult>;
    start(mode: HostMode, published?: HostLockRecord): Promise<HostLockRecord>;
    launchedHostRunning?(): boolean | undefined;
    readPublishedHost?(): Promise<HostLockRecord | undefined>;
    // Moves current to the last known good release; returns its build or undefined when there is none.
    rollback(): Promise<string | undefined>;
    clearBootFailures(): void;
    // Asked only when a live host may be running turns.
    confirm(question: BootQuestion): Promise<boolean>;
    // Last resort: moves the runtime folder aside and starts an empty one.
    stash?(unknownProcesses: readonly string[]): Promise<{ readonly path: string; readonly notCarried: readonly string[] }>;
    restoreStash?(path: string): Promise<void>;
    stopHost?(host: HostLockRecord): Promise<void>;
    render(checks: readonly BootCheck[]): void;
    // Called for each check as it is decided, for clients that draw their own box.
    onCheck?(check: BootCheck): void;
    readonly startupWarnings?: readonly BootCheck[];
    // Run every check and show the box even when a healthy host is already running.
    full?: boolean;
    // Runs the check and repair while no other boot for this home does.
    exclusive?<T>(run: () => Promise<T>): Promise<T>;
}

export interface BootQuestion {
    readonly id: "restart_running_host" | "stop_answering_host" | "stash_runtime" | "keep_fresh_runtime";
    readonly text: string;
}

export class BootFailedError extends Error {
    readonly reason: string;

    constructor(readonly checks: readonly BootCheck[], cause: unknown) {
        super(`Vera could not start a host: ${errorText(cause)}`);
        this.reason = errorText(cause);
        this.name = "BootFailedError";
    }
}

// Starts the resident host. Checks the home first, repairs what it can, and falls
// back to single process mode and then to the previous release before giving up.
export async function bootResidentHost(deps: BootDependencies): Promise<HostLockRecord> {
    const checks = new CheckList(deps.onCheck);
    checks.push(...deps.startupWarnings ?? []);
    let rendered = false;
    const reporting: BootDependencies = {
        ...deps,
        render: (items) => { rendered = true; deps.render(items); },
    };
    try {
        if (deps.full !== true) {
            const host = await publishedHost(reporting);
            if (host !== undefined) return host;
        }
        if (deps.exclusive === undefined) return await bootChecked(reporting, false, checks);
        return await deps.exclusive(() => bootChecked(reporting, true, checks));
    } finally {
        if (!rendered && (deps.startupWarnings?.length ?? 0) > 0) deps.render(checks);
    }
}

async function publishedHost(deps: BootDependencies): Promise<HostLockRecord | undefined> {
    if (deps.hostPublished === undefined) return undefined;
    const published = await deps.hostPublished().catch(() => undefined);
    if (!published) return undefined;
    try {
        return await deps.start("default", typeof published === "object" ? published : undefined);
    } catch (error) {
        if (isDiscoveryRefusal(error)) throw error;
        return undefined;
    }
}

async function bootChecked(deps: BootDependencies, locked: boolean, checks: CheckList): Promise<HostLockRecord> {
    // Another boot may have finished while this one waited for the lock.
    if (locked && deps.full !== true) {
        const host = await publishedHost(deps);
        if (host !== undefined) return host;
    }
    const inspection = await deps.inspect();
    const healthy = inspection.hostAnswers && inspection.lock === "live";
    const missingLock = inspection.hostAnswers && inspection.lock === "absent";
    if (!healthy && inspection.startBlocker !== undefined) {
        const { label, error } = inspection.startBlocker;
        checks.push(...describe(inspection), { label, status: "failed", detail: errorText(error).split("\n")[0]! });
        if (deps.full === true) deps.render(checks);
        throw error;
    }
    if (missingLock) {
        const host = await waitForPublishedHost(deps);
        if (host !== undefined) {
            if (deps.full === true) {
                checks.push(...describe({ ...inspection, lock: "live" }));
                checks.push({ label: "Host", status: "ok", detail: `PID ${host.pid}${host.build_id === undefined ? "" : `, build ${host.build_id}`}` });
                deps.render(checks);
            }
            return host;
        }
    }
    let approvedHost: BootHostIdentity | undefined;
    if (!healthy && !missingLock) {
        const late = await waitForColdStartHost(deps, inspection);
        if (late !== undefined) {
            if (deps.full === true) {
                checks.push(...describe({ ...inspection, hostAnswers: true }));
                checks.push({ label: "Host", status: "ok", detail: `PID ${late.pid}${late.build_id === undefined ? "" : `, build ${late.build_id}`}` });
                deps.render(checks);
            }
            return late;
        }
    }
    if (healthy) {
        try {
            const host = await deps.start("default");
            if (deps.full === true) {
                checks.push(...describe(inspection));
                checks.push({ label: "Host", status: "ok", detail: `PID ${host.pid}${host.build_id === undefined ? "" : `, build ${host.build_id}`}` });
                deps.render(checks);
            }
            return host;
        } catch (error) {
            if (isDiscoveryRefusal(error)) throw error;
            checks.push({ label: "Running host", status: "failed", detail: errorText(error) });
            const answeringHost = await deps.hostAnswer();
            if (!await deps.confirm({ id: "restart_running_host", text: "The running Vera host is not responding properly. Stop it and start a fresh one?" })) {
                deps.render(checks);
                throw new BootFailedError(checks, error);
            }
            approvedHost = answeringHost;
        }
    } else {
        checks.push(...describe(inspection).filter((check) => !missingLock || check.label !== "Host lock"));
    }

    if (missingLock) {
        await recoverInto(deps, checks, { missingLock: true });
    } else if (!healthy && needsRepair(inspection)) {
        if (deps.adopt !== undefined && inspection.releaseProblem === undefined && !inspection.bootLoop) {
            try {
                const adopted = await deps.adopt();
                if (adopted !== undefined) {
                    if (deps.full === true) {
                        checks.push({ label: "Session processes", status: "fixed", detail: "Adopted by the new host" });
                        checks.push({ label: "Host", status: "ok", detail: `PID ${adopted.pid}${adopted.build_id === undefined ? "" : `, build ${adopted.build_id}`}` });
                        deps.render(checks);
                    }
                    return adopted;
                }
            } catch (error) {
                if (isDiscoveryRefusal(error)) throw error;
                if (deps.full === true) {
                    checks.push({ label: "Session processes", status: "warn", detail: errorText(error) });
                }
            }
        }
        await recoverInto(deps, checks);
    } else if (healthy) {
        await recoverInto(deps, checks, { approvedHost });
    }
    if (inspection.releaseProblem !== undefined) {
        await rollbackInto(deps, checks);
    }

    let lastError: unknown;
    const attempts: Array<{ mode: HostMode; label: string }> = [
        { mode: "default", label: "Host start" },
        { mode: "single", label: "Host start, single process" },
    ];
    for (const attempt of attempts) {
        try {
            const host = await deps.start(attempt.mode);
            checks.push({ label: attempt.label, status: "ok", detail: `PID ${host.pid}${host.build_id === undefined ? "" : `, build ${host.build_id}`}` });
            if (deps.full === true || checks.some((check) => check.status !== "ok")) deps.render(checks);
            return host;
        } catch (error) {
            if (isDiscoveryRefusal(error)) throw error;
            lastError = error;
            let late: HostLockRecord | undefined;
            if (approvedHost === undefined && error instanceof HostStartDeadlineError) {
                if (deps.launchedHostRunning?.() !== undefined) {
                    late = await waitForLaunchedHost({
                        launchedHostRunning: () => deps.launchedHostRunning?.(),
                        readPublishedHost: async () => deps.readPublishedHost?.(),
                        now: deps.now,
                        wait: deps.wait,
                    });
                }
                if (late === undefined && deps.launchedHostRunning?.() !== true) {
                    late = await waitForColdStartHost(deps, await deps.inspect());
                }
            }
            if (late !== undefined) {
                checks.push({ label: attempt.label, status: "ok", detail: `PID ${late.pid}, finished starting after the wait` });
                if (deps.full === true || checks.some((check) => check.status !== "ok")) deps.render(checks);
                return late;
            }
            checks.push({ label: attempt.label, status: "failed", detail: errorText(error) });
            await recoverInto(deps, checks);
        }
    }
    if (inspection.releaseProblem === undefined && await rollbackInto(deps, checks)) {
        try {
            const host = await deps.start("single");
            checks.push({ label: "Host start, previous release", status: "ok", detail: `PID ${host.pid}` });
            deps.render(checks);
            return host;
        } catch (error) {
            if (isDiscoveryRefusal(error)) throw error;
            lastError = error;
            checks.push({ label: "Host start, previous release", status: "failed", detail: errorText(error) });
        }
    }
    const fresh = await startFromStash(deps, checks, inspection, lastError);
    if (fresh !== undefined) return fresh;
    deps.render(checks);
    throw new BootFailedError(checks, lastError);
}

// Every other step failed. With the user's consent the runtime folder is stashed and a host
// starts in an empty one; the user then keeps it or rolls the stash back.
async function startFromStash(
    deps: BootDependencies,
    checks: BootCheck[],
    inspection: BootInspection,
    cause: unknown,
): Promise<HostLockRecord | undefined> {
    if (deps.stash === undefined || deps.restoreStash === undefined) return undefined;
    const unknown = inspection.unknownProcesses ?? [];
    const before = [
        `Vera could not start with its current runtime folder${cause === undefined ? "." : `: ${errorText(cause)}`}`,
        ...(unknown.length === 0 ? [] : ["These processes could not be identified and will be left running:", ...unknown.map((line) => `  ${line}`)]),
        "Move the runtime folder to a stash and start fresh? The inbox, schedules and session blocks are copied over, and the stash can be put back.",
    ].join("\n");
    if (!await deps.confirm({ id: "stash_runtime", text: before })) {
        checks.push({ label: "Fresh runtime", status: "warn", detail: "declined; nothing was moved" });
        return undefined;
    }
    let stash: { readonly path: string; readonly notCarried: readonly string[] };
    try {
        stash = await deps.stash(unknown);
    } catch (error) {
        checks.push({ label: "Fresh runtime", status: "failed", detail: errorText(error) });
        return undefined;
    }
    checks.push({
        label: "Fresh runtime",
        status: "fixed",
        detail: `stashed to ${stash.path}${stash.notCarried.length === 0 ? "" : `; left in the stash: ${stash.notCarried.join(", ")}`}`,
    });
    for (const mode of ["default", "single"] as const) {
        let host: HostLockRecord;
        try {
            host = await deps.start(mode);
        } catch (error) {
            if (isDiscoveryRefusal(error)) throw error;
            checks.push({ label: `Host start on fresh runtime${mode === "single" ? ", single process" : ""}`, status: "failed", detail: errorText(error) });
            continue;
        }
        checks.push({ label: `Host start on fresh runtime${mode === "single" ? ", single process" : ""}`, status: "ok", detail: `PID ${host.pid}` });
        const keep = await deps.confirm({
            id: "keep_fresh_runtime",
            text: `Vera started on a fresh runtime folder (host PID ${host.pid}). Keep it? Answer no to stop this host and put the stash back.`,
        });
        if (keep) {
            checks.push({ label: "Stash", status: "ok", detail: `kept at ${stash.path}` });
            deps.render(checks);
            return host;
        }
        await rollBackStash(deps, checks, stash.path, host);
        deps.render(checks);
        throw new BootFailedError(checks, new Error("The fresh runtime was rolled back at your request."));
    }
    await rollBackStash(deps, checks, stash.path, undefined);
    return undefined;
}

async function rollBackStash(
    deps: BootDependencies,
    checks: BootCheck[],
    path: string,
    host: HostLockRecord | undefined,
): Promise<void> {
    try {
        if (host !== undefined) await deps.stopHost?.(host);
        await deps.restoreStash!(path);
        checks.push({ label: "Stash", status: "warn", detail: "rolled back; the runtime folder is as it was" });
    } catch (error) {
        checks.push({ label: "Stash", status: "failed", detail: `could not roll back: ${errorText(error)}; it is still at ${path}` });
    }
}

async function waitForPublishedHost(deps: BootDependencies): Promise<HostLockRecord | undefined> {
    const now = deps.now ?? (() => performance.now());
    const wait = deps.wait ?? ((delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs)));
    const deadline = now() + 3_000;
    for (;;) {
        const host = await publishedHost(deps);
        if (host !== undefined) return host;
        const remaining = deadline - now();
        if (remaining <= 0) return undefined;
        await wait(Math.min(100, remaining));
    }
}

export interface LaunchedHostWaitDependencies {
    launchedHostRunning(): boolean | undefined;
    readPublishedHost(): Promise<HostLockRecord | undefined>;
    now?(): number;
    wait?(delayMs: number): Promise<void>;
}

export async function waitForLaunchedHost(deps: LaunchedHostWaitDependencies): Promise<HostLockRecord | undefined> {
    const now = deps.now ?? (() => performance.now());
    const wait = deps.wait ?? ((delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs)));
    const deadline = now() + COLD_START_GRACE_MS;
    while (deps.launchedHostRunning() === true) {
        try {
            const host = await deps.readPublishedHost();
            if (host !== undefined) return host;
        } catch (error) {
            if (isDiscoveryRefusal(error)) throw error;
        }
        if (deps.launchedHostRunning() !== true) return undefined;
        const remaining = deadline - now();
        if (remaining <= 0) return undefined;
        await wait(Math.min(100, remaining));
    }
    return undefined;
}

// A cold start can outlast the first wait. A lock published moments ago belongs
// to a host that is still starting; one older than this is running but unreachable.
const COLD_START_GRACE_MS = 30_000;

async function waitForColdStartHost(deps: BootDependencies, inspection: BootInspection): Promise<HostLockRecord | undefined> {
    if (inspection.lock !== "live" || inspection.hostStartedAt === undefined) return undefined;
    const startedAt = Date.parse(inspection.hostStartedAt);
    if (Number.isNaN(startedAt) || Date.now() - startedAt >= COLD_START_GRACE_MS) return undefined;
    if (inspection.hostAnswers) return publishedHost(deps);
    const now = deps.now ?? (() => performance.now());
    const wait = deps.wait ?? ((delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs)));
    const deadline = now() + COLD_START_GRACE_MS;
    for (;;) {
        const identity = await deps.hostAnswer();
        if (identity !== undefined && identity.started_at === inspection.hostStartedAt) {
            const host = await publishedHost(deps);
            if (host !== undefined) return host;
        }
        const remaining = deadline - now();
        if (remaining <= 0) return undefined;
        await wait(Math.min(100, remaining));
    }
}

function needsRepair(inspection: BootInspection): boolean {
    return inspection.orphans > 0 || inspection.lock === "stale" || inspection.lock === "damaged"
        || (inspection.lock === "live" && !inspection.hostAnswers) || inspection.bootLoop;
}

class CheckList extends Array<BootCheck> {
    constructor(private readonly onCheck?: (check: BootCheck) => void) {
        super();
    }

    override push(...items: BootCheck[]): number {
        for (const item of items) this.onCheck?.(item);
        return super.push(...items);
    }

    static override get [Symbol.species](): ArrayConstructor {
        return Array;
    }
}

function describe(inspection: BootInspection): BootCheck[] {
    const checks: BootCheck[] = [inspection.homeProblem === undefined
        ? { label: "Vera home", status: "ok", detail: inspection.home }
        : { label: "Vera home", status: "failed", detail: inspection.homeProblem }];
    checks.push(inspection.releaseProblem === undefined
        ? { label: "Release", status: "ok" }
        : { label: "Release", status: "failed", detail: inspection.releaseProblem });
    const lock: Record<BootInspection["lock"], BootCheck> = {
        absent: inspection.hostAnswers
            ? { label: "Host lock", status: "failed", detail: "missing while a host answers" }
            : { label: "Host lock", status: "ok", detail: "no host running" },
        live: { label: "Host lock", status: inspection.hostAnswers ? "ok" : "failed", detail: inspection.hostAnswers ? undefined : "names a live process that does not answer" },
        stale: { label: "Host lock", status: "failed", detail: "names a process that has exited" },
        damaged: { label: "Host lock", status: "failed", detail: "unreadable" },
    };
    checks.push(lock[inspection.lock]);
    checks.push(inspection.orphans === 0
        ? { label: "Leftover processes", status: "ok" }
        : { label: "Leftover processes", status: "failed", detail: `${inspection.orphans} Vera process${inspection.orphans === 1 ? "" : "es"} for this home with no working host` });
    if (inspection.unproven > 0) {
        checks.push({ label: "Unidentified processes", status: "warn", detail: `${inspection.unproven} could not be proven to belong to this home and were left alone` });
    }
    if (inspection.bootLoop) {
        checks.push({ label: "Recent start failures", status: "failed", detail: "the host exited during startup more than once" });
    }
    return checks;
}

async function recoverInto(
    deps: BootDependencies,
    checks: BootCheck[],
    options: {
        readonly approvedHost?: BootHostIdentity;
        readonly missingLock?: boolean;
    } = {},
): Promise<void> {
    let approved = options.approvedHost;
    for (;;) {
        const host = await deps.hostAnswer();
        if (host === undefined || (host.pid === approved?.pid && host.started_at === approved.started_at)) break;
        if (options.missingLock === true) {
            checks.push({ label: "Host lock", status: "failed", detail: `missing while host PID ${host.pid} answers` });
        }
        const text = options.missingLock === true
            ? `Vera host PID ${host.pid} is running but its lock file is missing. Stop it and start a fresh one?`
            : `Vera host PID ${host.pid} is running. Stop it and start a fresh one?`;
        if (!await deps.confirm({ id: "stop_answering_host", text })) {
            deps.render(checks);
            throw new BootFailedError(checks, new Error(`Host PID ${host.pid} was left running. Run vera host reset to reset this home.`));
        }
        approved = host;
    }
    deps.clearBootFailures();
    try {
        const result = await deps.recover();
        checks.push({
            label: "Recovery",
            status: !result.ok ? "warn" : result.changed === false ? "ok" : "fixed",
            ...(result.lines.length === 0 ? {} : { detail: result.lines.join(" ") }),
        });
    } catch (error) {
        checks.push({ label: "Recovery", status: "warn", detail: errorText(error) });
    }
}

async function rollbackInto(deps: BootDependencies, checks: BootCheck[]): Promise<boolean> {
    try {
        const build = await deps.rollback();
        if (build === undefined) return false;
        checks.push({ label: "Previous release", status: "fixed", detail: `current moved back to ${build}` });
        return true;
    } catch (error) {
        checks.push({ label: "Previous release", status: "warn", detail: errorText(error) });
        return false;
    }
}

const MARK: Record<BootStatus, string> = { ok: "[ok]", fixed: "[fixed]", warn: "[warn]", failed: "[fail]" };

export function renderBootBox(checks: readonly BootCheck[], width = 72): string {
    const inner = width - 4;
    const lines: string[] = ["Vera startup check", ""];
    for (const check of checks) {
        lines.push(...wrap(`${MARK[check.status].padEnd(8)}${check.label}${check.detail === undefined ? "" : `: ${check.detail}`}`, inner, 8));
    }
    const failed = checks.some((check) => check.status === "failed") && !checks.some((check) => check.label.startsWith("Host start") && check.status === "ok");
    const repaired = checks.some((check) => check.status === "fixed" || check.status === "failed");
    const recovered = checks.some((check) => check.label === "Recovery");
    lines.push("", failed
        ? recovered
            ? "Vera could not start. Records were backed up under runtime/backups."
            : "Vera could not start. No recovery was run."
        : repaired ? "Vera repaired its startup and is continuing." : "Vera is running.");
    const rule = "─".repeat(width - 2);
    return [`╭${rule}╮`, ...lines.map((line) => `│ ${line.padEnd(inner)} │`), `╰${rule}╯`, ""].join("\n");
}

function wrap(text: string, width: number, indent: number): string[] {
    const out: string[] = [];
    let rest = text;
    let first = true;
    while (rest.length > 0) {
        const room = first ? width : width - indent;
        let cut = rest.length <= room ? rest.length : rest.lastIndexOf(" ", room);
        if (cut <= 0) cut = Math.min(room, rest.length);
        out.push(`${first ? "" : " ".repeat(indent)}${rest.slice(0, cut)}`);
        rest = rest.slice(cut).trimStart();
        first = false;
    }
    return out;
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
