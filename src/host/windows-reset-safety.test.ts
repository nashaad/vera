import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultHostLockPath, defaultHostSocketPath } from "./lockfile.ts";
import { processCommandLine, processStartedAt } from "./process-identity.ts";
import { discoverResetProcesses, type ResetProcessSystem } from "./reset-discovery.ts";
import { veraRuntimeDirectoryIn } from "../profile-paths.ts";
import { liveProcessDirectoryIn } from "../live-process.ts";
import { runHostReset, type ResetSystem } from "./reset.ts";
import { windowsPipeName } from "./windows-pipe.ts";

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

function setup(answer: { pid: number; started_at: string } | undefined, alive: boolean): { home: string; system: ResetProcessSystem; socket: string } {
    const home = mkdtempSync(join(tmpdir(), "vera-reset-safety-"));
    homes.push(home);
    const socket = defaultHostSocketPath(home, "win32");
    const system: ResetProcessSystem = {
        listProcesses: () => { throw new Error("unexpected process list"); },
        launchHome: () => { throw new Error("unexpected environment read"); },
        startedAt: () => { throw new Error("unexpected start time read"); },
        unixSocketPaths: () => { throw new Error("unexpected socket scan"); },
        hostIdentity: async (path) => { expect(path).toBe(socket); return answer; },
        isAlive: () => alive,
    };
    return { home, system, socket };
}

const started = "2026-01-01T00:00:00.000Z";

test("Windows reset uses the home pipe and a matching live host record", async () => {
    const { home, system, socket } = setup({ pid: 12345, started_at: started }, true);
    writeFileSync(defaultHostLockPath(home), JSON.stringify({ schema_version: 1, pid: 12345, started_at: started, socket_path: socket }));
    const discovery = await discoverResetProcesses(system, { home, platform: "win32" });
    expect(discovery.candidates.map((candidate) => candidate.pid)).toEqual([12345]);
    expect(discovery.unproven).toEqual([]);
});

test("Windows reset refuses a live recorded host with no pipe identity", async () => {
    const { home, system, socket } = setup(undefined, true);
    writeFileSync(defaultHostLockPath(home), JSON.stringify({ schema_version: 1, pid: 12345, started_at: started, socket_path: socket }));
    const discovery = await discoverResetProcesses(system, { home, platform: "win32", pipeOccupied: async () => true });
    expect(discovery.candidates).toEqual([]);
    expect(discovery.unproven.map((entry) => entry.pid)).toEqual([12345]);
});

test("@core Windows reset clears absent host and worker pipes despite live PIDs", async () => {
    const { home, system, socket } = setup(undefined, true);
    const workerSocket = windowsPipeName(home, "w0");
    const lockPath = defaultHostLockPath(home);
    const workerPath = join(veraRuntimeDirectoryIn(home), "workers", "w0.json");
    mkdirSync(join(veraRuntimeDirectoryIn(home), "workers"), { recursive: true });
    writeFileSync(lockPath, JSON.stringify({ schema_version: 1, pid: 12345, started_at: started, socket_path: socket }));
    writeFileSync(workerPath, JSON.stringify({ id: "w0", pid: 12346, started_at: started, socket_path: workerSocket }));
    const probed: string[] = [];
    const pipeOccupied = async (path: string) => { probed.push(path); return false; };
    const discovery = await discoverResetProcesses(system, { home, platform: "win32", pipeOccupied });
    expect(discovery.unproven).toEqual([]);
    expect(discovery.records).toHaveLength(2);
    const resetSystem: ResetSystem = {
        ...system, commandOf: () => undefined,
        signal: () => { throw new Error("unexpected signal"); }, wait: async () => {},
    };
    let output = "";
    const result = await runHostReset({ home, assumeYes: true }, {
        platform: "win32", system: resetSystem, pipeOccupied, listWindowsPipes: async function* () {},
        confirm: async () => true, output: (text) => { output += text; }, errorOutput: (text) => { throw new Error(text); },
    });
    expect(result).toBe(0);
    expect(existsSync(lockPath)).toBe(false);
    expect(existsSync(workerPath)).toBe(false);
    expect(output).toContain("Backup:");
    expect(probed.filter((path) => path === socket).length).toBeGreaterThanOrEqual(3);
    expect(probed.filter((path) => path === workerSocket).length).toBeGreaterThanOrEqual(3);
});

test("@core Windows reset refuses present silent worker pipes and keeps page server behavior", async () => {
    const { home, system } = setup(undefined, true);
    const workerSocket = windowsPipeName(home, "w0");
    const workers = join(veraRuntimeDirectoryIn(home), "workers");
    mkdirSync(workers, { recursive: true });
    writeFileSync(join(workers, "w0.json"), JSON.stringify({ id: "w0", pid: 12346, started_at: started, socket_path: workerSocket }));
    const live = liveProcessDirectoryIn(home);
    mkdirSync(live, { recursive: true });
    writeFileSync(join(live, "12347.json"), JSON.stringify({ pid: 12347, kind: "page_server", started_at: started }));
    const occupied = await discoverResetProcesses(system, { home, platform: "win32", pipeOccupied: async () => true });
    expect(occupied.unproven.map((entry) => entry.pid)).toEqual([12346, 12347]);
    const absent = await discoverResetProcesses(system, { home, platform: "win32", pipeOccupied: async () => false });
    expect(absent.unproven.map((entry) => entry.pid)).toEqual([12347]);
});

test("Windows reset keeps a record when its pipe reappears during cleanup", async () => {
    for (const role of ["host", "worker"] as const) {
        const { home, system, socket } = setup(undefined, true);
        const path = role === "host" ? defaultHostLockPath(home) : join(veraRuntimeDirectoryIn(home), "workers", "w0.json");
        if (role === "host") {
            writeFileSync(path, JSON.stringify({ schema_version: 1, pid: 12345, started_at: started, socket_path: socket }));
        } else {
            mkdirSync(join(veraRuntimeDirectoryIn(home), "workers"), { recursive: true });
            writeFileSync(path, JSON.stringify({ id: "w0", pid: 12345, started_at: started, socket_path: windowsPipeName(home, "w0") }));
        }
        let probes = 0;
        const resetSystem: ResetSystem = { ...system, commandOf: () => undefined,
            signal: () => { throw new Error("unexpected signal"); }, wait: async () => {} };
        await expect(runHostReset({ home, assumeYes: true }, {
            platform: "win32", system: resetSystem, pipeOccupied: async () => ++probes > 1, listWindowsPipes: async function* () {},
            confirm: async () => true, output: () => {}, errorOutput: () => {},
        })).rejects.toThrow("Could not verify");
        expect(existsSync(path)).toBe(true);
    }
});

test("Unix host socket paths remain unchanged", () => {
    const home = join(tmpdir(), "vera-unix-path");
    for (const platform of ["darwin", "linux"] as const) {
        expect(defaultHostSocketPath(home, platform)).toBe(join(veraRuntimeDirectoryIn(home), "host.sock"));
    }
});

test("Windows process identity readers do not invoke ps", () => {
    expect(processStartedAt(12345, "win32")).toBeUndefined();
    expect(processCommandLine(12345, "win32")).toBeUndefined();
});
