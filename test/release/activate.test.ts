import { expect, spyOn, test } from "bun:test";
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readlinkSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { activateRelease, WAS_CURRENT_FILE } from "../../src/release/activate.ts";
import {
    currentSymlinkPath,
    factoryReleaseBuildId,
    factorySymlinkPath,
    launcherPath,
    packedReleaseRoot,
    releaseDirectory,
    rollbackReleaseBuildId,
    rollbackSymlinkPath,
} from "../../src/release/layout.ts";
import {
    RELEASE_ARTIFACT_NAMES,
    RELEASE_LAYOUT_VERSION,
    VERA_PRODUCT_VERSION,
    serializeReleaseManifest,
} from "../../src/release/manifest.ts";

function writeDummyRelease(prefix: string, buildId: string): string {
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
    writeFileSync(join(root, "vera"), "#!/bin/sh\necho dummy\n", {
        encoding: "utf8",
        mode: 0o755,
    });
    chmodSync(join(root, "vera"), 0o755);
    return root;
}

test("activateRelease swaps current with a relative symlink", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-activate-"));
    try {
        const first = writeDummyRelease(prefix, "vera-one");
        activateRelease(first, prefix);
        expect(readlinkSync(currentSymlinkPath(prefix))).toBe("releases/vera-one");
        expect(lstatSync(currentSymlinkPath(prefix)).isSymbolicLink()).toBe(true);
        expect(packedReleaseRoot(prefix)).toBe(currentSymlinkPath(prefix));
        expect(rollbackReleaseBuildId(prefix)).toBeUndefined();

        const second = writeDummyRelease(prefix, "vera-two");
        activateRelease(second, prefix);
        expect(readlinkSync(currentSymlinkPath(prefix))).toBe("releases/vera-two");
        expect(readlinkSync(rollbackSymlinkPath(prefix))).toBe("releases/vera-one");
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-one");
        expect(lstatSync(first).isDirectory()).toBe(true);

        const launched = Bun.spawnSync([launcherPath(prefix)], {
            stdout: "pipe",
            stderr: "pipe",
        });
        expect(launched.exitCode).toBe(0);
        expect(launched.stdout.toString()).toBe("dummy\n");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("the launcher says plainly that no working build is installed when current and known-good are both missing", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-launcher-missing-"));
    try {
        const first = writeDummyRelease(prefix, "vera-one");
        activateRelease(first, prefix);
        rmSync(currentSymlinkPath(prefix), { force: true });
        rmSync(factorySymlinkPath(prefix), { force: true });
        const launched = Bun.spawnSync([launcherPath(prefix)], {
            stdout: "pipe",
            stderr: "pipe",
        });
        expect(launched.exitCode).not.toBe(0);
        expect(launched.stderr.toString()).toMatch(/no working build is installed/);
        expect(launched.stderr.toString()).toMatch(/install\.sh/);
        expect(launched.stdout.toString()).toBe("");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("activation succeeds and reports a process scan failure", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-activate-gc-"));
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
        activateRelease(writeDummyRelease(prefix, "vera-one"), prefix, {
            listProcessExecutables: () => { throw new Error("Cannot inspect running processes"); },
        });
        expect(readlinkSync(currentSymlinkPath(prefix))).toBe("releases/vera-one");
        expect(errors.mock.calls.some((call) => String(call[0]).includes("Cannot inspect running processes"))).toBe(true);
    } finally {
        errors.mockRestore();
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("activation collects an old release after switching links", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-activate-collect-"));
    try {
        const old = releaseDirectory("vera-old", prefix);
        mkdirSync(old, { recursive: true });
        utimesSync(old, 1, 1);
        for (const name of ["vera-one", "vera-two", "vera-three"]) {
            writeDummyRelease(prefix, name);
        }
        activateRelease(releaseDirectory("vera-three", prefix), prefix);
        expect(readlinkSync(currentSymlinkPath(prefix))).toBe("releases/vera-three");
        expect(existsSync(old)).toBe(false);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("a restore with keepKnownGood leaves known-good on the build that last passed", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-keep-known-good-"));
    try {
        const a = writeDummyRelease(prefix, "vera-aaaa");
        const b = writeDummyRelease(prefix, "vera-bbbb");
        activateRelease(a, prefix, {}, { collect: false });
        activateRelease(b, prefix, {}, { collect: false });
        // known-good is now a, the build b replaced.
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-aaaa");
        // b fails and the host restores a. known-good must stay a, not move to the failed b.
        activateRelease(a, prefix, {}, { keepKnownGood: true, collect: false });
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-aaaa");
        expect(readlinkSync(currentSymlinkPath(prefix))).toBe(join("releases", "vera-aaaa"));
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("moving current onto the known-good build, as a rollback does, leaves known-good there and marks both as having been current", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-rollback-known-good-"));
    try {
        const a = writeDummyRelease(prefix, "vera-aaaa");
        const b = writeDummyRelease(prefix, "vera-bbbb");
        activateRelease(a, prefix, {}, { collect: false });
        activateRelease(b, prefix, {}, { collect: false });
        // A rollback from b to a, without keepKnownGood: known-good must not move to b, the build the user left.
        activateRelease(a, prefix, {}, { collect: false });
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-aaaa");
        expect(readlinkSync(currentSymlinkPath(prefix))).toBe(join("releases", "vera-aaaa"));
        expect(existsSync(join(a, WAS_CURRENT_FILE))).toBe(true);
        expect(existsSync(join(b, WAS_CURRENT_FILE))).toBe(true);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("the launcher and factory are written before current moves, so a crash after the switch leaves nothing to repair", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-launcher-first-"));
    try {
        const a = writeDummyRelease(prefix, "vera-aaaa");
        const crashed = Bun.spawnSync([process.execPath, "-e",
            `import { activateRelease } from ${JSON.stringify(join(import.meta.dir, "../../src/release/activate.ts"))};`
                + ` activateRelease(${JSON.stringify(a)}, ${JSON.stringify(prefix)}, {}, { collect: false });`,
        ], { env: { ...process.env, VERA_UPDATE_EXIT_AT: "activate:launcher-written" } });
        expect(crashed.signalCode).toBe("SIGKILL");
        expect(existsSync(launcherPath(prefix))).toBe(true);
        expect(factoryReleaseBuildId(prefix)).toBe("vera-aaaa");
        expect(existsSync(currentSymlinkPath(prefix))).toBe(false);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});
