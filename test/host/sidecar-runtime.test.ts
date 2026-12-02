import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realpath } from "node:fs/promises";

import { buildTestSidecarGuard } from "../support/sidecar-guard.ts";

import type { OwnedSidecarContribution } from "../../src/extensions/contribution-set.ts";
import { readProcessGroupSnapshot, signalVerifiedProcess, signalVerifiedProcessGroup, type ProcessGroupIdentity } from "../../src/process-group.ts";
import {
    startSidecarRuntime,
    SupervisedSidecar as RealSupervisedSidecar,
    type SidecarStatus,
} from "../../src/host/sidecar-runtime.ts";

class SupervisedSidecar extends RealSupervisedSidecar {
    constructor(options: ConstructorParameters<typeof RealSupervisedSidecar>[0]) {
        super({
            ...options,
            guardPath: options.guardPath ?? guard.path,
            onStateChange: (status) => {
                if (status.pid !== null) recordPid(status.pid);
                options.onStateChange?.(status);
            },
        });
        owned.add(this);
    }
}

let guard: Awaited<ReturnType<typeof buildTestSidecarGuard>>;
const owned = new Set<SupervisedSidecar>();
const runtimes = new Set<ReturnType<typeof startSidecarRuntime>>();
const pids = new Set<number>();
const identities = new Map<number, { identity: ProcessGroupIdentity; groupLeader: boolean }>();

function recordPid(pid: number): void {
    if (!pids.has(pid)) console.log(`recorded PID ${pid}`);
    pids.add(pid);
    const member = readProcessGroupSnapshot()?.find((entry) => entry.pid === pid);
    if (member !== undefined) {
        identities.set(pid, {
            identity: { pid, started_at: new Date(member.startedAt).toISOString() },
            groupLeader: member.group === pid,
        });
    }
}

function exited(pid: number): boolean {
    const snapshot = readProcessGroupSnapshot();
    if (snapshot === undefined) throw new Error("could not inspect process table");
    const member = snapshot.find((entry) => entry.pid === pid);
    return member === undefined || /^[ZX]/.test(member.state);
}

beforeAll(async () => { guard = await buildTestSidecarGuard(); }, 60_000);
afterEach(cleanupOwned);
afterAll(async () => { await guard?.cleanup(); });

async function cleanupOwned(): Promise<void> {
    const results = await Promise.allSettled([
        ...[...owned].map((task) => task.stop()),
        ...[...runtimes].map((runtime) => runtime.close()),
    ]);
    owned.clear();
    runtimes.clear();
    for (const pid of pids) {
        const recorded = identities.get(pid);
        if (!exited(pid) && recorded !== undefined) {
            if (recorded.groupLeader) signalVerifiedProcessGroup(recorded.identity, "SIGKILL");
            else signalVerifiedProcess(recorded.identity, "SIGKILL");
        }
        await until(() => exited(pid));
        console.log(`verified exited PID ${pid}`);
    }
    pids.clear();
    identities.clear();
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
}

const FAST_TIMING = {
    baseBackoffMs: 20,
    maxBackoffMs: 40,
    healthyRunMs: 60_000,
    failureWindowMs: 60_000,
    failuresBeforeQuarantine: 3,
    stopGraceMs: 500,
};

function contribution(
    directory: string,
    command: readonly string[],
    overrides: Partial<OwnedSidecarContribution["definition"]> = {},
): OwnedSidecarContribution {
    return {
        id: "acme.tools/worker",
        localId: "worker",
        extensionId: "acme.tools",
        extensionDirectory: directory,
        definition: {
            id: "worker",
            command,
            env: {},
            restart: true,
            ...overrides,
        },
    };
}

async function scratch(): Promise<string> {
    return realpath(await mkdtemp(join(tmpdir(), "vera-sidecar-")));
}

async function until(
    predicate: () => boolean,
    timeoutMs = 5_000,
): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() > deadline) {
            throw new Error("condition did not hold in time");
        }
        await Bun.sleep(10);
    }
}

