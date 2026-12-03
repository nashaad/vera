import { expect, test } from "bun:test";
import { WINDOWS_PROCESS_LIST_TIMEOUT_MS, stopWindowsTask, usesWindowsTaskStop, windowsDescendantKillArgs } from "../../clients/desktop/src/tasks/windows-stop.ts";

test("Windows task stop selection leaves macOS and Linux unchanged", () => {
    expect(usesWindowsTaskStop("win32")).toBe(true);
    expect(usesWindowsTaskStop("darwin")).toBe(false);
    expect(usesWindowsTaskStop("linux")).toBe(false);
});

test("Windows task stop snapshots twice and unions identities without signals", async () => {
    const calls: string[] = [];
    const commands: string[][] = [];
    let snapshot = 0;
    await new Promise<void>((resolve) => {
        stopWindowsTask({
            pid: 1,
            list: async () => {
                snapshot++;
                calls.push(`list${snapshot}`);
                return snapshot === 1
                    ? [{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 2, parentPid: 1, createdAt: "133000000000000001" }]
                    : [{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 2, parentPid: 1, createdAt: "133000000000000001" }, { pid: 3, parentPid: 1, createdAt: "133000000000000010" }];
            },
            alive: () => true,
            endInput: () => { calls.push("end"); },
            killChild: () => { calls.push("kill"); return true; },
            graceMs: 1,
            log: (message) => { calls.push(message); },
            run: async (command, args) => { commands.push([command, ...args]); resolve(); },
        });
    });
    expect(calls).toEqual(["list1", "end", "list2", "kill"]);
    expect(commands).toHaveLength(1);
    expect(commands[0]!.slice(0, 4)).toEqual(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command"]);
    expect(commands[0]![4]).toContain("'2,133000000000000001;3,133000000000000010'");
    expect(commands[0]![4]!.match(/Get-Process -Id/g)).toHaveLength(1);
});

test("Windows waits for the grace-end snapshot before killing the task", async () => {
    let count = 0;
    let killed = false;
    let resolveSecond!: (records: { pid: number; parentPid: number; createdAt: string }[]) => void;
    let secondStarted!: () => void;
    const started = new Promise<void>((resolve) => { secondStarted = resolve; });
    let script = "";
    const ran = new Promise<void>((resolve) => {
        stopWindowsTask({
            pid: 1,
            list: async () => {
                count++;
                if (count === 1) return [{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 2, parentPid: 1, createdAt: "101" }];
                return await new Promise((done) => { resolveSecond = done; secondStarted(); });
            },
            alive: () => true,
            endInput: () => {},
            killChild: () => { killed = true; return true; },
            graceMs: 5,
            log: () => {},
            run: async (_command, args) => { script = args[3]!; resolve(); },
        });
    });
    await started;
    expect(killed).toBe(false);
    resolveSecond([{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 3, parentPid: 1, createdAt: "102" }]);
    await ran;
    expect(killed).toBe(true);
    expect(script).toContain("2,101;3,102");
});

test("Windows deadline waits for a bounded hung lister", async () => {
    expect(WINDOWS_PROCESS_LIST_TIMEOUT_MS).toBe(5000);
    let killed = false;
    stopWindowsTask({
        pid: 1,
        list: async () => await new Promise(() => {}),
        alive: () => true,
        endInput: () => {},
        killChild: () => { killed = true; return true; },
        graceMs: 1,
        log: () => {},
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(killed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, WINDOWS_PROCESS_LIST_TIMEOUT_MS + 50));
    expect(killed).toBe(true);
}, 7000);

test("Windows task exit starts descendant cleanup before grace ends", async () => {
    let calls = 0;
    let finish = (): void => {};
    const done = new Promise<void>((resolve) => {
        finish = stopWindowsTask({
            pid: 1,
            list: async () => { calls++; return [{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 2, parentPid: 1, createdAt: "123" }]; },
            alive: () => true,
            endInput: () => {},
            killChild: () => { throw new Error("unexpected kill"); },
            graceMs: 10000,
            log: () => {},
            run: async () => { resolve(); },
        });
    });
    finish();
    await done;
    expect(calls).toBe(1);
});

test("Windows listing failures are logged without signals", async () => {
    const logs: string[] = [];
    let count = 0;
    let finished = (): void => {};
    const done = new Promise<void>((resolve) => {
        finished = stopWindowsTask({
            pid: 1,
            list: async () => {
                count++;
                if (count === 1) throw new Error("listing failed");
                return [];
            },
            alive: () => false,
            endInput: () => {},
            killChild: () => false,
            graceMs: 100,
            log: (message) => { logs.push(message); resolve(); },
        });
    });
    finished();
    await done;
    expect(logs[0]).toContain("listing failed");
});

test("Windows descendant command bounds payload and reports omitted records", async () => {
    const records = Array.from({ length: 2000 }, (_, i) => ({ pid: i + 2, parentPid: 1, createdAt: "133000000000000001" }));
    const command = windowsDescendantKillArgs(records);
    expect(command.args[3]!.length).toBeLessThanOrEqual(30000);
    expect(command.included).toBeGreaterThan(0);
    expect(command.omitted).toBeGreaterThan(0);
    expect(command.included + command.omitted).toBe(records.length);
    expect(command.args[3]!.match(/Get-Process -Id/g)).toHaveLength(1);

    const logs: string[] = [];
    let done = (): void => {};
    const ran = new Promise<void>((resolve) => {
        done = stopWindowsTask({
            pid: 1,
            list: async () => [{ pid: 1, parentPid: 0, createdAt: "100" }, ...records],
            alive: () => true,
            endInput: () => {},
            killChild: () => true,
            graceMs: 10000,
            log: (message) => { logs.push(message); },
            run: async () => { resolve(); },
        });
    });
    done();
    await ran;
    expect(logs.some((message) => message.includes(`skipped ${command.omitted}`))).toBe(true);
});

test("Windows identity check truncates microseconds and skips mismatches safely", () => {
    const command = windowsDescendantKillArgs([
        { pid: 7, parentPid: 1, createdAt: "133000000000000009" },
        { pid: 8, parentPid: 1, createdAt: "1; throw 'bad'" },
        { pid: -1, parentPid: 1, createdAt: "123" },
    ]);
    const script = command.args[3]!;
    expect(command.included).toBe(1);
    expect(command.omitted).toBe(2);
    expect(script).toContain("'7,133000000000000009'");
    expect(script).toContain("$c=[long]$parts[1]");
    expect(script).toContain("($t - ($t % 10)) -eq ($c - ($c % 10))");
    expect(script).toContain("$handle=$p.Handle; $t=$p.StartTime.ToFileTimeUtc()");
    expect(script).toContain("{ $p.Kill() }");
    expect(script).toContain("finally { if ($null -ne $p) { $p.Dispose() } }");
    expect(script).not.toContain("throw 'bad'");
    expect(script).not.toContain("8,1;");
    expect(script).not.toContain("-1,123");
    expect(script).not.toContain(" / ");
});

test("Windows rejects a snapshot resolving after task exit without signals", async () => {
    let alive = true;
    let resolveList!: (records: { pid: number; parentPid: number; createdAt: string }[]) => void;
    const logs: string[] = [];
    let ran = false;
    const finish = stopWindowsTask({
        pid: 1,
        list: () => new Promise((resolve) => { resolveList = resolve; }),
        alive: () => alive,
        endInput: () => {},
        killChild: () => true,
        graceMs: 10000,
        log: (message) => { logs.push(message); },
        run: async () => { ran = true; },
    });
    alive = false;
    finish();
    resolveList([{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 2, parentPid: 1, createdAt: "101" }]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ran).toBe(false);
    expect(logs.some((message) => message.includes("exited before"))).toBe(true);
});

test("Windows rejects a changed root identity without signals", async () => {
    let count = 0;
    const logs: string[] = [];
    let script = "";
    await new Promise<void>((resolve) => {
        stopWindowsTask({
            pid: 1,
            list: async () => {
                count++;
                return count === 1
                    ? [{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 2, parentPid: 1, createdAt: "101" }]
                    : [{ pid: 1, parentPid: 0, createdAt: "200" }, { pid: 3, parentPid: 1, createdAt: "201" }];
            },
            alive: () => true,
            endInput: () => {},
            killChild: () => true,
            graceMs: 5,
            log: (message) => { logs.push(message); },
            run: async (_command, args) => { script = args[3]!; resolve(); },
        });
    });
    expect(logs.some((message) => message.includes("root identity changed"))).toBe(true);
    expect(script).toContain("2,101");
    expect(script).not.toContain("3,201");
});

test("Windows descendant kill failures are logged without signals", async () => {
    const logs: string[] = [];
    let finish = (): void => {};
    const logged = new Promise<void>((resolve) => {
        finish = stopWindowsTask({
            pid: 1,
            list: async () => [{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 2, parentPid: 1, createdAt: "101" }],
            alive: () => true,
            endInput: () => {},
            killChild: () => true,
            graceMs: 10000,
            log: (message) => { logs.push(message); resolve(); },
            run: async () => { throw new Error("kill failed"); },
        });
    });
    finish();
    await logged;
    expect(logs[0]).toContain("kill failed");
});

test("Windows retains the first snapshot when the deadline snapshot arrives after exit without signals", async () => {
    let alive = true;
    let count = 0;
    let resolveSecond!: (records: { pid: number; parentPid: number; createdAt: string }[]) => void;
    let script = "";
    let killed = false;
    const logs: string[] = [];
    let secondStarted!: () => void;
    const started = new Promise<void>((resolve) => { secondStarted = resolve; });
    const ran = new Promise<void>((resolve) => {
        stopWindowsTask({
            pid: 1,
            list: async () => {
                count++;
                if (count === 1) return [{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 2, parentPid: 1, createdAt: "101" }];
                return await new Promise((done) => { resolveSecond = done; secondStarted(); });
            },
            alive: () => alive,
            endInput: () => {},
            killChild: () => { killed = true; return true; },
            graceMs: 5,
            log: (message) => { logs.push(message); },
            run: async (_command, args) => { script = args[3]!; resolve(); },
        });
    });
    await started;
    expect(killed).toBe(false);
    alive = false;
    resolveSecond([{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 3, parentPid: 1, createdAt: "102" }]);
    await ran;
    expect(killed).toBe(false);
    expect(script).toContain("2,101");
    expect(script).not.toContain("3,102");
    expect(logs.some((message) => message.includes("exited before"))).toBe(true);
});
