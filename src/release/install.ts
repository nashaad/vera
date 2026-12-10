import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activateRelease, recoverCurrentJunction } from "./activate.ts";
import { reconcileColdHost } from "./cold-host-reconcile.ts";
import { exitAt } from "./exit-at.ts";
import { smokeCheckRelease } from "./smoke.ts";
import { currentReleaseBuildId, launcherPath } from "./layout.ts";
import type { ReleaseManifest } from "./manifest.ts";
import {
    defaultReadLiveHost,
    handOffUpdate,
    type HandOffOptions,
    type HandOffOutcome,
} from "./handoff.ts";
import {
    assertPrefixMayManageHost,
    defaultEnsureHost,
    recoverInterruptedUpgrade,
    stopLeftoverPoolWorkers,
    type StartHost,
} from "./upgrade.ts";
import { readRecordedWorkers } from "../host/pool/worker-records.ts";
import { veraHomeDirectory } from "../profile-paths.ts";
import { verifyPackedRelease } from "./verify.ts";
import { targetPidIsAncestor } from "../host/process-ancestry.ts";
import type { HostLockRecord } from "../host/lockfile.ts";
import { stopResidentHostWhenIdle, type StopWhenIdleOptions, type StopWhenIdleOutcome } from "../host/force-stop.ts";
import { processIsAlive } from "../host/process-identity.ts";
import { cliHostRequester } from "../host/requester.ts";

export interface PackedInstallRelease {
    readonly releaseRoot: string;
    readonly manifest: ReleaseManifest;
}

export interface InstallReleaseOptions {
    readonly prefix: string;
    readonly pack: () => Promise<PackedInstallRelease>;
    readonly verify?: (releaseRoot: string) => void;
    readonly readLiveHost?: () => Promise<HostLockRecord | undefined>;
    readonly handOff?: (options: HandOffOptions) => Promise<HandOffOutcome>;
    readonly report?: (line: string) => void;
    // Set to keep the old in-place hand-off; the default stops the host, moves current and leaves the start to the next vera.
    readonly hotHandOff?: boolean;
    readonly stopHost?: (options: StopWhenIdleOptions) => Promise<StopWhenIdleOutcome | undefined>;
    readonly isAlive?: (pid: number) => boolean;
    // How long a host that has stopped answering gets to be gone before the update counts it as still running.
    readonly hostExitWaitMs?: number;
    // The check that a release starts, run before current moves. Returns the problem, or undefined when it starts.
    readonly selfCheck?: (releaseRoot: string, signal?: AbortSignal) => Promise<string | undefined>;
    // Set when the caller already ran checkBeforeSwitch on this release, as `vera update` does before it touches the app.
    readonly checked?: boolean;
}

export interface ActivatedInstall {
    readonly kind: "activated";
    readonly buildId: string;
    readonly releaseRoot: string;
    readonly launcher: string;
    readonly fromBuildId: string | null;
}

export type InstallOutcome = ActivatedInstall | HandOffOutcome;

// Stopping the host from inside one of its sessions would end the command too, so that case keeps the hand-off.
export function isHotUpdate(live: HostLockRecord, hotHandOff?: boolean): boolean {
    return hotHandOff ?? (targetPidIsAncestor(live.pid) === true || process.env.VERA_HOT_UPDATE === "1");
}

// True when moving to buildId stops the running host and waits for its turns first.
export function updateStopsHost(live: HostLockRecord | undefined, buildId: string): live is HostLockRecord {
    return live !== undefined && live.build_id !== buildId && !isHotUpdate(live);
}

const startHostForInstall: StartHost = (releaseRoot, recorder) =>
    defaultEnsureHost(releaseRoot, { operation: "install", recorder });

// Written in a release whose check failed. apply-on-start skips such a build.
export const FAILED_CHECK_FILE = "failed-check";