test("@core missing guard refuses to start a sidecar", async () => {
    const root = await scratch();
    try {
        const marker = join(root, "started");
        const task = new SupervisedSidecar({
            sidecar: contribution(root, ["sh", "-c", `echo started > ${marker}`]),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "worker.log"),
            guardPath: join(root, "missing-guard"),
        });
        task.start();
        await until(() => task.status().state === "quarantined");
        expect(task.status().lastError).toContain("guard is missing");
        expect(await Bun.file(marker).exists()).toBe(false);
    } finally {
        await cleanupOwned();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core force fallback is bounded by injected timings", async () => {
    const root = await scratch();
    try {
        const fakeGuard = join(root, "guard");
        const pidFile = join(root, "guard-pid");
        await writeFile(fakeGuard, `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 60\n`);
        await chmod(fakeGuard, 0o700);
        const delays: number[] = [];
        const task = new SupervisedSidecar({
            sidecar: contribution(root, ["unused"]),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "worker.log"),
            guardPath: fakeGuard,
            timing: { ...FAST_TIMING, stopGraceMs: 40 },
            sleep: async (ms, signal) => {
                delays.push(ms);
                await new Promise<void>((resolve) => {
                    const timer = setTimeout(resolve, ms);
                    signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
                });
            },
        });
        task.start();
        await until(() => Bun.file(pidFile).size > 0);
        const pid = Number((await readFile(pidFile, "utf8")).trim());
        recordPid(pid);
        const started = performance.now();
        await task.stop();
        expect(delays).toContain(40);
        expect(performance.now() - started).toBeLessThan(1_000);
        await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
    } finally {
        await cleanupOwned();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a sidecar starts with the extension cwd, env, and VERA_SOCKET", async () => {
    const root = await scratch();
    try {
        const task = new SupervisedSidecar({
            sidecar: contribution(root, [
                "sh",
                "-c",
                'echo "$PWD|$VERA_SOCKET|$SIDE_FLAVOR"; exec sleep 60',
            ], { env: { SIDE_FLAVOR: "mint" } }),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "logs", "worker.log"),
            timing: FAST_TIMING,
        });
        task.start();
        await until(() => task.status().state === "running");
        await until(() => {
            try {
                return Bun.file(join(root, "logs", "worker.log")).size > 0;
            } catch {
                return false;
            }
        });
        const logged = await readFile(join(root, "logs", "worker.log"), "utf8");
        expect(logged.trim()).toBe(
            `${root}|${join(root, "host.sock")}|mint`,
        );
        expect(task.status().pid).not.toBeNull();
        await task.stop();
        expect(task.status().state).toBe("stopped");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a crashing sidecar restarts, then quarantines at the threshold", async () => {
    const root = await scratch();
    try {
        const states: SidecarStatus[] = [];
        const task = new SupervisedSidecar({
            sidecar: contribution(root, ["sh", "-c", "exit 3"]),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "worker.log"),
            timing: FAST_TIMING,
            onStateChange: (status) => states.push(status),
        });
        task.start();
        await until(() => task.status().state === "quarantined");
        expect(states.some((status) => status.state === "backoff")).toBe(true);
        expect(task.status().failures).toBe(
            FAST_TIMING.failuresBeforeQuarantine,
        );
        expect(task.status().lastError).toContain("exited with code 3");
        await task.stop();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core stop terminates a running child and is not recorded as a crash", async () => {
    const root = await scratch();
    try {
        const pidFile = join(root, "pid");
        const task = new SupervisedSidecar({
            sidecar: contribution(root, [
                "sh",
                "-c",
                `echo $$ > ${pidFile}; exec sleep 60`,
            ]),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "worker.log"),
            timing: FAST_TIMING,
        });
        task.start();
        await until(() => task.status().state === "running");
        await until(() => Bun.file(pidFile).size > 0);
        const pid = Number((await readFile(pidFile, "utf8")).trim());
        recordPid(pid);
        await task.stop();
        expect(task.status().state).toBe("stopped");
        expect(task.status().lastError).toBeNull();
        expect(() => process.kill(pid, 0)).toThrow();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a stubborn child is SIGKILLed after the grace period", async () => {
    const root = await scratch();
    try {
        const pidFile = join(root, "pid");
        const task = new SupervisedSidecar({
            sidecar: contribution(root, [
                "sh",
                "-c",
                `trap "" TERM; echo $$ > ${pidFile}; while true; do sleep 1; done`,
            ]),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "worker.log"),
            timing: { ...FAST_TIMING, stopGraceMs: 100 },
        });
        task.start();
        await until(() => Bun.file(pidFile).size > 0);
        const pid = Number((await readFile(pidFile, "utf8")).trim());
        recordPid(pid);
        await task.stop();
        expect(task.status().state).toBe("stopped");
        await until(() => {
            try {
                process.kill(pid, 0);
                return false;
            } catch {
                return true;
            }
        });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("restart:false runs once and stays stopped after a clean exit", async () => {
    const root = await scratch();
    try {
        const marker = join(root, "ran");
        const task = new SupervisedSidecar({
            sidecar: contribution(
                root,
                ["sh", "-c", `echo once >> ${marker}`],
                { restart: false },
            ),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "worker.log"),
            timing: FAST_TIMING,
        });
        task.start();
        await until(() => task.status().state === "stopped");
        await Bun.sleep(100);
        expect((await readFile(marker, "utf8")).trim()).toBe("once");
        await task.stop();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("restart:false quarantines on a failing exit instead of looping", async () => {
    const root = await scratch();
    try {
        const task = new SupervisedSidecar({
            sidecar: contribution(root, ["sh", "-c", "exit 7"], {
                restart: false,
            }),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "worker.log"),
            timing: FAST_TIMING,
        });
        task.start();
        await until(() => task.status().state === "quarantined");
        expect(task.status().lastError).toContain("exited with code 7");
        await task.stop();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("an unspawnable command counts as a failure, not a crash of the host", async () => {
    const root = await scratch();
    try {
        const task = new SupervisedSidecar({
            sidecar: contribution(root, ["/does/not/exist"]),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "worker.log"),
            timing: FAST_TIMING,
        });
        task.start();
        await until(() => task.status().state === "quarantined");
        expect(task.status().lastError).toContain("sidecar");
        await task.stop();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("the runtime names each log after the canonical sidecar id", async () => {
    const root = await scratch();
    try {
        const runtime = startSidecarRuntime({
            guardPath: guard.path,
            onStateChange: (status) => { if (status.pid !== null) recordPid(status.pid); },
            sidecars: [contribution(root, ["sh", "-c", "echo hi; exec sleep 60"])],
            socketPath: join(root, "host.sock"),
            logDirectory: join(root, "logs"),
            timing: FAST_TIMING,
        });
        runtimes.add(runtime);
        try {
            await until(() =>
                runtime.statuses().some((status) => status.state === "running")
            );
            const [status] = runtime.statuses();
            expect(status?.logPath).toBe(join(root, "logs", "acme.tools.worker.log"));
        } finally {
            await runtime.close();
        }
        expect(runtime.statuses().every((status) => status.state === "stopped"))
            .toBe(true);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("stop kills the whole process group, grandchildren included", async () => {
    const root = await scratch();
    try {
        const pidFile = join(root, "grandchild-pid");
        const task = new SupervisedSidecar({
            sidecar: contribution(root, [
                "sh",
                "-c",
                `sleep 60 & echo $! > ${pidFile}; wait`,
            ]),
            socketPath: join(root, "host.sock"),
            logPath: join(root, "worker.log"),
            timing: FAST_TIMING,
        });
        task.start();
        await until(() => Bun.file(pidFile).size > 0);
        const grandchild = Number((await readFile(pidFile, "utf8")).trim());
        recordPid(grandchild);
        process.kill(grandchild, 0);
        await task.stop();
        await until(() => {
            try {
                process.kill(grandchild, 0);
                return false;
            } catch {
                return true;
            }
        });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
