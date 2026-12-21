import { expect, test } from "bun:test";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readlinkSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { installRelease } from "../../scripts/pack-release.ts";
import { launcherPath } from "../../src/release/layout.ts";
import {
    readUpgradeJournal,
    writeUpgradeJournal,
} from "../../src/release/upgrade.ts";

import { activateRelease } from "../../src/release/activate.ts";
import { writeVerifiableRelease } from "./update-fixtures.ts";
import {
    DESKTOP_PACKAGE_MANIFEST_NAME,
    serializeDesktopPackageManifest,
} from "../../src/release/desktop-package-manifest.ts";
import {
    currentReleaseBuildId,
    currentSymlinkPath,
    desktopInstallRecordPath,
    desktopPackageDirectory,
    releaseDirectory,
    rollbackReleaseBuildId,
} from "../../src/release/layout.ts";
import {
    RELEASE_ARTIFACT_NAMES,
    RELEASE_LAYOUT_VERSION,
    VERA_PRODUCT_VERSION,
    serializeReleaseManifest,
} from "../../src/release/manifest.ts";
import {
    RollbackUnavailableError,
    rollbackLocalInstall,
    supportsRelaunch,
} from "../../src/release/rollback.ts";
import { readStampedRelease } from "../../src/release/stamp.ts";
import { gcReleases } from "../../src/release/gc.ts";
import { referenceReasons } from "../../src/release/references.ts";

function writeDummyRelease(prefix: string, buildId: string, script = "echo dummy\n"): string {
    const root = releaseDirectory(buildId, prefix);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "manifest.json"), serializeReleaseManifest({
        layout_version: RELEASE_LAYOUT_VERSION,
        product_version: VERA_PRODUCT_VERSION,
        source_revision: "abc",
        build_id: buildId,
        protocol_version: 1,
        platform: "darwin",
        arch: "arm64",
        asset_digest: `sha256:${"ab".repeat(32)}`,
        built_at: "2026-08-31T00:00:00.000Z",
        artifacts: [...RELEASE_ARTIFACT_NAMES],
    }));
    writeFileSync(join(root, "vera"), `#!/bin/sh\n${script}`, {
        encoding: "utf8",
        mode: 0o755,
    });
    chmodSync(join(root, "vera"), 0o755);
    return root;
}

interface FakeHost {
    readonly hosts: {
        readonly drainHost: () => Promise<"stopped" | "absent">;
        readonly startHost: (releaseRoot: string) => Promise<void>;
    };
    readonly drains: (string | undefined)[];
    readonly starts: { readonly releaseRoot: string; readonly current: string | undefined }[];
}

function fakeHost(
    prefix: string,
    options: {
        readonly running: boolean;
        readonly failStarts?: number;
        readonly refuseDrain?: string;
    },
): FakeHost {
    const drains: (string | undefined)[] = [];
    const starts: { releaseRoot: string; current: string | undefined }[] = [];
    let failuresLeft = options.failStarts ?? 0;
    return {
        hosts: {
            drainHost: async () => {
                drains.push(currentReleaseBuildId(prefix));
                if (options.refuseDrain !== undefined) {
                    throw new Error(options.refuseDrain);
                }
                return options.running ? "stopped" : "absent";
            },
            startHost: async (releaseRoot: string) => {
                starts.push({ releaseRoot, current: currentReleaseBuildId(prefix) });
                if (failuresLeft > 0) {
                    failuresLeft -= 1;
                    throw new Error("the host did not start");
                }
            },
        },
        drains,
        starts,
    };
}

function installBrokenOverGood(prefix: string): void {
    activateRelease(writeDummyRelease(prefix, "vera-good"), prefix);
    activateRelease(
        writeDummyRelease(prefix, "vera-broken", "echo broken; exit 1\n"),
        prefix,
    );
}

