import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../clients/cli/main.ts";
import { diagnoseVeraProcesses, renderVeraDoctor } from "../clients/process-doctor.ts";
import { inspectWindowsProcesses } from "../clients/windows-process-doctor.ts";
import { defaultHostLockPath, defaultHostSocketPath } from "../src/host/lockfile.ts";
import { liveProcessDirectoryIn, postLiveProcessIn } from "../src/live-process.ts";
import { windowsPipeName } from "../src/host/windows-pipe.ts";
import { readWindowsProcessTable } from "../src/windows-process-table.ts";

const started = "2026-01-01T00:00:00.000Z";
const createdAt = ((BigInt(Date.parse(started)) + 11_644_473_600_000n) * 10_000n).toString();

test("@core Windows process table reads the current process", () => {
    if (process.platform !== "win32") return;
    const table = readWindowsProcessTable();
    expect(table).toBeDefined();
    expect(table?.some((entry) => entry.pid === process.pid)).toBe(true);
});

for (const args of [["doctor"], ["doctor", "--check-providers"], ["prune"]]) {
    test(`@core Windows ${args.join(" ")} CLI checks an empty home`, () => {
        if (process.platform !== "win32") return;
        const home = mkdtempSync(join(process.cwd(), ".doctor-smoke-"));
        try {
            const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
                !/^(?:VERA_|.*(?:API_KEY|TOKEN|SECRET|PASSWORD))/i.test(name)
            ));
            environment.VERA_HOME = home;
            const child = Bun.spawnSync([process.execPath, join(process.cwd(), "clients", "cli", "main.ts"), ...args], {
                env: environment, stdin: "ignore", stdout: "pipe", stderr: "pipe",
            });
            const text = child.stdout.toString() + child.stderr.toString();
            expect(child.exitCode, text).toBe(0);
            if (args[0] === "doctor") expect(text).toContain("Not applicable on Windows");
            else expect(text).toContain("No recorded Vera processes");
            expect(text).not.toContain('Executable not found in $PATH: "ps"');
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
}

test("@core Windows doctor recognizes a page server started by an older release", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-win-doctor-old-"));
    try {
        const directory = liveProcessDirectoryIn(home);
        mkdirSync(directory, { recursive: true });
        const commands = ["bun C:\\vera\\src\\annex\\main.ts --home x", "C:\\vera\\vera-annex.cmd --home x", "bun C:\\vera\\other.ts"];
        const table = commands.map((commandLine, index) => ({ pid: 12350 + index, parentPid: 1, createdAt, commandLine }));
        for (const { pid } of table) {
            writeFileSync(join(directory, `${pid}.json`), JSON.stringify({
                schema_version: 1, pid, kind: "annex", started_at: started, runtime_dir: join(home, "runtime"),
            }));
        }
        const windows = await inspectWindowsProcesses(home, {
            table: () => table,
            hostIdentity: async () => undefined,
            pipeOccupied: async () => false,
        });
        const statuses = windows.records.map(({ pid, kind, status }) => [pid, kind, status]).sort();
        expect(statuses).toEqual([
            [12350, "page_server", "running"],
            [12351, "page_server", "running"],
            [12352, "page_server", "unverified"],
        ]);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core Windows doctor reports recorded processes without using ps or signalling", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-win-doctor-"));
    try {
        postLiveProcessIn(home, "worker", { pid: 12346, startedAt: started, runtimeDir: join(home, "runtime") });
        const socket = windowsPipeName(home, "w0");
        const workers = join(home, "runtime", "workers");
        mkdirSync(workers, { recursive: true });
        writeFileSync(join(workers, "w0.json"), JSON.stringify({ id: "w0", pid: 12347, started_at: started, socket_path: socket }));
        const windows = await inspectWindowsProcesses(home, {
            table: () => [
                { pid: 12346, parentPid: 1, createdAt, commandLine: "bun C:\\vera\\src\\host\\worker\\entry.ts" },
                { pid: 12347, parentPid: 1, createdAt },
            ],
            hostIdentity: async () => undefined,
            pipeOccupied: async () => true,
            selfPid: 999,
        });
        expect(windows.records).toMatchObject([
            { pid: 12346, kind: "worker", status: "running" },
            { pid: 12347, kind: "worker record", status: "running" },
        ]);
        expect(windows.issues).toEqual([]);
        const report = await diagnoseVeraProcesses({
            platform: "win32", runtimeDir: join(home, "runtime"), inspectWindows: async () => windows,
            sampleProcesses: async () => { throw new Error("unexpected ps"); },
        });
        expect(report.healthy).toBe(true);
        expect(renderVeraDoctor(report)).toContain("Result: healthy");
        expect(report.processes).toEqual([]);
        const unavailable = await inspectWindowsProcesses(home, { table: () => undefined });
        expect(unavailable.available).toBe(false);
        expect(unavailable.issues.join(" ")).toContain("unknown");
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core Windows doctor classifies missing, reused and contradictory process records", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-win-doctor-status-"));
    try {
        for (const pid of [101, 102, 103, 104, 105, 106]) {
            postLiveProcessIn(home, "worker", { pid, startedAt: started, runtimeDir: join(home, "runtime") });
        }
        const report = await inspectWindowsProcesses(home, {
            selfPid: 999,
            table: () => [
                { pid: 102, parentPid: 1, createdAt: (BigInt(createdAt) + 200_000_000n).toString() },
                { pid: 103, parentPid: 1, createdAt, commandLine: "bun C:\\vera\\clients\\host\\main.ts" },
                { pid: 104, parentPid: 1, createdAt: "invalid" },
                { pid: 105, parentPid: 1, createdAt },
                { pid: 106, parentPid: 1 },
            ],
        });
        const status = (pid: number) => report.records.find((record) => record.pid === pid)?.status;
        expect(status(101)).toBe("stale");
        expect(status(102)).toBe("stale");
        expect(status(103)).toBe("unverified");
        expect(status(104)).toBe("unverified");
        expect(status(105)).toBe("running");
        expect(status(106)).toBe("unverified");
        expect(report.issues.join("\n")).toContain("PID 103: command line does not confirm the recorded role.");
        expect(report.issues.join("\n")).toContain("PID 104: recorded process identity is unverified.");
        expect(report.issues.join("\n")).toContain("PID 106: recorded process identity is unverified.");
        expect(report.issues.join("\n")).not.toContain("PID 101:");
        expect(report.issues.join("\n")).not.toContain("PID 102:");
        expect(report.issues.join("\n")).not.toContain("PID 105:");
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core Windows doctor only verifies a host answering its home pipe", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-win-doctor-host-"));
    try {
        const socket = defaultHostSocketPath(home, "win32");
        const lock = { schema_version: 1, pid: 12345, started_at: started, socket_path: socket };
        writeFileSync(defaultHostLockPath(home), JSON.stringify(lock));
        const options = {
            table: () => [{ pid: 12345, parentPid: 1, createdAt }],
            pipeOccupied: async () => true,
            selfPid: 999,
        };
        const verified = await inspectWindowsProcesses(home, { ...options, hostIdentity: async () => ({ pid: 12345, started_at: started }) });
        expect(verified.hostPid).toBe(12345);
        expect(verified.hostRecord).toMatchObject(lock);
        const silent = await inspectWindowsProcesses(home, { ...options, hostIdentity: async () => undefined });
        expect(silent.hostPid).toBeUndefined();
        expect(silent.issues.join(" ")).toContain("cannot be verified");
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core Windows doctor runs process, tmux and provider checks without signalling", async () => {
    for (const args of [["doctor"], ["doctor", "--check-providers"]]) {
        let output = "";
        let checked: boolean | undefined;
        const code = await runCli(args, {
            platform: "win32", dispatchToHostRelease: async () => undefined,
            inspectWindowsProcesses: async () => ({ available: true, records: [], issues: [] }),
            providerDoctor: async (options) => { checked = options.checkNetwork; return { providers: [], networkChecked: options.checkNetwork === true }; },
            stopStrayProcesses: () => { throw new Error("unexpected signal"); },
            sweepTmuxSockets: () => { throw new Error("unexpected sweep"); },
            stdout: { write(text) { output += text; } }, stderr: { write() {} },
        });
        expect(code).toBe(0);
        expect(checked).toBe(args.length > 1);
        expect(output).toContain("Not applicable on Windows");
        expect(output).toContain("Result: healthy");
    }
});

