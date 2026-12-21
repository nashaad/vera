import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { HOST_CLOSE_DEADLINE_MS } from "../../clients/host/process-lifecycle.ts";
import { readProcessGroupSnapshot, signalVerifiedProcess, signalVerifiedProcessGroup, type ProcessGroupIdentity } from "../../src/process-group.ts";
import { startResidentHost, type ResidentHost } from "../../src/host/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { buildTestSidecarGuard } from "../support/sidecar-guard.ts";
import { socketTest } from "../support/socket-probe.ts";
import { sourceTestHome } from "../support/source-test-home.mjs";

let guard: Awaited<ReturnType<typeof buildTestSidecarGuard>>;
const posixSocketTest = process.platform === "win32" ? test.skip : socketTest;

beforeAll(async () => { guard = await buildTestSidecarGuard(); }, 60_000);
afterAll(async () => { await guard?.cleanup(); });

interface Fixture {
    readonly child: number;
    readonly grandchild: number;
    readonly guard: ProcessGroupIdentity;
    readonly group: ProcessGroupIdentity;
}

async function writeSidecarExtension(root: string): Promise<string> {
    const directory = join(root, "extensions", "acme.echo");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "extension.ts"), "export function activate() {}\n");
    await writeFile(join(directory, "worker.sh"), [
        "trap '' TERM",
        "/bin/sh -c 'trap \"\" TERM; while :; do printf x >> \"$HEARTBEAT_FILE\"; sleep 0.1; done' &",
        "grandchild=$!",
        "printf '%s %s %s\\n' \"$$\" \"$grandchild\" \"$PPID\" > \"$PIDS_FILE\"",
        "printf '%s\\n' \"$VERA_SOCKET\" > \"$SOCKET_FILE\"",
        "wait \"$grandchild\"",
        "",
    ].join("\n"));
    await writeFile(join(directory, "vera.extension.json"), JSON.stringify({
        id: "acme.echo",
        version: "1.0.0",
        sdk: "1",
        entrypoint: "./extension.ts",
        capabilities: [],
        contributes: {
            sidecars: [{
                id: "echo",
                command: ["sh", "worker.sh"],
                env: {
                    PIDS_FILE: join(root, "sidecar-pids"),
                    SOCKET_FILE: join(root, "sidecar-socket"),
                    HEARTBEAT_FILE: join(root, "heartbeat"),
                },
            }],
        },
    }));
    return directory;
}

async function waitFor<T>(read: () => T | null | Promise<T | null>, timeoutMs = 10_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    do {
        const value = await read();
        if (value !== null) return value;
        await Bun.sleep(20);
    } while (Date.now() < deadline);
    throw new Error("condition did not hold in time");
}

async function fixtureProcesses(root: string, check?: () => void): Promise<Fixture> {
    return waitFor(async () => {
        check?.();
        const text = await readFile(join(root, "sidecar-pids"), "utf8").catch(() => "");
        const [child, grandchild, guardPid] = text.trim().split(/\s+/).map(Number);
        if (!Number.isSafeInteger(child) || !Number.isSafeInteger(grandchild) || !Number.isSafeInteger(guardPid)
            || !child || !grandchild || !guardPid || guardPid < 2) return null;
        const snapshot = readProcessGroupSnapshot();
        const leader = snapshot?.find((member) => member.pid === child && member.group === child);
        const descendant = snapshot?.find((member) => member.pid === grandchild && member.group === child);
        const guard = snapshot?.find((member) => member.pid === guardPid);
        if (leader === undefined || descendant === undefined || guard === undefined) return null;
        return {
            child,
            grandchild,
            guard: { pid: guardPid, started_at: new Date(guard.startedAt).toISOString() },
            group: { pid: child, started_at: new Date(leader.startedAt).toISOString() },
        };
    });
}

function processGone(pid: number): boolean {
    const snapshot = readProcessGroupSnapshot();
    if (snapshot === undefined) throw new Error("could not inspect process table");
    const member = snapshot.find((entry) => entry.pid === pid);
    return member === undefined || /^[ZX]/.test(member.state);
}

async function waitForFixtureExit(fixture: Fixture, timeoutMs = 5_000): Promise<void> {
    await waitFor(() => processGone(fixture.child) && processGone(fixture.grandchild)
        && processGone(fixture.guard.pid) ? true : null, timeoutMs);
}

async function stopFixtureIfNeeded(fixture: Fixture | null): Promise<void> {
    if (fixture === null) return;
    if (!processGone(fixture.child) || !processGone(fixture.grandchild)) {
        signalVerifiedProcessGroup(fixture.group, "SIGKILL");
    }
    if (!processGone(fixture.guard.pid)) signalVerifiedProcess(fixture.guard, "SIGKILL");
    await waitForFixtureExit(fixture);
}

async function expectHeartbeatStopped(root: string): Promise<void> {
    const path = join(root, "heartbeat");
    const before = await readFile(path, "utf8");
    expect(before.length).toBeGreaterThan(0);
    await Bun.sleep(250);
    expect(await readFile(path, "utf8")).toBe(before);
}

