import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultHostLockPath, defaultHostSocketPath } from "./lockfile.ts";
import { processCommandLine, processStartedAt } from "./process-identity.ts";
import { discoverResetProcesses, type ResetProcessSystem } from "./reset-discovery.ts";
import { veraRuntimeDirectoryIn } from "../profile-paths.ts";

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
    const discovery = await discoverResetProcesses(system, { home, platform: "win32" });
    expect(discovery.candidates).toEqual([]);
    expect(discovery.unproven.map((entry) => entry.pid)).toEqual([12345]);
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
