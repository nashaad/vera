import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildTestSidecarGuard } from "../support/sidecar-guard.ts";

// The log monitor must end with its owner however the owner dies. macOS only.
const mac = process.platform === "darwin";
const FIXTURE = fileURLToPath(new URL("./monitor-owner.fixture.ts", import.meta.url));
const GONE_MS = 5000;
const READY_MS = 8000;
const TEST_MS = 20_000;
const POLL_MS = 50;

let guard: { path: string; cleanup(): Promise<void> } | undefined;
const temporary: string[] = [];

beforeAll(async () => {
    if (!mac) return;
    guard = await buildTestSidecarGuard();
});

afterAll(async () => {
    await guard?.cleanup();
    for (const directory of temporary) rmSync(directory, { recursive: true, force: true });
});

interface Owner {
    readonly child: ChildProcess;
    readonly suffix: string;
    readonly monitor: string;
}

test("@core SIGKILL to a sandbox owner ends the log stream it started", async () => {
    if (!mac) return;
    const owner = await startOwner();
    try {
        expect(logStreamsFor(owner.suffix)).toHaveLength(1);
        process.kill(owner.child.pid!, "SIGKILL");
        expect(await waitForLogStreamsGone(owner.suffix)).toEqual([]);
    } finally {
        killLeftovers(owner);
    }
}, TEST_MS);

test("@core SIGKILL to a sandbox owner's process group ends the log stream it started", async () => {
    if (!mac) return;
    const owner = await startOwner();
    try {
        expect(logStreamsFor(owner.suffix)).toHaveLength(1);
        process.kill(-owner.child.pid!, "SIGKILL");
        expect(await waitForLogStreamsGone(owner.suffix)).toEqual([]);
    } finally {
        killLeftovers(owner);
    }
}, TEST_MS);

test("@core the monitor is confirmed from the default macOS temp folder", async () => {
    if (!mac) return;
    // This path runs through the /var link; the test runner's own TMPDIR may already be resolved.
    const temporaryFolder = execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim();
    const owner = await startOwner({ TMPDIR: temporaryFolder });
    try {
        expect(owner.monitor).toBe("confirmed");
    } finally {
        killLeftovers(owner);
    }
}, TEST_MS);

async function startOwner(env: Record<string, string> = {}): Promise<Owner> {
    const workspace = mkdtempSync(join(tmpdir(), "vera-monitor-owner-"));
    temporary.push(workspace);
    const child = spawn(process.execPath, [FIXTURE, guard!.path, workspace], {
        cwd: workspace,
        env: { ...process.env, ...env },
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
    });
    try {
        return { child, ...await readReadyLine(child) };
    } catch (error) {
        killGroup(child);
        throw error;
    }
}

function readReadyLine(child: ChildProcess): Promise<Omit<Owner, "child">> {
    return new Promise((resolve, reject) => {
        const lines = createInterface({ input: child.stdout! });
        const timer = setTimeout(() => reject(new Error("the owner fixture did not start")), READY_MS);
        lines.on("line", (line) => {
            const match = /^READY (\S+) (\S+)$/.exec(line);
            if (match === null) return;
            clearTimeout(timer);
            lines.close();
            resolve({ suffix: match[1]!, monitor: match[2]! });
        });
        child.on("exit", () => {
            clearTimeout(timer);
            reject(new Error("the owner fixture exited before it was ready"));
        });
    });
}

async function waitForLogStreamsGone(suffix: string): Promise<string[]> {
    const deadline = Date.now() + GONE_MS;
    let streams = logStreamsFor(suffix);
    while (streams.length > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        streams = logStreamsFor(suffix);
    }
    return streams;
}

function logStreamsFor(suffix: string): string[] {
    return processLines().filter((line) => {
        const columns = line.trim().split(/\s+/);
        return columns[2]?.endsWith("/log") === true && line.includes(`_${suffix}_SBX`);
    });
}

function killGroup(child: ChildProcess): void {
    try {
        process.kill(-child.pid!, "SIGKILL");
    } catch {
        // The group is already gone.
    }
}

function killLeftovers(owner: Owner): void {
    killGroup(owner.child);
    for (const line of processLines()) {
        if (!line.includes(`_${owner.suffix}_SBX`)) continue;
        const pid = Number(line.trim().split(/\s+/)[0]);
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // Exited between the listing and the kill.
        }
    }
}

function processLines(): string[] {
    return execFileSync("ps", ["-Ao", "pid=,ppid=,comm=,args="], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line.trim().length > 0);
}
