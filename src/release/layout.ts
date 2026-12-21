import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { windowsEnvironmentValue } from "../windows-shell.ts";

export function userHome(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
    if (platform === "win32") {
        const home = windowsEnvironmentValue(env, "USERPROFILE");
        if (home) return home;
    }
    if (env !== process.env) {
        const home = env.HOME;
        return home !== undefined && home.length > 0 ? home : homedir();
    }
    const home = process.env.HOME;
    if (home !== undefined && home.length > 0) {
        return home;
    }
    return homedir();
}

export const RELEASE_CLI_NAME = "vera";
export const RELEASE_HOST_NAME = "host";
export const RELEASE_WORKER_NAME = "worker";
export const RELEASE_SESSION_WORKER_NAME = "session-worker";
export const RELEASE_PAGE_SERVER_NAME = "vera-page-server";
export const RELEASE_SUPERVISOR_NAME = "vera-supervisor";

export function defaultInstallPrefix(home = userHome()): string {
    return join(home, ".local");
}

export function prefixOfReleaseRoot(releaseRoot: string): string | undefined {
    const releases = dirname(releaseRoot);
    const veraRoot = dirname(releases);
    const shareRoot = dirname(veraRoot);
    if (basename(releases) !== "releases" || basename(veraRoot) !== "vera" || basename(shareRoot) !== "share") {
        return undefined;
    }
    return dirname(shareRoot);
}

export function runningInstallPrefix(execPath = process.execPath): string | undefined {
    if (process.env.VERA_DEV_INSTANCE !== undefined) return undefined;
    const root = safeRealpath(dirname(execPath)) ?? dirname(execPath);
    return existsSync(releaseManifestPath(root)) ? prefixOfReleaseRoot(root) : undefined;
}

// The release folder this process runs from, when it is an installed release.
export function thisInstalledReleaseRoot(execPath = process.execPath): string | undefined {
    if (process.env.VERA_DEV_INSTANCE !== undefined) return undefined;
    const root = safeRealpath(dirname(execPath)) ?? dirname(execPath);
    return existsSync(releaseManifestPath(root)) ? root : undefined;
}

export function veraShareRoot(prefix = defaultInstallPrefix()): string {
    return join(prefix, "share", "vera");
}

export function releasesDirectory(prefix = defaultInstallPrefix()): string {
    return join(veraShareRoot(prefix), "releases");
}

export function releaseDirectory(
    buildId: string,
    prefix = defaultInstallPrefix(),
): string {
    return join(releasesDirectory(prefix), buildId);
}

// Packages for one host build sit together: desktop/<host build id>/<desktop version>.
export function desktopPackagesDirectory(prefix = defaultInstallPrefix()): string {
    return join(veraShareRoot(prefix), "desktop");
}

export function desktopBuildPackagesDirectory(
    hostBuildId: string,
    prefix = defaultInstallPrefix(),
): string {
    return join(desktopPackagesDirectory(prefix), hostBuildId);
}

export function desktopPackageDirectory(
    hostBuildId: string,
    desktopVersion: string,
    prefix = defaultInstallPrefix(),
): string {
    return join(desktopBuildPackagesDirectory(hostBuildId, prefix), desktopVersion);
}

// Written by the installer when it puts the desktop app in place. Its presence means a desktop package must match the host build that current names.
export function desktopInstallRecordPath(prefix = defaultInstallPrefix()): string {
    return join(desktopPackagesDirectory(prefix), "installed.json");
}

// Desktop app shell archives fetched for an update that has not switched yet, one directory per release tag. The leading dot keeps it from reading as a host build id.
export function desktopShellDownloadsDirectory(prefix = defaultInstallPrefix()): string {
    return join(desktopPackagesDirectory(prefix), ".shell-downloads");
}

// One <pid>.json per running desktop. The leading dot keeps it from reading as a host build id.
export function desktopPackageReferencesDirectory(prefix = defaultInstallPrefix()): string {
    return join(desktopPackagesDirectory(prefix), ".loaded");
}

export function currentSymlinkPath(prefix = defaultInstallPrefix()): string {
    return join(veraShareRoot(prefix), "current");
}

// The rollback pin and the known-good link are one pointer now: the build the last update replaced.
// The old name stays for callers that have not been renamed yet; it names the same link.
export function rollbackSymlinkPath(prefix = defaultInstallPrefix()): string {
    return join(veraShareRoot(prefix), "known-good");
}

// An update run by a build that only knows the older `rollback` link leaves no known-good one, so reads fall back to it.
export function rollbackLinkToRead(prefix = defaultInstallPrefix()): string {
    const knownGood = rollbackSymlinkPath(prefix);
    const older = join(veraShareRoot(prefix), "rollback");
    return !linkExists(knownGood) && linkExists(older) ? older : knownGood;
}

function linkExists(path: string): boolean {
    try {
        return lstatSync(path).isSymbolicLink();
    } catch {
        return false;
    }
}

// The first build this install ever activated. Nothing replaces it, and a launcher falls back to it last.
export function factorySymlinkPath(prefix = defaultInstallPrefix()): string {
    return join(veraShareRoot(prefix), "factory");
}

