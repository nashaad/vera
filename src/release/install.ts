import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
    activateRelease,
    collectReleases,
    recoverCurrentJunction,
    repointKnownGoodLink,
    removeRollbackLink,
    repointRollbackLink,
    setFactoryIfAbsent,
} from "./activate.ts";
import { reconcileColdHost } from "./cold-host-reconcile.ts";
import { exitAt } from "./exit-at.ts";
import { smokeCheckRelease } from "./smoke.ts";
import { currentReleaseBuildId, launcherPath, releaseDirectory, rollbackReleaseBuildId } from "./layout.ts";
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

// Makes the release current and proves it starts. A build that fails its check is undone at once, so the previous build and its rollback pin come back.
function activateChecked(releaseRoot: string, buildId: string, prefix: string, fromBuildId: string | null): void {
    const previousRollback = rollbackReleaseBuildId(prefix);
    // Garbage collection waits until the outcome is known. Otherwise a restore could delete the known-good build it needs.
    activateRelease(releaseRoot, prefix, {}, { collect: false, factory: false });
    exitAt("install:activated");
    const problem = smokeCheckRelease(releaseRoot);
    if (problem === undefined) {
        rmSync(join(releaseRoot, FAILED_CHECK_FILE), { force: true });
        setFactoryIfAbsent(buildId, prefix);
        // The build this one replaced ran fine, so it is the known-good fallback until the next update. A rerun after a
        // crash finds this build already current: activation already pointed known-good at the build it replaced.
        if (fromBuildId !== null && fromBuildId !== buildId) repointKnownGoodLink(fromBuildId, prefix);
        collectReleases(prefix);
        return;
    }
    // Marked so a start never applies this build again on its own. `vera update` still retries it.
    try {
        writeFileSync(join(releaseRoot, FAILED_CHECK_FILE), `${problem}\n`);
    } catch {
        // A marker that cannot be written only means the start retries the build.
    }
    if (fromBuildId !== null) {
        activateRelease(releaseDirectory(fromBuildId, prefix), prefix, {}, { collect: false });
        if (previousRollback !== undefined && previousRollback !== buildId) {
            repointRollbackLink(previousRollback, prefix);
        } else {
            removeRollbackLink(prefix);
        }
        collectReleases(prefix);
        throw new Error(`Vera ${buildId} did not start (${problem}). The previous build is current again; nothing else changed.`);
    }
    collectReleases(prefix);
    throw new Error(`Vera ${buildId} did not start (${problem}). No earlier build is installed to return to.`);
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
        activateChecked(packed.releaseRoot, buildId, prefix, fromBuildId);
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
        const stopped = await stopForColdUpdate(live, options, report);
        if (stopped !== undefined) return stopped;
        exitAt("install:host-stopped");
        if ((await readRecordedWorkers(veraHomeDirectory())).length > 0) {
            await stopLeftoverPoolWorkers(veraHomeDirectory());
        }
        activateChecked(packed.releaseRoot, buildId, prefix, fromBuildId);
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
    if ((options.isAlive ?? processIsAlive)(live.pid)) {
        const reason = outcome === undefined ? "it did not answer" : `the stop ended with ${outcome.endedBy}`;
        return {
            kind: "not_moved",
            message: `Resident Vera host PID ${live.pid} is still running (${reason}), so current was not moved.`,
        };
    }
    return undefined;
}