test("relaunch support uses the stamp and recognizes the published alpha", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-capability-"));
    try {
        const manifest = { ...readStampedRelease(writeDummyRelease(prefix, "vera-good")), product_version: "0.1.0-alpha.1" };
        const alpha = { ...manifest, source_revision: "36bf480cef699d760b1080498e561ed199f1a116", build_id: "vera-36bf480" };
        expect(supportsRelaunch(alpha)).toBe(true);
        expect(supportsRelaunch({ ...alpha, build_id: "vera-36bf480+123456789abc" })).toBe(false);
        expect(supportsRelaunch(manifest)).toBe(false);
        expect(supportsRelaunch({ ...manifest, relaunch_record_version: 1 })).toBe(true);
        expect(supportsRelaunch({ ...manifest, relaunch_record_version: 2 })).toBe(false);
        expect(supportsRelaunch({ ...manifest, product_version: "0.1.0-alpha.2" })).toBe(true);
        expect(supportsRelaunch({ ...manifest, product_version: "0.1.0-alpha.0" })).toBe(false);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("rollbackLocalInstall restores the pinned previous release", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-"));
    try {
        installBrokenOverGood(prefix);
        expect(currentReleaseBuildId(prefix)).toBe("vera-broken");
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-good");

        const host = fakeHost(prefix, { running: false });
        const result = await rollbackLocalInstall(prefix, host.hosts);
        expect(result).toMatchObject({
            kind: "rolled_back",
            toBuildId: "vera-good",
            fromBuildId: "vera-broken",
        });
        expect(readlinkSync(currentSymlinkPath(prefix))).toBe("releases/vera-good");
        // known-good stays on the build rolled back to; it never names the build the user left.
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-good");
        expect(existsSync(releaseDirectory("vera-broken", prefix))).toBe(true);
        expect(existsSync(releaseDirectory("vera-good", prefix))).toBe(true);
        expect(host.starts).toEqual([]);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

// An older build's update leaves `current` and `rollback` only.
function installWithOlderRollbackLink(prefix: string): void {
    installBrokenOverGood(prefix);
    const share = join(prefix, "share", "vera");
    renameSync(join(share, "known-good"), join(share, "rollback"));
    rmSync(join(share, "factory"));
}

test("rollback after an update by an older build returns to the release that build replaced", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-older-"));
    try {
        installWithOlderRollbackLink(prefix);
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-good");
        expect(referenceReasons("vera-good", prefix)).toContain("rollback");

        const result = await rollbackLocalInstall(prefix, fakeHost(prefix, { running: false }).hosts);

        expect(result).toMatchObject({ kind: "rolled_back", toBuildId: "vera-good", fromBuildId: "vera-broken" });
        expect(currentReleaseBuildId(prefix)).toBe("vera-good");
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-good");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("gc keeps the release named only by the older rollback link", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-older-gc-"));
    try {
        installWithOlderRollbackLink(prefix);
        // Newer releases push vera-good out of the three gc keeps by age.
        for (const id of ["vera-n1", "vera-n2", "vera-n3"]) {
            const manifest = join(writeDummyRelease(prefix, id), "manifest.json");
            writeFileSync(manifest, readFileSync(manifest, "utf8").replace("2026-08-31", "2026-09-30"));
        }

        gcReleases(prefix, { listProcessExecutables: () => [] });

        expect(existsSync(releaseDirectory("vera-good", prefix))).toBe(true);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("known-good wins over the older rollback link", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-both-"));
    try {
        installBrokenOverGood(prefix);
        symlinkSync(join("releases", "vera-stale"), join(prefix, "share", "vera", "rollback"));
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-good");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("the older rollback link reads on Windows, where it holds an absolute target", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-older-win-"));
    try {
        mkdirSync(join(prefix, "share", "vera"), { recursive: true });
        symlinkSync(releaseDirectory("vera-good", prefix), join(prefix, "share", "vera", "rollback"), "junction");
        expect(rollbackReleaseBuildId(prefix, "win32")).toBe("vera-good");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("rollbackLocalInstall stops a running host first and starts the restored release's host", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-host-"));
    try {
        installBrokenOverGood(prefix);
        const host = fakeHost(prefix, { running: true });

        await rollbackLocalInstall(prefix, host.hosts);

        expect(host.drains).toEqual(["vera-broken"]);
        expect(host.starts).toEqual([{
            releaseRoot: releaseDirectory("vera-good", prefix),
            current: "vera-good",
        }]);
        expect(currentReleaseBuildId(prefix)).toBe("vera-good");
        expect(await readUpgradeJournal(prefix)).toBeUndefined();
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("rollbackLocalInstall puts the release it left back when the restored host does not start", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-restore-"));
    try {
        installBrokenOverGood(prefix);
        const host = fakeHost(prefix, { running: true, failStarts: 1 });

        await expect(rollbackLocalInstall(prefix, host.hosts)).rejects.toThrow(
            /did not start/,
        );

        expect(currentReleaseBuildId(prefix)).toBe("vera-broken");
        expect(host.starts.map((start) => start.releaseRoot)).toEqual([
            releaseDirectory("vera-good", prefix),
            releaseDirectory("vera-broken", prefix),
        ]);
        expect(await readUpgradeJournal(prefix)).toBeUndefined();
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("rollbackLocalInstall changes nothing when the running host cannot be stopped", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-refused-"));
    try {
        installBrokenOverGood(prefix);
        const host = fakeHost(prefix, {
            running: true,
            refuseDrain: "Could not confirm PID 4242",
        });

        await expect(rollbackLocalInstall(prefix, host.hosts)).rejects.toThrow(
            /Could not confirm PID 4242/,
        );

        expect(currentReleaseBuildId(prefix)).toBe("vera-broken");
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-good");
        expect(host.starts).toEqual([]);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("a rollback that finds an interrupted rollback finishes it without rolling back again", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-interrupted-"));
    try {
        installBrokenOverGood(prefix);
        // An earlier rollback switched to vera-good and stopped before its host started.
        activateRelease(releaseDirectory("vera-good", prefix), prefix);
        writeUpgradeJournal({
            phase: "starting",
            from_build_id: "vera-broken",
            to_build_id: "vera-good",
            host_was_running: true,
        }, prefix);
        const host = fakeHost(prefix, { running: true });

        const result = await rollbackLocalInstall(prefix, host.hosts);

        expect(result).toEqual({
            kind: "finished_interrupted",
            prefix,
            activeBuildId: "vera-good",
        });
        expect(currentReleaseBuildId(prefix)).toBe("vera-good");
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-good");
        expect(host.drains).toEqual([]);
        expect(host.starts).toEqual([{
            releaseRoot: releaseDirectory("vera-good", prefix),
            current: "vera-good",
        }]);
        expect(await readUpgradeJournal(prefix)).toBeUndefined();
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("a rollback over a host lockfile whose pid is dead starts no host", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-deadlock-"));
    const home = mkdtempSync(join(tmpdir(), "vera-rollback-home-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    try {
        installBrokenOverGood(prefix);
        const exited = Bun.spawn(["true"]);
        await exited.exited;
        const lockPath = join(home, "runtime", "host.json");
        mkdirSync(join(home, "runtime"), { recursive: true });
        writeFileSync(lockPath, JSON.stringify({
            schema_version: 2,
            pid: exited.pid,
            started_at: "2026-08-31T00:00:00.000Z",
            socket_path: join(home, "runtime", "host.sock"),
        }));
        const starts: string[] = [];

        const result = await rollbackLocalInstall(prefix, {
            startHost: async (releaseRoot) => {
                starts.push(releaseRoot);
            },
        });

        expect(result.kind).toBe("rolled_back");
        expect(currentReleaseBuildId(prefix)).toBe("vera-good");
        expect(starts).toEqual([]);
        expect(existsSync(lockPath)).toBe(false);
        expect(await readUpgradeJournal(prefix)).toBeUndefined();
    } finally {
        if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previousHome;
        rmSync(prefix, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
    }
});

test("rollbackLocalInstall refuses when there is no pin", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-empty-"));
    try {
        activateRelease(writeDummyRelease(prefix, "vera-only"), prefix);
        const host = fakeHost(prefix, { running: true });
        await expect(rollbackLocalInstall(prefix, host.hosts)).rejects.toBeInstanceOf(
            RollbackUnavailableError,
        );
        expect(currentReleaseBuildId(prefix)).toBe("vera-only");
        expect(host.drains).toEqual([]);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("rollbackLocalInstall refuses a pin whose release is gone", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-missing-"));
    try {
        installBrokenOverGood(prefix);
        rmSync(releaseDirectory("vera-good", prefix), { recursive: true, force: true });
        const host = fakeHost(prefix, { running: true });
        await expect(rollbackLocalInstall(prefix, host.hosts)).rejects.toThrow(
            /not retained/,
        );
        expect(currentReleaseBuildId(prefix)).toBe("vera-broken");
        expect(host.drains).toEqual([]);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

function recordDesktopInstall(prefix: string): void {
    mkdirSync(join(prefix, "share", "vera", "desktop"), { recursive: true });
    writeFileSync(desktopInstallRecordPath(prefix), `${JSON.stringify({ layout_version: 1, app_path: "/Applications/Vera.app" })}\n`);
}

function placeDesktopPackage(prefix: string, hostBuildId: string, version: string): void {
    const directory = desktopPackageDirectory(hostBuildId, version, prefix);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "main.js"), "// entry\n");
    writeFileSync(join(directory, DESKTOP_PACKAGE_MANIFEST_NAME), serializeDesktopPackageManifest({
        layout_version: 1,
        desktop_version: version,
        host_build_id: hostBuildId,
        entry: "main.js",
        shell_api: 1,
    }));
}

test("@core rollback refuses a host with no installed desktop package and changes nothing", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-no-package-"));
    try {
        installBrokenOverGood(prefix);
        recordDesktopInstall(prefix);
        placeDesktopPackage(prefix, "vera-broken", "0.1.0");
        const host = fakeHost(prefix, { running: true });
        const refusal = rollbackLocalInstall(prefix, host.hosts);
        await expect(refusal).rejects.toBeInstanceOf(RollbackUnavailableError);
        await expect(refusal).rejects.toThrow(
            "Vera can't roll back to build vera-good: the desktop app for that build is not installed. Nothing was changed.",
        );
        expect(currentReleaseBuildId(prefix)).toBe("vera-broken");
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-good");
        expect(host.drains).toEqual([]);
        expect(host.starts).toEqual([]);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("@core rollback with an installed desktop package for the pin switches as before", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-package-"));
    try {
        installBrokenOverGood(prefix);
        recordDesktopInstall(prefix);
        placeDesktopPackage(prefix, "vera-good", "0.1.0");
        const host = fakeHost(prefix, { running: false });
        const result = await rollbackLocalInstall(prefix, host.hosts);
        expect(result).toMatchObject({ kind: "rolled_back", toBuildId: "vera-good" });
        expect(currentReleaseBuildId(prefix)).toBe("vera-good");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("rollback on a CLI-only install does not look for a desktop package", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-cli-only-"));
    try {
        installBrokenOverGood(prefix);
        const host = fakeHost(prefix, { running: false });
        const result = await rollbackLocalInstall(prefix, host.hosts);
        expect(result).toMatchObject({ kind: "rolled_back", toBuildId: "vera-good" });
        expect(currentReleaseBuildId(prefix)).toBe("vera-good");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

const repoRoot = resolve(import.meta.dir, "..", "..");
const mainCheckout = resolve(repoRoot, "..", "..");

function sandboxProfile(denied: readonly string[]): string {
    const denies = denied.flatMap((path) => [
        `(deny file-read* (subpath "${path}"))`,
        `(deny file-write* (subpath "${path}"))`,
    ]);
    return `(version 1)\n(allow default)\n(deny network*)\n${denies.join("\n")}\n`;
}

// sandbox-exec exists only on macOS.
test.skipIf(process.platform !== "darwin")("vera rollback restores the previous release with the repo and network denied", async () => {
    const userHome = mkdtempSync(join(tmpdir(), "vera-rollback-home-"));
    const prefix = join(userHome, "custom-prefix");
    const scratch = mkdtempSync(join(tmpdir(), "vera-rollback-scratch-"));
    try {
        activateRelease(writeDummyRelease(prefix, "vera-old"), prefix);
        await installRelease({
            prefix,
            cwd: repoRoot,
            sourceRoot: repoRoot,
            force: true,
        });
        expect(currentReleaseBuildId(prefix)).not.toBe("vera-old");
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-old");

        const profilePath = join(scratch, "vera-rollback.sb");
        writeFileSync(profilePath, sandboxProfile([repoRoot, mainCheckout]));
        const pathEnv = [join(prefix, "bin"), "/usr/bin", "/bin"].join(":");
        const blocked = Bun.spawnSync(
            ["sandbox-exec", "-f", profilePath, "/bin/cat", join(repoRoot, "package.json")],
            { cwd: scratch, stdout: "pipe", stderr: "pipe" },
        );
        expect(blocked.exitCode).not.toBe(0);

        const ran = Bun.spawnSync(
            ["sandbox-exec", "-f", profilePath, "vera", "rollback"],
            {
                cwd: scratch,
                env: {
                    HOME: userHome,
                    VERA_HOME: join(scratch, "vera-home"),
                    PATH: pathEnv,
                },
                stdout: "pipe",
                stderr: "pipe",
            },
        );
        expect(ran.exitCode, ran.stderr.toString()).toBe(0);
        expect(ran.stdout.toString()).toContain("vera-old");
        expect(currentReleaseBuildId(prefix)).toBe("vera-old");
        expect(existsSync(launcherPath(prefix))).toBe(true);
    } finally {
        rmSync(userHome, { recursive: true, force: true });
        rmSync(scratch, { recursive: true, force: true });
    }
}, 120_000);

test("rolling back from a new-layout release to an old-layout release is allowed", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-layout-"));
    try {
        writeVerifiableRelease(releaseDirectory("vera-old", prefix), "vera-old", "0.1.0-alpha.4", "old");
        writeVerifiableRelease(releaseDirectory("vera-new", prefix), "vera-new", "0.1.0-alpha.5", "new");
        activateRelease(releaseDirectory("vera-old", prefix), prefix);
        activateRelease(releaseDirectory("vera-new", prefix), prefix);
        expect(currentReleaseBuildId(prefix)).toBe("vera-new");

        const host = fakeHost(prefix, { running: false });
        const result = await rollbackLocalInstall(prefix, host.hosts);
        expect(result).toMatchObject({ kind: "rolled_back", toBuildId: "vera-old", fromBuildId: "vera-new" });
        expect(currentReleaseBuildId(prefix)).toBe("vera-old");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});
