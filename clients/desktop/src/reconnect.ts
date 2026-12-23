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
    if (socketPath === undefined) return restartNow(deps);
    const identity = await deps.identity(socketPath).catch(() => undefined);
    if (identity === undefined) return restartNow(deps);
    let waited = false;
    const result = await deps.stop(socketPath, identity, () => {
        waited = true;
    }).catch((): HostStopResult => ({ type: "no_answer" }));
    if (result.type === "no_answer") {
        deps.restart();
        return { restarted: true, waited };
    }
    if (result.type === "stopped" || result.type === "accepted") {
        return restartWhenGone(deps, socketPath, waited);
    }
    return { restarted: false, waited, reason: keptReason(result) };
}

function restartNow(deps: IdleReconnectDeps): IdleReconnectOutcome {
    deps.restart();
    return { restarted: true, waited: false };
}

async function restartWhenGone(
    deps: IdleReconnectDeps,
    socketPath: string,
    waited: boolean,
): Promise<IdleReconnectOutcome> {
    const gone = await (deps.waitGone ?? waitForHostGone)(socketPath, deps.identity);
    if (!gone) return { restarted: false, waited, reason: "Vera did not stop in time." };
    deps.restart();
    return { restarted: true, waited };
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
