import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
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
import { runLimited, selfCheckRelease, smokeCheckRelease } from "../../src/release/smoke.ts";
import { prefixWithOldRelease, writeVerifiableRelease } from "./update-fixtures.ts";
import { readStampedRelease } from "../../src/release/stamp.ts";

let root: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "install-smoke-"));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    for (const pageServer of pageServers.splice(0)) pageServer.kill();
});

// Makes a launcher and a host that pass both checks. Its host records a page server port that answers over HTTP and a worker record
// naming a live process, which is what the self-check looks for in a real start.
// The page server runs in its own process: the check blocks while it waits, so a page server in this process could not answer.
const pageServers: { kill(): void }[] = [];
function passLauncher(releaseRoot: string): void {
    const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
    const port = probe.port;
    probe.stop(true);
    pageServers.push(Bun.spawn([process.execPath, "-e",
        `Bun.serve({ port: ${port}, fetch: () => new Response("page server") }); setInterval(() => {}, 1000);`,
    ], { stdio: ["ignore", "ignore", "ignore"] }));
    writeFileSync(join(releaseRoot, "vera"), [
        "#!/bin/sh",
        "case \"$1\" in",
        "  --version) echo 0.1.0-alpha.3 ;;",
        // The build's own `vera self-check` is TypeScript; this stand-in passes it, and the tests below run the real
        // body against the host beside it.
        "  self-check) exit 0 ;;",
        "esac",
        "",
    ].join("\n"));
    chmodSync(join(releaseRoot, "vera"), 0o755);
    writeHost(releaseRoot, [
        "mkdir -p \"$VERA_HOME/runtime/workers\"",
        `echo '{"port":${port}}' > "$VERA_HOME/runtime/page-server.json"`,
        `echo '{"id":"w0","pid":${process.pid}}' > "$VERA_HOME/runtime/workers/w0.json"`,
        "echo 'Session worker ready'",
        "exec cat >/dev/null",
    ]);
}

// Stands in for the release's host, which the self-check starts and stops by closing its stdin.
function writeHost(releaseRoot: string, lines: readonly string[]): void {
    writeFileSync(join(releaseRoot, "host"), ["#!/bin/sh", ...lines, ""].join("\n"));
    chmodSync(join(releaseRoot, "host"), 0o755);
}

// Makes the new release's launcher exit with a failure, as a build that will not start does.
function breakLauncher(releaseRoot: string): void {
    writeFileSync(join(releaseRoot, "vera"), "#!/bin/sh\necho 'boot failed' >&2\nexit 3\n");
    chmodSync(join(releaseRoot, "vera"), 0o755);
    writeHost(releaseRoot, ["echo 'boot failed' >&2", "exit 3"]);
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
            selfCheck: async (releaseRoot) => {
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
    test("reports a release whose self-check exits non-zero, with its last stderr line", async () => {
        const { prefix } = prefixWithOldRelease(root);
        const newRoot = releaseDirectory("vera-bad", prefix);
        writeVerifiableRelease(newRoot, "vera-bad", "0.1.0-alpha.3");
        breakLauncher(newRoot);
        const problem = await smokeCheckRelease(newRoot, undefined, "linux");
        expect(problem).toContain("exit 3");
        expect(problem).toContain("boot failed");
    });

    test("passes a release whose self-check exits zero", async () => {
        const { prefix } = prefixWithOldRelease(root);
        const newRoot = releaseDirectory("vera-good", prefix);
        writeVerifiableRelease(newRoot, "vera-good", "0.1.0-alpha.3");
        passLauncher(newRoot);
        expect(await smokeCheckRelease(newRoot, undefined, "linux")).toBeUndefined();
    });
});

