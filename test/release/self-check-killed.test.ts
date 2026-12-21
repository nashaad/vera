import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { packWebAssets } from "../../scripts/pack-web.ts";
import { checkoutPackRoot } from "../../src/release/layout.ts";
import { smokeCheckRelease } from "../../src/release/smoke.ts";

const repository = resolve(import.meta.dir, "../..");
const directories: string[] = [];
const started = new Set<number>();

const packRoot = checkoutPackRoot(repository);
const packRootWasThere = existsSync(packRoot);

// A host run from a checkout serves the page files `bun run pack:web` builds.
beforeAll(async () => {
    await packWebAssets(join(packRoot, "annex"));
}, 120_000);

// A build left in the checkout changes how later tests' hosts start.
afterAll(() => {
    if (!packRootWasThere) rmSync(packRoot, { recursive: true, force: true });
});

afterEach(() => {
    for (const pid of started) if (running(pid)) process.kill(pid, "SIGKILL");
    started.clear();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface CheckRelease {
    readonly releaseRoot: string;
    readonly temp: string;
    readonly driver: string;
}

// A release whose launcher and host run this checkout, so the real self-check starts a real host.
// The temporary folder is short because the host's socket path lives under it.
function checkRelease(): CheckRelease {
    const releaseRoot = mkdtempSync("/tmp/vsc-");
    directories.push(releaseRoot);
    const temp = mkdtempSync("/tmp/vsc-");
    directories.push(temp);
    const driver = join(releaseRoot, "driver.ts");
    writeFileSync(driver, [
        `import { selfCheckRelease } from ${JSON.stringify(join(repository, "src/release/smoke.ts"))};`,
        // The probe of the page server never returns, so the check stays where its host is up until it is killed.
        "globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;",
        `const problem = await selfCheckRelease(${JSON.stringify(releaseRoot)});`,
        "if (problem !== undefined) { console.error(problem); process.exit(1); }",
        "",
    ].join("\n"));
    // Keeps every child on this checkout's source, and off any release installed on this machine.
    const fromSource = `export VERA_INSTALL_PREFIX="${temp}/prefix" VERA_DEV_INSTANCE="selfcheck dev"`;
    script(join(releaseRoot, "host"), [fromSource, `exec "${process.execPath}" "${repository}/clients/host/main.ts" "$@"`].join("\n"));
    script(join(releaseRoot, "vera"), [
        fromSource,
        `export TMPDIR="${temp}"`,
        `[ "$1" = self-check ] && exec "${process.execPath}" "${driver}"`,
        `exec "${process.execPath}" "${repository}/clients/cli/main.ts" "$@"`,
    ].join("\n"));
    return { releaseRoot, temp, driver };
}

function script(path: string, body: string): void {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
}

function running(pid: number): boolean {
    try {
        process.kill(pid, 0);
    } catch {
        return false;
    }
    return !execFileSync("ps", ["-A", "-o", "pid=,stat="], { encoding: "utf8" })
        .split("\n").some((line) => new RegExp(`^\\s*${pid}\\s+Z`).test(line));
}

// The check's host, once it, its page server and a worker are up: the host and everything under it.
function checkProcesses(temp: string): number[] | undefined {
    const home = readdirSync(temp).find((name) => name.startsWith("vera-self-check-"));
    if (home === undefined) return undefined;
    const runtime = join(temp, home, "runtime");
    if (!existsSync(join(runtime, "page-server.json")) || !existsSync(join(runtime, "workers"))) return undefined;
    if (!readdirSync(join(runtime, "workers")).some((name) => name.endsWith(".json"))) return undefined;
    const host = (JSON.parse(readFileSync(join(runtime, "host.json"), "utf8")) as { pid: number }).pid;
    const table = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
        .split("\n").map((line) => line.trim().split(/\s+/).map(Number));
    const found = [host];
    for (const parent of found) {
        for (const [pid, ppid] of table) if (ppid === parent) found.push(pid!);
    }
    return found;
}

async function waitFor<T>(what: string, limitMs: number, probe: () => T | undefined): Promise<T> {
    const deadline = Date.now() + limitMs;
    for (;;) {
        const value = probe();
        if (value !== undefined) return value;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((done) => setTimeout(done, 20));
    }
}

function allGone(pids: readonly number[], limitMs: number): Promise<true> {
    return waitFor(`processes ${pids.join(" ")} to exit`, limitMs, () => pids.some(running) ? undefined : true);
}

test("a self-check killed with SIGKILL takes its host, page server and workers with it", async () => {
    const { releaseRoot, temp, driver } = checkRelease();
    const check = Bun.spawn([process.execPath, driver], {
        env: { ...process.env, TMPDIR: temp, VERA_HOME: releaseRoot },
        stdio: ["ignore", "ignore", "inherit"],
    });
    started.add(check.pid);
    const pids = await waitFor("the check host", 60_000, () => checkProcesses(temp));
    for (const pid of pids) started.add(pid);
    expect(pids.length).toBeGreaterThanOrEqual(3);
    check.kill("SIGKILL");
    // Under the 30 s a worker waits to be adopted, so only a clean host close passes.
    await allGone(pids, 20_000);
}, 120_000);

test("cancelling the check through its signal leaves no host, page server or worker", async () => {
    const { releaseRoot, temp } = checkRelease();
    const cancel = new AbortController();
    const checked = smokeCheckRelease(releaseRoot, cancel.signal);
    const pids = await waitFor("the check host", 60_000, () => checkProcesses(temp));
    for (const pid of pids) started.add(pid);
    cancel.abort();
    expect(await checked).toBe("cancelled");
    // The whole group is killed, so a worker may use its 30 s adoption wait.
    await allGone(pids, 45_000);
}, 150_000);
