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
     * Resolves once the old host stops answering. The host reports "stopped"
     * before it closes its socket, so a new host started too early could race
     * it. Defaults to polling the socket for up to five seconds.
     */
    readonly waitGone?: (
        socketPath: string,
        identity: (socketPath: string) => Promise<HostIdentity | undefined>,
    ) => Promise<void>;
    readonly restart: () => void;
}

export interface IdleReconnectOutcome {
    readonly restarted: boolean;
    readonly waited: boolean;
    readonly reason?: string;
}

/**
 * Asks the host to stop once its turns end, then starts a fresh one. A host
 * that cannot be asked, or does not answer, is restarted the hard way; the
 * only cost is a turn that was still running.
 */
export async function reconnectWhenIdle(
    deps: IdleReconnectDeps,
): Promise<IdleReconnectOutcome> {
    const { socketPath } = deps;
    if (socketPath === undefined) {
        deps.restart();
        return { restarted: true, waited: false };
    }
    const identity = await deps.identity(socketPath).catch(() => undefined);
    if (identity === undefined) {
        deps.restart();
        return { restarted: true, waited: false };
    }
    let waited = false;
    const result = await deps.stop(socketPath, identity, () => {
        waited = true;
    }).catch((): HostStopResult => ({ type: "no_answer" }));
    if (result.type === "refused" && result.reason === "stop_pending") {
        // Another stop is already taking the host down; a second host now
        // would race it.
        return { restarted: false, waited, reason: result.message };
    }
    if (result.type === "stopped" || result.type === "accepted") {
        await (deps.waitGone ?? waitForHostGone)(socketPath, deps.identity);
        deps.restart();
        return { restarted: true, waited };
    }
    deps.restart();
    return { restarted: true, waited, reason: describeStop(result) };
}

async function waitForHostGone(
    socketPath: string,
    identity: (socketPath: string) => Promise<HostIdentity | undefined>,
): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
        if (await identity(socketPath).catch(() => undefined) === undefined) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

function describeStop(result: HostStopResult): string | undefined {
    switch (result.type) {
        case "stopped":
        case "accepted":
        case "no_answer":
            return undefined;
        case "refused":
        case "abandoned":
            return result.message;
        case "unsupported":
            return "This host cannot wait for its turns to end.";
        case "timed_out":
            return "Vera did not stop in time.";
    }
}