posixSocketTest("@core a sidecar and grandchild stop after the host is killed", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vera-sidecar-host-")));
    let fixture: Fixture | null = null;
    let host: ReturnType<typeof Bun.spawn> | null = null;
    let pageServer: ProcessGroupIdentity | null = null;
    try {
        const extension = await writeSidecarExtension(root);
        const script = fileURLToPath(new URL("../support/sidecar-host-process.ts", import.meta.url));
        host = Bun.spawn([process.execPath, script], {
            cwd: root,
            env: {
                ...process.env,
                HOME: sourceTestHome(join(root, "user")),
                VERA_HOME: root,
                VERA_DEV_INSTANCE: "sidecar-test sidecar-test",
                VERA_TEST_SIDECAR_ROOT: root,
                VERA_TEST_SIDECAR_EXTENSION: extension,
                VERA_TEST_SIDECAR_GUARD: guard.path,
            },
            stdin: "ignore",
            stdout: "inherit",
            stderr: "inherit",
        });
        fixture = await fixtureProcesses(root, () => {
            if (host?.exitCode !== null) throw new Error(`fixture host exited before starting its sidecar: ${host?.exitCode}`);
        });
        const socket = await waitFor(async () => {
            const value = await readFile(join(root, "sidecar-socket"), "utf8").catch(() => "");
            return value === "" ? null : value.trim();
        });
        expect(socket).toBe(join(root, "host.sock"));
        const ready = await waitFor(async () => {
            const text = await readFile(join(root, "host-ready.json"), "utf8").catch(() => "");
            return text === "" ? null : JSON.parse(text) as { pid: number; pageServerPid?: number };
        });
        expect(ready.pid).toBe(host.pid);
        if (ready.pageServerPid !== undefined) {
            const entry = readProcessGroupSnapshot()?.find((member) => member.pid === ready.pageServerPid);
            if (entry !== undefined) pageServer = { pid: entry.pid, started_at: new Date(entry.startedAt).toISOString() };
        }
        console.log(`sidecar fixture host=${host.pid} guard=${fixture.guard.pid} group=${fixture.child} grandchild=${fixture.grandchild} page server=${pageServer?.pid ?? "none"}`);
        host.kill("SIGKILL");
        await host.exited;
        await waitForFixtureExit(fixture);
        if (pageServer !== null) await waitFor(() => processGone(pageServer!.pid) ? true : null, 5_000);
        await expectHeartbeatStopped(root);
    } finally {
        if (host !== null && host.exitCode === null) host.kill("SIGKILL");
        if (host !== null) await host.exited;
        if (fixture === null) {
            await Bun.sleep(1_500);
            const text = await readFile(join(root, "sidecar-pids"), "utf8").catch(() => "");
            if (text !== "") fixture = await fixtureProcesses(root).catch(() => null);
        }
        await stopFixtureIfNeeded(fixture);
        if (pageServer !== null && !processGone(pageServer.pid)) signalVerifiedProcess(pageServer, "SIGKILL");
        if (pageServer !== null) await waitFor(() => processGone(pageServer!.pid) ? true : null, 5_000);
        await rm(root, { recursive: true, force: true });
    }
}, 30_000);

posixSocketTest("@core sidecar shutdown starts before blocked host teardown", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vera-sidecar-close-")));
    let host: ResidentHost | null = null;
    let fixture: Fixture | null = null;
    let releaseServer = (): void => undefined;
    let closing: Promise<void> | null = null;
    try {
        const extension = await writeSidecarExtension(root);
        host = await startResidentHost({
            home: root,
            config: {
                schema_version: 1,
                provider: "openrouter",
                model: "faux/test",
                approval_mode: "auto",
                extensions: [{ path: extension, enabled: true, config: {} }],
            },
            createAdapter: () => new FauxAdapter([]),
            inProcessWorker: true,
            socketPath: join(root, "host.sock"),
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
            eventLogDirectory: join(root, "logs"),
            sidecarLogDirectory: join(root, "sidecar-logs"),
            sidecarGuardPath: guard.path,
        });
        fixture = await fixtureProcesses(root);
        console.log(`sidecar close fixture guard=${fixture.guard.pid} group=${fixture.child} grandchild=${fixture.grandchild}`);
        const originalClose = host.server.close.bind(host.server);
        let serverBlocked = (): void => undefined;
        const blocked = new Promise<void>((resolve) => { serverBlocked = resolve; });
        const release = new Promise<void>((resolve) => { releaseServer = resolve; });
        host.server.close = async () => {
            serverBlocked();
            await release;
            await originalClose();
        };
        const started = Date.now();
        closing = host.close();
        await Promise.race([blocked, Bun.sleep(HOST_CLOSE_DEADLINE_MS).then(() => { throw new Error("server close was not reached"); })]);
        await waitForFixtureExit(fixture, HOST_CLOSE_DEADLINE_MS);
        expect(Date.now() - started).toBeLessThan(HOST_CLOSE_DEADLINE_MS);
        await expectHeartbeatStopped(root);
    } finally {
        releaseServer();
        if (closing !== null) await closing;
        else if (host !== null) await host.close();
        await stopFixtureIfNeeded(fixture);
        await rm(root, { recursive: true, force: true });
    }
}, 30_000);
