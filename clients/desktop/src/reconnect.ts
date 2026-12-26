import type { HostIdentity, HostStopResult } from "../../../src/host/host-control.ts";
import type { StopWaitTarget } from "../../../src/host/stop-when-idle.ts";

export interface IdleReconnectDeps {
    /** The host socket from the last ready event, or undefined before one. */
    readonly socketPath: string | undefined;
    readonly identity: (socketPath: string) => Promise<HostIdentity | undefined>;
    readonly stop: (
        socketPath: string,
        identity: HostIdentity,
        onWaiting: (waiting: readonly StopWaitTarget[]) => void,
    ) => Promise<HostStopResult>;
    /**
     * Resolves true once the old host stops answering, or false if it still
     * answers when the wait ends. The host reports "stopped" before it closes
     * its socket, so a new host started too early could race it. Defaults to
     * polling the socket for up to five seconds.
     */
    readonly waitGone?: (
        socketPath: string,
        identity: (socketPath: string) => Promise<HostIdentity | undefined>,
    ) => Promise<boolean>;
    /**
     * Resolves true once a host answers that is not `previous` (or any host,
     * when `previous` is undefined), false when the wait ends first. Defaults
     * to polling the socket for up to twenty seconds.
     */
    readonly waitUp?: (
        socketPath: string,
        previous: HostIdentity | undefined,
    ) => Promise<boolean>;
    readonly restart: () => void;
}

export interface IdleReconnectOutcome {
    readonly restarted: boolean;
    readonly waited: boolean;
    readonly reason?: string;
}

type KeptHostResult = Exclude<HostStopResult, { readonly type: "stopped" | "accepted" | "no_answer" }>;

/**
 * Asks the host to stop once its turns end, then starts a fresh one. A host
 * that stopped, or that did not answer, is replaced. A host that refused the
 * stop, abandoned it, cannot be asked, or timed out is left running and
 * connected as it was, so no second host is started beside it.
 */
export async function reconnectWhenIdle(
    deps: IdleReconnectDeps,
): Promise<IdleReconnectOutcome> {
    const { socketPath } = deps;
    // Without a socket there is no host to wait for, so the page is told it restarted at once.
    if (socketPath === undefined) {
        deps.restart();
        return { restarted: true, waited: false };
    }
    const identity = await deps.identity(socketPath).catch(() => undefined);
    if (identity === undefined) return restartAndWait(deps, socketPath, undefined, false);
    let waited = false;
    const result = await deps.stop(socketPath, identity, () => {
        waited = true;
    }).catch((): HostStopResult => ({ type: "no_answer" }));
    if (result.type === "no_answer") {
        return restartAndWait(deps, socketPath, identity, waited);
    }
    if (result.type === "stopped" || result.type === "accepted") {
        const gone = await (deps.waitGone ?? waitForHostGone)(socketPath, deps.identity);
        if (!gone) return { restarted: false, waited, reason: "Vera did not stop in time." };
        return restartAndWait(deps, socketPath, identity, waited);
    }
    return { restarted: false, waited, reason: keptReason(result) };
}

async function restartAndWait(
    deps: IdleReconnectDeps,
    socketPath: string,
    previous: HostIdentity | undefined,
    waited: boolean,
): Promise<IdleReconnectOutcome> {
    deps.restart();
    const up = await (deps.waitUp ?? ((path, before) => waitForNewHost(path, before, deps.identity)))(socketPath, previous);
    return up
        ? { restarted: true, waited }
        : { restarted: true, waited, reason: "Vera did not start again in time." };
}

/** Whether `current` is a host other than `previous`. Any host counts when `previous` is undefined. */
export function isNewHost(previous: HostIdentity | undefined, current: HostIdentity): boolean {
    return previous === undefined
        || previous.pid !== current.pid
        || previous.started_at !== current.started_at;
}

export interface HostWaitClock {
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly timeoutMs?: number;
}

const HOST_START_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 100;

/**
 * Polls the socket until a host answers as someone other than `previous`. An
 * old host that is still answering does not count.
 */
export async function waitForNewHost(
    socketPath: string,
    previous: HostIdentity | undefined,
    identity: (socketPath: string) => Promise<HostIdentity | undefined>,
    clock: HostWaitClock = {},
): Promise<boolean> {
    const now = clock.now ?? Date.now;
    const sleep = clock.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const deadline = now() + (clock.timeoutMs ?? HOST_START_TIMEOUT_MS);
    while (now() < deadline) {
        const current = await identity(socketPath).catch(() => undefined);
        if (current !== undefined && isNewHost(previous, current)) return true;
        await sleep(POLL_INTERVAL_MS);
    }
    return false;
}

async function waitForHostGone(
    socketPath: string,
    identity: (socketPath: string) => Promise<HostIdentity | undefined>,
): Promise<boolean> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
        if (await identity(socketPath).catch(() => undefined) === undefined) {
            return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
}

function keptReason(result: KeptHostResult): string {
    switch (result.type) {
        case "refused":
        case "abandoned":
            return result.message;
        case "unsupported":
            return "This host cannot wait for its turns to end.";
        case "timed_out":
            return "Vera did not stop in time.";
    }
}