// Proves the release starts before any link names it. The release runs from its own folder, so the check never
// touches current, the running host or the user's home. A build that fails is marked and refused; nothing changes.
// A build that is already current passed this check when it was installed, so a rerun after a crash skips it.
export async function checkBeforeSwitch(
    releaseRoot: string,
    buildId: string,
    fromBuildId: string | null,
    selfCheck: (releaseRoot: string, signal?: AbortSignal) => Promise<string | undefined> = smokeCheckRelease,
    signal?: AbortSignal,
): Promise<void> {
    if (fromBuildId === buildId) return;
    const problem = await selfCheck(releaseRoot, signal);
    signal?.throwIfAborted();
    if (problem === undefined) {
        rmSync(join(releaseRoot, FAILED_CHECK_FILE), { force: true });
        exitAt("install:checked");
        return;
    }
    // Marked so a start never applies this build again on its own. `vera update` still retries it.
    try {
        writeFileSync(join(releaseRoot, FAILED_CHECK_FILE), `${problem}\n`);
    } catch {
        // A marker that cannot be written only means the start retries the build.
    }
    throw new Error(fromBuildId === null
        ? `Vera ${buildId} did not start (${problem}). Nothing was installed.`
        : `Vera ${buildId} did not start (${problem}). The current build is unchanged; nothing else changed.`);
}

// With no live host, or the same build already running, current moves now.
// Otherwise the running host moves current when it is idle.
export async function installRelease(
    options: InstallReleaseOptions,
    platform: NodeJS.Platform = process.platform,
): Promise<InstallOutcome> {
    const prefix = options.prefix;
    recoverCurrentJunction(prefix, platform);
    const report = options.report ?? ((line: string) => process.stderr.write(`${line}\n`));
    const readLiveHost = options.readLiveHost ?? defaultReadLiveHost;
    await recoverInterruptedUpgrade({ prefix, startHost: startHostForInstall, operation: "install" });
    const fromBuildId = currentReleaseBuildId(prefix) ?? null;
    const packed = await options.pack();
    (options.verify ?? ((root: string) => verifyPackedRelease(root, prefix)))(packed.releaseRoot);
    const buildId = packed.manifest.build_id;
    const live = await readLiveHost();
    if (live === undefined || live.build_id === buildId) {
        if (live === undefined && (await readRecordedWorkers(veraHomeDirectory())).length > 0) {
            assertPrefixMayManageHost(prefix, "install");
            await stopLeftoverPoolWorkers(veraHomeDirectory());
        }
        if (options.checked !== true) await checkBeforeSwitch(packed.releaseRoot, buildId, fromBuildId, options.selfCheck);
        activateRelease(packed.releaseRoot, prefix);
        exitAt("install:activated");
        await reconcileColdHost(prefix, readLiveHost, options.stopHost ?? stopResidentHostWhenIdle);
        return {
            kind: "activated",
            buildId,
            releaseRoot: packed.releaseRoot,
            launcher: launcherPath(prefix),
            fromBuildId,
        };
    }
    assertPrefixMayManageHost(prefix, "install");
    if (platform === "win32") return installWindowsLive(options, live, packed, fromBuildId, report, readLiveHost);
    const insideSession = targetPidIsAncestor(live.pid) === true;
    if (!isHotUpdate(live, options.hotHandOff)) {
        // Checked before the running host is asked to stop, so a build that cannot start never interrupts it.
        if (options.checked !== true) await checkBeforeSwitch(packed.releaseRoot, buildId, fromBuildId, options.selfCheck);
        const stopped = await stopForColdUpdate(live, options, report);
        if (stopped !== undefined) return stopped;
        exitAt("install:host-stopped");
        if ((await readRecordedWorkers(veraHomeDirectory())).length > 0) {
            await stopLeftoverPoolWorkers(veraHomeDirectory());
        }
        activateRelease(packed.releaseRoot, prefix);
        exitAt("install:activated");
        await reconcileColdHost(prefix, readLiveHost, options.stopHost ?? stopResidentHostWhenIdle);
        report(`Installed ${buildId}. The next 'vera' starts it and runs the startup check.`);
        return {
            kind: "activated",
            buildId,
            releaseRoot: packed.releaseRoot,
            launcher: launcherPath(prefix),
            fromBuildId,
        };
    }
    // The hand-off moves current before the new host starts, so the build is checked first here too.
    if (options.checked !== true) await checkBeforeSwitch(packed.releaseRoot, buildId, fromBuildId, options.selfCheck);
    const handOff = options.handOff ?? handOffUpdate;
    return handOff({ buildId, insideSession, prefix, report, readLiveHost, update: true, requester: cliHostRequester("install") });
}

