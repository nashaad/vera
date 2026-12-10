import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

import { desktopInstallRecorded } from "./desktop-packages.ts";
import { defaultReadLiveHost } from "./handoff.ts";
import { WAS_CURRENT_FILE } from "./activate.ts";
import { FAILED_CHECK_FILE, installRelease, type InstallOutcome } from "./install.ts";
import { acquireUpdateLock } from "./update-lock.ts";
import { currentReleaseBuildId, releasesDirectory } from "./layout.ts";
import type { ReleaseManifest } from "./manifest.ts";
import { readStampedRelease } from "./stamp.ts";
import { verifyPackedRelease } from "./verify.ts";
import { installedRunningRelease } from "./update.ts";
import { veraHomeDirectory } from "../profile-paths.ts";
import { compareVersions } from "./version.ts";

// `updates.apply_on_start` in the home's config.json. Off unless set to true.
export function applyOnStartEnabled(home: string): boolean {
    try {
        const parsed: unknown = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
        if (typeof parsed !== "object" || parsed === null) return false;
        const updates = (parsed as Record<string, unknown>).updates;
        if (typeof updates !== "object" || updates === null) return false;
        return (updates as Record<string, unknown>).apply_on_start === true;
    } catch {
        return false;
    }
}

export interface StagedRelease {
    readonly releaseRoot: string;
    readonly manifest: ReleaseManifest;
}

// The newest retained release newer than the running one that passes the verifier, or undefined.
export function newestStagedRelease(
    prefix: string,
    runningVersion: string,
    platform: string,
    arch: string,
    verify: (releaseRoot: string, prefix: string) => void = verifyPackedRelease,
): StagedRelease | undefined {
    const directory = releasesDirectory(prefix);
    if (!existsSync(directory)) return undefined;
    const current = currentReleaseBuildId(prefix);
    let best: StagedRelease | undefined;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === current) continue;
        const releaseRoot = join(directory, entry.name);
        let manifest: ReleaseManifest;
        try {
            manifest = readStampedRelease(releaseRoot);
        } catch {
            continue;
        }
        if (manifest.build_id !== entry.name) continue;
        // A build that failed its check is not retried by a start. `vera update` still retries it.
        if (existsSync(join(releaseRoot, FAILED_CHECK_FILE))) continue;
        // A build that has been current and was left, by a rollback or a reset, is not brought back by a start.
        if (existsSync(join(releaseRoot, WAS_CURRENT_FILE))) continue;
        if (manifest.platform !== platform || manifest.arch !== arch) continue;
        if (compareVersions(manifest.product_version, runningVersion) <= 0) continue;
        if (best !== undefined && compareVersions(manifest.product_version, best.manifest.product_version) <= 0) continue;
        try {
            verify(releaseRoot, prefix);
        } catch {
            continue;
        }
        best = { releaseRoot, manifest };
    }
    return best;
}

export type ApplyOnStartResult =
    | { readonly kind: "off" }
    | { readonly kind: "none" }
    | { readonly kind: "skipped"; readonly message: string }
    | { readonly kind: "applied"; readonly version: string; readonly outcome: InstallOutcome };

export interface ApplyOnStartOptions {
    readonly prefix: string;
    readonly home: string;
    readonly runningVersion: string;
    readonly platform: string;
    readonly arch: string;
    readonly report?: (line: string) => void;
    // Injected by tests; the defaults read the real state.
    readonly readLiveHost?: typeof defaultReadLiveHost;
    readonly install?: typeof installRelease;
    readonly verify?: (releaseRoot: string, prefix: string) => void;
    readonly desktopRecorded?: (prefix: string) => boolean;
}

// Runs before a host starts. Applies a staged release only when the setting is on, no host is live
// and the install has no desktop app to keep in step. Otherwise it changes nothing.
export async function applyStagedOnStart(options: ApplyOnStartOptions): Promise<ApplyOnStartResult> {
    if (!applyOnStartEnabled(options.home)) return { kind: "off" };
    const desktop = (options.desktopRecorded ?? desktopInstallRecorded)(options.prefix);
    const staged = newestStagedRelease(
        options.prefix,
        options.runningVersion,
        options.platform,
        options.arch,
        options.verify,
    );
    if (staged === undefined) return { kind: "none" };
    if (desktop) {
        return {
            kind: "skipped",
            message: `Vera ${staged.manifest.product_version} is downloaded. This install has a desktop app, so run 'vera update' to apply it.`,
        };
    }
    const live = await (options.readLiveHost ?? defaultReadLiveHost)();
    if (live !== undefined) {
        return {
            kind: "skipped",
            message: `Vera ${staged.manifest.product_version} is downloaded. A Vera host is running, so it waits for the next start with no host.`,
        };
    }
    // The same lock as `vera update` and rollback, so two switches never interleave.
    let releaseLock: () => void;
    try {
        releaseLock = acquireUpdateLock(options.prefix);
    } catch {
        return {
            kind: "skipped",
            message: `Vera ${staged.manifest.product_version} is downloaded. Another update is running, so it waits for the next start.`,
        };
    }
    const install = options.install ?? installRelease;
    let outcome: InstallOutcome;
    try {
        outcome = await install({
            prefix: options.prefix,
            pack: async () => ({ releaseRoot: staged.releaseRoot, manifest: staged.manifest }),
            verify: (releaseRoot: string) => (options.verify ?? verifyPackedRelease)(releaseRoot, options.prefix),
            report: options.report,
        });
    } finally {
        releaseLock();
    }
    return { kind: "applied", version: staged.manifest.product_version, outcome };
}

// The call a start makes. Never blocks a start: any failure is reported and the start goes on.
// Returns true when a staged build became current. This process still runs the old build, so the caller starts the
// new one: through its launcher when it has one, otherwise by asking the person to run vera again.
export async function applyStagedOnStartForThisInstall(
    report: (line: string) => void,
): Promise<boolean> {
    // A self-check or a reset runs builds with VERA_NO_FALLBACK set. Those runs judge a build; they never switch one.
    if (process.env.VERA_NO_FALLBACK === "1") return false;
    // A checkout or dev instance has no installed release to compare with, so it has nothing to apply.
    let running: ReturnType<typeof installedRunningRelease>;
    try {
        running = installedRunningRelease();
    } catch {
        return false;
    }
    try {
        const result = await applyStagedOnStart({
            prefix: running.prefix,
            home: veraHomeDirectory(),
            runningVersion: running.version,
            platform: process.platform,
            arch: process.arch,
            report,
        });
        if (result.kind === "applied") {
            report(`Applied staged Vera ${result.version} before starting.`);
            return result.outcome.kind === "activated";
        }
        if (result.kind === "skipped") report(result.message);
    } catch (error) {
        report(`Could not apply the staged update before starting: ${error instanceof Error ? error.message : String(error)}`);
    }
    return false;
}