test("@core Windows prune reports unverified records without stopping them", async () => {
    let output = "";
    const code = await runCli(["prune"], {
        platform: "win32",
        dispatchToHostRelease: async () => undefined,
        inspectWindowsProcesses: async () => ({ available: true, records: [{ pid: 42, kind: "worker", status: "unverified" }], issues: ["PID 42: unverified."] }),
        stopPruneProcess: () => { throw new Error("unexpected signal"); },
        confirmHostStop: () => { throw new Error("unexpected confirmation"); },
        stdout: { write(text) { output += text; } }, stderr: { write() {} },
    });
    expect(code).toBe(1);
    expect(output).toContain("PID 42 worker: unverified");
    expect(output).toContain("left running");
});

test("@core Windows prune leaves running non-host processes alone", async () => {
    let output = "";
    const code = await runCli(["prune"], {
        platform: "win32", dispatchToHostRelease: async () => undefined,
        inspectWindowsProcesses: async () => ({ available: true, records: [{ pid: 42, kind: "worker", status: "running" }], issues: [] }),
        stopPruneProcess: () => { throw new Error("unexpected signal"); },
        confirmHostStop: () => { throw new Error("unexpected confirmation"); },
        stdout: { write(text) { output += text; } }, stderr: { write() {} },
    });
    expect(code).toBe(0);
    expect(output).toContain("PID 42 worker: running");
    expect(output).toContain("Recorded processes were left running.");
});