describe("the self-check body", () => {
    test("passes a build whose host reports ready with its page server answering and a worker alive", async () => {
        const { prefix } = prefixWithOldRelease(root);
        const newRoot = releaseDirectory("vera-good", prefix);
        writeVerifiableRelease(newRoot, "vera-good", "0.1.0-alpha.3");
        passLauncher(newRoot);
        expect(await selfCheckRelease(newRoot)).toBeUndefined();
    });

    test("fails a build whose boot fails, with the reason", async () => {
        const { prefix } = prefixWithOldRelease(root);
        const newRoot = releaseDirectory("vera-bad", prefix);
        writeVerifiableRelease(newRoot, "vera-bad", "0.1.0-alpha.3");
        breakLauncher(newRoot);
        expect(await selfCheckRelease(newRoot)).toContain("boot failed");
    });

    test("gives the error line of a host that crashed, not the version line after it", async () => {
        writeHost(root, ["echo 'error: no settings' >&2", "echo 'Bun v1.0.0' >&2", "exit 1"]);
        expect(await selfCheckRelease(root)).toBe("the host did not start: exit 1: error: no settings");
    });

    test("fails a build whose host stops after its page server and worker answered", async () => {
        passLauncher(root);
        const host = readFileSync(join(root, "host"), "utf8").replace(/\nexec cat[^\n]*/, "\necho 'error: gone' >&2\nexit 7");
        writeFileSync(join(root, "host"), host);
        expect(await selfCheckRelease(root)).toContain("exit 7: error: gone");
    });

    test("fails a build whose host is ready but records no page server", async () => {
        writeHost(root, ["echo 'Session worker ready'", "exec cat >/dev/null"]);
        expect(await selfCheckRelease(root)).toBe("the page server did not record a port");
    }, 30_000);
});

// Gone or a zombie: a killed child whose parent died waits for init to reap it.
function running(pid: number): boolean {
    try {
        process.kill(pid, 0);
    } catch {
        return false;
    }
    try {
        return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
    } catch {
        return true;
    }
}

describe("the time limit", () => {
    // A launcher that ignores SIGTERM and leaves a child holding its output, as a hung build behind the release shell does.
    test("kills the whole process tree at the limit, even when a child holds the output open", async () => {
        const launcher = join(root, "hang");
        const marker = join(root, "child.pid");
        writeFileSync(launcher, `#!/bin/sh\ntrap '' TERM\nsleep 60 &\necho $! > '${marker}'\nwait\n`);
        chmodSync(launcher, 0o755);
        const started = Date.now();
        const run = await runLimited(launcher, [], { limitMs: 1_000 });
        expect(run.timedOut).toBe(true);
        expect(Date.now() - started).toBeLessThan(5_000);
        const child = Number(Bun.file(marker).size > 0 ? await Bun.file(marker).text() : "0");
        expect(child).toBeGreaterThan(0);
        await Bun.sleep(200);
        expect(running(child)).toBe(false);
    });

    test("ends soon after the command exits, even when a child it left holds the output", async () => {
        const launcher = join(root, "leaves-child");
        const marker = join(root, "left.pid");
        writeFileSync(launcher, `#!/bin/sh\nsleep 30 &\necho $! > '${marker}'\necho done\nexit 0\n`);
        chmodSync(launcher, 0o755);
        const started = Date.now();
        const run = await runLimited(launcher, [], { limitMs: 20_000 });
        expect(run.timedOut).toBe(false);
        expect(run.code).toBe(0);
        expect(run.stdout).toContain("done");
        expect(Date.now() - started).toBeLessThan(5_000);
        process.kill(Number(await Bun.file(marker).text()), "SIGKILL");
    });

    test("a cancel kills the tree at once", async () => {
        const launcher = join(root, "slow");
        writeFileSync(launcher, "#!/bin/sh\nsleep 60\n");
        chmodSync(launcher, 0o755);
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 200);
        const started = Date.now();
        const run = await runLimited(launcher, [], { limitMs: 30_000, signal: controller.signal });
        expect(run.error?.message).toBe("cancelled");
        expect(Date.now() - started).toBeLessThan(3_000);
    });
});