export function factoryReleaseBuildId(
    prefix = defaultInstallPrefix(),
    platform: NodeJS.Platform = process.platform,
): string | undefined {
    if (platform === "win32") return readWindowsReleaseLinkBuildId(factorySymlinkPath(prefix), prefix);
    return readReleaseLinkBuildId(factorySymlinkPath(prefix));
}

export function currentReleaseBuildId(
    prefix = defaultInstallPrefix(),
    platform: NodeJS.Platform = process.platform,
): string | undefined {
    if (platform === "win32") {
        return readWindowsReleaseLinkBuildId(currentSymlinkPath(prefix), prefix)
            ?? readWindowsReleaseLinkBuildId(join(veraShareRoot(prefix), ".current.previous"), prefix);
    }
    return readReleaseLinkBuildId(currentSymlinkPath(prefix));
}

export function rollbackReleaseBuildId(
    prefix = defaultInstallPrefix(),
    platform: NodeJS.Platform = process.platform,
): string | undefined {
    if (platform === "win32") return readWindowsReleaseLinkBuildId(rollbackLinkToRead(prefix), prefix);
    return readReleaseLinkBuildId(rollbackLinkToRead(prefix));
}

export function windowsReleaseLinkBuildId(target: string, releases: string): string | undefined {
    const normalized = win32.normalize(target.replace(/^\\\\\?\\/, ""));
    const root = win32.normalize(releases);
    if (win32.dirname(normalized).toLowerCase() !== root.toLowerCase()) return undefined;
    const id = win32.basename(normalized);
    return id && id !== "." && id !== ".." ? id : undefined;
}

function readWindowsReleaseLinkBuildId(path: string, prefix: string): string | undefined {
    try {
        return windowsReleaseLinkBuildId(readlinkSync(path), releasesDirectory(prefix));
    } catch {
        return undefined;
    }
}

function readReleaseLinkBuildId(path: string): string | undefined {
    let link: string;
    try {
        link = readlinkSync(path);
    } catch {
        return undefined;
    }
    const expected = "releases/";
    if (!link.startsWith(expected)) return undefined;
    const buildId = link.slice(expected.length);
    if (buildId.length === 0 || buildId.includes("/") || buildId.includes("\0")) {
        return undefined;
    }
    return buildId;
}

export function upgradeJournalPath(prefix = defaultInstallPrefix()): string {
    return join(veraShareRoot(prefix), "upgrade.json");
}

export function launcherPath(prefix = defaultInstallPrefix(), platform: NodeJS.Platform = process.platform): string {
    if (platform === "win32") return join(prefix, "bin", `${RELEASE_CLI_NAME}.cmd`);
    return join(prefix, "bin", RELEASE_CLI_NAME);
}

export function packedReleaseRoot(prefix = defaultInstallPrefix()): string {
    return currentSymlinkPath(prefix);
}

export function packedPageServerRoot(releaseRoot = thisProcessReleaseRoot()): string {
    return join(releaseRoot, "annex");
}

export function releaseManifestPath(releaseRoot = packedReleaseRoot()): string {
    return join(releaseRoot, "manifest.json");
}

export function releaseBinaryPath(
    name: string,
    releaseRoot = thisProcessReleaseRoot(),
): string {
    return join(releaseRoot, name);
}

// From this file, not the working directory: a resident host runs from its Vera home.
export function sourceCheckoutRoot(): string {
    return fileURLToPath(new URL("../../", import.meta.url));
}

// The checkout pack is the one `bun run pack:release` writes in the checkout.
export function checkoutPackRoot(checkoutRoot = sourceCheckoutRoot()): string {
    return join(checkoutRoot, "dist", "release");
}

export function thisProcessReleaseRoot(
    prefix = defaultInstallPrefix(),
    execPath = process.execPath,
    checkoutRoot = sourceCheckoutRoot(),
): string {
    const candidate = dirname(execPath);
    if (existsSync(releaseManifestPath(candidate))) {
        return candidate;
    }
    const checkoutPack = checkoutPackRoot(checkoutRoot);
    if (
        process.env.VERA_DEV_INSTANCE
        && existsSync(releaseManifestPath(checkoutPack))
    ) {
        return checkoutPack;
    }
    return packedReleaseRoot(prefix);
}

// Undefined in a development instance whose root would be the installed release; callers run their source entry.
export function childReleaseRoot(
    prefix = defaultInstallPrefix(),
    execPath = process.execPath,
    checkoutRoot = sourceCheckoutRoot(),
): string | undefined {
    const root = thisProcessReleaseRoot(prefix, execPath, checkoutRoot);
    if (!process.env.VERA_DEV_INSTANCE) return root;
    const installed = packedReleaseRoot(prefix);
    if ((safeRealpath(root) ?? root) === (safeRealpath(installed) ?? installed)) {
        return undefined;
    }
    return root;
}

export function safeRealpath(path: string): string | undefined {
    try {
        return realpathSync(path);
    } catch {
        return undefined;
    }
}
