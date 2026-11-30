import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clientFlightPaths } from "../../src/client-flight-paths.ts";
import { startClientWatchdog, type ClientWatchdog } from "../../src/host/client-watchdog.ts";
import { liveProcessDirectoryIn, postLiveProcessIn } from "../../src/live-process.ts";
import type { WindowsProcessEntry } from "../../src/windows-process-table.ts";

const homes: string[] = [];
const watchdogs: ClientWatchdog[] = [];
const epoch = Date.parse("2026-11-18T00:00:00.000Z");
const id = "00000000-0000-4000-8000-000000000001";
const createdAt = ((BigInt(epoch) + 11644473600000n) * 10000n).toString();
const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };

afterEach(() => {
    for (const watchdog of watchdogs.splice(0)) watchdog.close();
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function seed(pid: number) {
    const home = mkdtempSync(join(tmpdir(), "watchdog-win-"));
    homes.push(home);
    const runtimeDir = join(home, "runtime");
    const paths = clientFlightPaths(runtimeDir, id);
    mkdirSync(paths.directory, { recursive: true });
    writeFileSync(paths.logPath, "");
    writeFileSync(paths.heartbeatPath, new Date(epoch).toISOString());
    postLiveProcessIn(home, "tui", { pid, startedAt: new Date(epoch).toISOString(), runtimeDir, clientInstanceId: id });
    return { home, paths, record: join(liveProcessDirectoryIn(home), `${pid}.json`) };
}

test("@core Windows idle discovery skips queries until a client appears", async () => {
    const { home, record } = seed(12347);
    const contents = readFileSync(record, "utf8");
    rmSync(record);
    let time = epoch;
    let calls = 0;
    const watchdog = startClientWatchdog(home, {
        platform: "win32", now: () => time, intervalMs: 1_000_000,
        readWindowsProcessTable: async () => { calls++; return [{ pid: 12347, parentPid: 1, createdAt }]; },
    });
    watchdogs.push(watchdog);
    await flush();
    for (let i = 0; i < 10; i++) {
        time += 1_000;
        watchdog.scan();
        await flush();
    }
    expect(calls).toBe(0);
    writeFileSync(record, contents);
    time += 4_000;
    watchdog.scan();
    await flush();
    expect(calls).toBe(0);
    time += 1_000;
    watchdog.scan();
    await flush();
    expect(calls).toBe(1);
    time += 1_000;
    watchdog.scan();
    await flush();
    expect(calls).toBe(2);
});

test("@core Windows discovery is bounded across scans before querying", async () => {
    const { home } = seed(12348);
    const directory = liveProcessDirectoryIn(home);
    for (let i = 0; i < 260; i++) writeFileSync(join(directory, `unrelated-${i}`), "");
    let calls = 0;
    const watchdog = startClientWatchdog(home, {
        platform: "win32", now: () => epoch, intervalMs: 1_000_000,
        readWindowsProcessTable: async () => { calls++; return [{ pid: 12348, parentPid: 1, createdAt }]; },
    });
    watchdogs.push(watchdog);
    await flush();
    expect(calls).toBe(0);
    watchdog.scan();
    await flush();
    expect(calls).toBe(0);
    watchdog.scan();
    await flush();
    expect(calls).toBe(1);
});

test("@core Windows snapshots keep unknown records and detect subsequent PID reuse", async () => {
    const { home, paths, record } = seed(12345);
    let table: WindowsProcessEntry[] | undefined;
    let calls = 0;
    let time = epoch;
    const watchdog = startClientWatchdog(home, {
        platform: "win32", now: () => time, intervalMs: 1_000_000,
        readWindowsProcessTable: async () => { calls++; return table; },
        isAlive: () => { throw new Error("unexpected POSIX probe"); },
    });
    watchdogs.push(watchdog);
    await flush();
    expect(existsSync(record)).toBe(true);
    expect(calls).toBe(1);
    table = [{ pid: 12345, parentPid: 1 }];
    watchdog.scan();
    await flush();
    expect(existsSync(record)).toBe(true);
    expect(calls).toBe(2);
    table = [{ pid: 12345, parentPid: 1, createdAt }];
    time += 5_000;
    watchdog.scan();
    await flush();
    table = [{ pid: 12345, parentPid: 1, createdAt: (BigInt(createdAt) + 1000000000n).toString() }];
    watchdog.scan();
    await flush();
    expect(existsSync(record)).toBe(false);
    expect(readFileSync(paths.logPath, "utf8")).toContain("client_process_lost");
    expect(calls).toBe(4);
});

test("@core Windows discovery rejects a record changed during its process query", async () => {
    const { home, paths } = seed(12349);
    let finish!: (table: WindowsProcessEntry[]) => void;
    let calls = 0;
    const watchdog = startClientWatchdog(home, {
        platform: "win32", now: () => epoch, intervalMs: 1_000_000,
        readWindowsProcessTable: () => { calls++; return new Promise((resolve) => { finish = resolve; }); },
    });
    watchdogs.push(watchdog);
    await flush();
    postLiveProcessIn(home, "tui", {
        pid: 12349, startedAt: new Date(epoch).toISOString(), runtimeDir: join(home, "other"), clientInstanceId: id,
    });
    finish([{ pid: 12349, parentPid: 1, createdAt }]);
    await flush();
    watchdog.scan();
    await flush();
    expect(calls).toBe(1);
    expect(readFileSync(paths.logPath, "utf8")).toBe("");
});

test("@core Windows scans share an outstanding query and discard its result after close", async () => {
    const { home, record, paths } = seed(12346);
    let finish!: (table: WindowsProcessEntry[]) => void;
    let calls = 0;
    const watchdog = startClientWatchdog(home, {
        platform: "win32", now: () => epoch, intervalMs: 1_000_000,
        readWindowsProcessTable: () => { calls++; return new Promise((resolve) => { finish = resolve; }); },
    });
    watchdogs.push(watchdog);
    await flush();
    watchdog.scan();
    watchdog.scan();
    expect(calls).toBe(1);
    watchdog.close();
    finish([]);
    await flush();
    expect(existsSync(record)).toBe(true);
    expect(readFileSync(paths.logPath, "utf8")).toBe("");
});
