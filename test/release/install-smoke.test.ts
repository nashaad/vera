import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { installRelease } from "../../src/release/install.ts";
import { releaseDirectory, currentReleaseBuildId, rollbackReleaseBuildId } from "../../src/release/layout.ts";
import { smokeCheckRelease } from "../../src/release/smoke.ts";
import { prefixWithOldRelease, writeVerifiableRelease } from "./update-fixtures.ts";
import { readStampedRelease } from "../../src/release/stamp.ts";

let root: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "install-smoke-"));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

// Makes a launcher that passes both checks: --version, and a host that reports ready and then stops.
function passLauncher(releaseRoot: string): void {
    writeFileSync(join(releaseRoot, "vera"), [
        "#!/bin/sh",
        "case \"$1\" in",
        "  --version) echo 0.1.0-alpha.3 ;;",
        "  boot) echo '{\"type\":\"ready\"}' ;;",
        "  host) exit 0 ;;",
        "esac",
        "",
    ].join("\n"));
    chmodSync(join(releaseRoot, "vera"), 0o755);
}

// Makes the new release's launcher exit with a failure, as a build that will not start does.
function breakLauncher(releaseRoot: string): void {
    writeFileSync(join(releaseRoot, "vera"), "#!/bin/sh\necho 'boot failed' >&2\nexit 3\n");
    chmodSync(join(releaseRoot, "vera"), 0o755);
}

describe("a new release is checked before it is kept", () => {
    test("a build whose launcher fails --version is undone at once, and the previous build comes back", async () => {
        const { prefix, oldRoot } = prefixWithOldRelease(root);
        const newRoot = releaseDirectory("vera-new", prefix);
        writeVerifiableRelease(newRoot, "vera-new", "0.1.0-alpha.3");
        passLauncher(newRoot);
        breakLauncher(newRoot);
        const before = currentReleaseBuildId(prefix);
        const pinBefore = rollbackReleaseBuildId(prefix);

        await expect(installRelease({
            prefix,
            pack: async () => ({ releaseRoot: newRoot, manifest: readStampedRelease(newRoot) }),
            verify: () => {},
            readLiveHost: async () => undefined,
            report: () => {},
        })).rejects.toThrow("did not start");

        expect(currentReleaseBuildId(prefix)).toBe(before);
        expect(readlinkSync(join(prefix, "share", "vera", "current"))).toContain("vera-old");
        expect(rollbackReleaseBuildId(prefix)).toBe(pinBefore);
        expect(oldRoot).toBeDefined();
    });

    test("a build that passes --version leaves the build it replaced as known good", async () => {
        const { prefix } = prefixWithOldRelease(root);
        const newRoot = releaseDirectory("vera-new", prefix);
        writeVerifiableRelease(newRoot, "vera-new", "0.1.0-alpha.3");
        passLauncher(newRoot);

        await installRelease({
            prefix,
            pack: async () => ({ releaseRoot: newRoot, manifest: readStampedRelease(newRoot) }),
            verify: () => {},
            readLiveHost: async () => undefined,
            report: () => {},
        });

        expect(currentReleaseBuildId(prefix)).toBe("vera-new");
        expect(readlinkSync(join(prefix, "share", "vera", "known-good"))).toContain("vera-old");
    });
});

describe("the launcher check", () => {
    test("reports a launcher that exits non-zero, with its last stderr line", () => {
        const { prefix } = prefixWithOldRelease(root);
        const newRoot = releaseDirectory("vera-bad", prefix);
        writeVerifiableRelease(newRoot, "vera-bad", "0.1.0-alpha.3");
        breakLauncher(newRoot);
        const problem = smokeCheckRelease(newRoot, "linux");
        expect(problem).toContain("exit 3");
        expect(problem).toContain("boot failed");
    });

    test("passes a launcher that exits zero", () => {
        const { prefix } = prefixWithOldRelease(root);
        const newRoot = releaseDirectory("vera-good", prefix);
        writeVerifiableRelease(newRoot, "vera-good", "0.1.0-alpha.3");
        passLauncher(newRoot);
        expect(smokeCheckRelease(newRoot, "linux")).toBeUndefined();
    });
});