test("@core Windows prune requests a confirmed host stop without signalling", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-win-prune-host-"));
    const previous = process.env.VERA_HOME;
    try {
        process.env.VERA_HOME = home;
        const socket = defaultHostSocketPath(home, "win32");
        const lock = { schema_version: 1 as const, pid: 12345, started_at: started, socket_path: socket };
        writeFileSync(defaultHostLockPath(home), JSON.stringify(lock));
        let requests = 0;
        const code = await runCli(["prune"], {
            platform: "win32", dispatchToHostRelease: async () => undefined,
            inspectWindowsProcesses: async () => ({ available: true, hostPid: lock.pid, hostRecord: lock, records: [{ pid: lock.pid, kind: "host", status: "host" }], issues: [] }),
            confirmHostStop: () => true,
            requestWindowsPruneStop: async (record) => { expect(record).toMatchObject(lock); requests += 1; return { type: "accepted" }; },
            stopPruneProcess: () => { throw new Error("unexpected signal"); },
            stdout: { write() {} }, stderr: { write() {} },
        });
        expect(code).toBe(0);
        expect(requests).toBe(1);
        const changed = await runCli(["prune"], {
            platform: "win32", dispatchToHostRelease: async () => undefined,
            inspectWindowsProcesses: async () => ({ available: true, hostPid: lock.pid, hostRecord: lock, records: [{ pid: lock.pid, kind: "host", status: "host" }], issues: [] }),
            confirmHostStop: () => {
                writeFileSync(defaultHostLockPath(home), JSON.stringify({ ...lock, started_at: "2026-01-02T00:00:00.000Z" }));
                return true;
            },
            requestWindowsPruneStop: async () => { throw new Error("unexpected host request"); },
            stopPruneProcess: () => { throw new Error("unexpected signal"); },
            stdout: { write() {} }, stderr: { write() {} },
        });
        expect(changed).toBe(1);
    } finally {
        if (previous === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previous;
        rmSync(home, { recursive: true, force: true });
    }
});