async function installWindowsLive(
    options: InstallReleaseOptions,
    live: HostLockRecord,
    packed: PackedInstallRelease,
    fromBuildId: string | null,
    report: (line: string) => void,
    readLiveHost: () => Promise<HostLockRecord | undefined>,
): Promise<InstallOutcome> {
    const ancestry = targetPidIsAncestor(live.pid);
    if (ancestry === undefined) {
        return {
            kind: "not_moved",
            message: "Cannot safely stop the Windows host while the caller's ancestry is unknown. Stop the host first, then retry.",
        };
    }
    const insideSession = ancestry === true;
    const prefix = options.prefix;
    const buildId = packed.manifest.build_id;
    if (options.hotHandOff ?? (insideSession || process.env.VERA_HOT_UPDATE === "1")) {
        const handOff = options.handOff ?? handOffUpdate;
        return handOff({ buildId, insideSession, prefix, report, readLiveHost, update: true, requester: cliHostRequester("install") });
    }
    const stopped = await stopForColdUpdate(live, options, report);
    if (stopped !== undefined) return stopped;
    exitAt("install:host-stopped");
    if ((await readRecordedWorkers(veraHomeDirectory())).length > 0) await stopLeftoverPoolWorkers(veraHomeDirectory());
    activateRelease(packed.releaseRoot, prefix);
    exitAt("install:activated");
    await reconcileColdHost(prefix, readLiveHost, options.stopHost ?? stopResidentHostWhenIdle);
    report(`Installed ${buildId}. The next 'vera' starts it and runs the startup check.`);
    return { kind: "activated", buildId, releaseRoot: packed.releaseRoot, launcher: launcherPath(prefix), fromBuildId };
}

// Waits for running turns, then stops the host. Returns an outcome only when current must not move.
// A host that crashed or was killed during the wrap-up can outlive its stop answer by a moment until its parent reaps it.
const HOST_EXIT_WAIT_MS = 5_000;

async function stillRunning(pid: number, isAlive: (pid: number) => boolean, waitMs: number): Promise<boolean> {
    const until = Date.now() + waitMs;
    while (isAlive(pid)) {
        if (Date.now() >= until) return true;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
}

async function stopForColdUpdate(
    live: HostLockRecord,
    options: InstallReleaseOptions,
    report: (line: string) => void,
): Promise<HandOffOutcome | undefined> {
    let announced = false;
    const outcome = await (options.stopHost ?? stopResidentHostWhenIdle)({
        requester: cliHostRequester("install"),
        update: true,
        onWaiting: (waiting) => {
            if (!announced) {
                announced = true;
                report("Waiting for running turns to end before the update.");
            }
            for (const target of waiting) report(`Waiting on ${target.name ?? target.session_id} (${target.status})`);
        },
    });
    if (await stillRunning(live.pid, options.isAlive ?? processIsAlive, options.hostExitWaitMs ?? HOST_EXIT_WAIT_MS)) {
        const reason = outcome === undefined ? "it did not answer" : `the stop ended with ${outcome.endedBy}`;
        return {
            kind: "not_moved",
            message: `Resident Vera host PID ${live.pid} is still running (${reason}), so current was not moved.`,
        };
    }
    return undefined;
}
