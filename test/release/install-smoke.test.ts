import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FAILED_CHECK_FILE, installRelease } from "../../src/release/install.ts";
import {
    currentReleaseBuildId,
    factoryReleaseBuildId,
    factorySymlinkPath,
    releaseDirectory,
    rollbackReleaseBuildId,
} from "../../src/release/layout.ts";
import { smokeCheckRelease } from "../../src/release/smoke.ts";
import { prefixWithOldRelease, writeVerifiableRelease } from "./update-fixtures.ts";
import { readStampedRelease } from "../../src/release/stamp.ts";

let root: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "install-smoke-"));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    for (const annex of annexes.splice(0)) annex.kill();
});

// Makes a launcher that passes both checks. Its host records an annex port that answers over HTTP and a worker record
// naming a live process, which is what the self-check looks for in a real start.
// The annex runs in its own process: the check blocks while it waits, so an annex in this process could not answer.
const annexes: { kill(): void }[] = [];
function passLauncher(releaseRoot: string): void {
    const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
    const port = probe.port;
    probe.stop(true);
    annexes.push(Bun.spawn([process.execPath, "-e",
        `Bun.serve({ port: ${port}, fetch: () => new Response("annex") }); setInterval(() => {}, 1000);`,
    ], { stdio: ["ignore", "ignore", "ignore"] }));
    writeFileSync(join(releaseRoot, "vera"), [
        "#!/bin/sh",
        "case \"$1\" in",
        "  --version) echo 0.1.0-alpha.3 ;;",
        "  boot)",
        "    mkdir -p \"$VERA_HOME/runtime/workers\"",
        `    echo '{"port":${port}}' > "$VERA_HOME/runtime/annex.json"`,
        `    echo '{"id":"w0","pid":${process.pid}}' > "$VERA_HOME/runtime/workers/w0.json"`,
        "    echo '{\"type\":\"ready\"}' ;;",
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

    test("the check runs before current moves, so a crash during it leaves the old build current", async () => {
        const { prefix } = prefixWithOldRelease(root);
        const newRoot = releaseDirectory("vera-new", prefix);
        writeVerifiableRelease(newRoot, "vera-new", "0.1.0-alpha.3");
        let currentDuringCheck: string | undefined;
        let checkedRoot: string | undefined;

        await installRelease({
            prefix,
            pack: async () => ({ releaseRoot: newRoot, manifest: readStampedRelease(newRoot) }),
            verify: () => {},
            readLiveHost: async () => undefined,
            report: () => {},
            selfCheck: (releaseRoot) => {
                currentDuringCheck = currentReleaseBuildId(prefix);
                checkedRoot = releaseRoot;
                return undefined;
            },
        });

        expect(currentDuringCheck).toBe("vera-old");
        expect(checkedRoot).toBe(newRoot);
        expect(currentReleaseBuildId(prefix)).toBe("vera-new");
        expect(rollbackReleaseBuildId(prefix)).toBe("vera-old");
    });

    test("a build that fails its check never becomes factory, even on an install that had none", async () => {
        const { prefix } = prefixWithOldRelease(root);
        // An install from before factory existed has no factory link yet.
        rmSync(factorySymlinkPath(prefix), { force: true });
        const newRoot = releaseDirectory("vera-new", prefix);
        writeVerifiableRelease(newRoot, "vera-new", "0.1.0-alpha.3");
        breakLauncher(newRoot);

        await expect(installRelease({
            prefix,
            pack: async () => ({ releaseRoot: newRoot, manifest: readStampedRelease(newRoot) }),
            verify: () => {},
            readLiveHost: async () => undefined,
            report: () => {},
        })).rejects.toThrow("did not start");

        expect(factoryReleaseBuildId(prefix)).not.toBe("vera-new");
        expect(existsSync(join(newRoot, FAILED_CHECK_FILE))).toBe(true);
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
