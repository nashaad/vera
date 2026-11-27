import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultHostLockPath, defaultHostSocketPath } from "./lockfile.ts";
import { runHostReset, type ResetSystem } from "./reset.ts";
import { windowsPipeName } from "./windows-pipe.ts";

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
const started = "2026-01-01T00:00:00.000Z";

function setup() {
    const home = mkdtempSync(join(tmpdir(), "vera-reset-guard-"));
    homes.push(home);
    const socket = defaultHostSocketPath(home, "win32");
    let alive = false;
    let answer = false;
    const events: string[] = [];
    const system: ResetSystem = {
        listProcesses: () => { throw new Error("unexpected process list"); },
        launchHome: () => { throw new Error("unexpected environment read"); },
        startedAt: () => { throw new Error("unexpected start time read"); },
        unixSocketPaths: () => { throw new Error("unexpected socket scan"); },
        hostIdentity: async () => answer ? { pid: 12345, started_at: started } : undefined,
        isAlive: () => alive,
        commandOf: () => undefined,
        signal: () => { throw new Error("unexpected signal"); },
        wait: async () => { alive = false; answer = false; },
    };
    let output = "";
    let errors = "";
    const run = (names: string[], occupied: string[], fail = false) => runHostReset({ home, assumeYes: true }, {
        platform: "win32", system,
        listWindowsPipes: async function* () {
            events.push("list");
            if (fail) throw new Error("access denied");
            for (const name of names) yield name;
        },
        pipeOccupied: async (path) => { events.push(`probe:${path}`); return occupied.includes(path); },
        requestStop: async () => { events.push("stop"); return { type: "stopped" }; },
        confirm: async () => true,
        output: (text) => { output += text; }, errorOutput: (text) => { errors += text; },
        pollMs: 1,
    });
    const name = (suffix: string) => windowsPipeName(home, suffix).slice("\\\\.\\pipe\\".length);
    return { home, socket, system, events, run, name, get output() { return output; }, get errors() { return errors; },
        host() { alive = true; answer = true; writeFileSync(defaultHostLockPath(home), JSON.stringify({ schema_version: 1, pid: 12345, started_at: started, socket_path: socket })); } };
}

for (const suffix of ["host", "control", "w834729"]) {
    test(`Windows reset preserves records for an unrecorded occupied ${suffix} pipe`, async () => {
        const ctx = setup();
        const path = windowsPipeName(ctx.home, suffix);
        const lock = defaultHostLockPath(ctx.home);
        const record = JSON.stringify({ schema_version: 1, pid: 42, started_at: started, socket_path: ctx.socket });
        writeFileSync(lock, record);
        expect(await ctx.run([ctx.name(suffix)], [path])).toBe(1);
        expect(readFileSync(lock, "utf8")).toBe(record);
        expect(ctx.errors).toContain("Run 'vera host reset' again");
        expect(ctx.errors).toContain(path);
    });
}

test("Windows reset stops verified host before checking remaining pipes", async () => {
    const ctx = setup();
    ctx.host();
    const path = windowsPipeName(ctx.home, "w9");
    expect(await ctx.run([ctx.name("w9")], [path])).toBe(1);
    expect(ctx.events.indexOf("stop")).toBeLessThan(ctx.events.indexOf("list"));
    expect(existsSync(defaultHostLockPath(ctx.home))).toBe(true);
});

test("Windows reset clears the verified host record after its pipes close", async () => {
    const ctx = setup();
    ctx.host();
    expect(await ctx.run([], [])).toBe(0);
    expect(ctx.events.indexOf("stop")).toBeLessThan(ctx.events.indexOf("list"));
    expect(existsSync(defaultHostLockPath(ctx.home))).toBe(false);
});

test("Windows reset refuses a failed pipe listing and preserves records", async () => {
    const ctx = setup();
    ctx.host();
    expect(await ctx.run([], [], true)).toBe(1);
    expect(ctx.errors).toContain("listing failed: access denied");
    expect(ctx.errors).toContain("Run 'vera host reset' again");
    expect(existsSync(defaultHostLockPath(ctx.home))).toBe(true);
});

test("Windows reset refuses an oversized pipe listing", async () => {
    const ctx = setup();
    let errors = "";
    expect(await runHostReset({ home: ctx.home, assumeYes: true }, {
        platform: "win32", system: ctx.system,
        listWindowsPipes: async function* () {
            for (let index = 0; index < 100_001; index++) yield "unrelated";
        },
        pipeOccupied: async () => { throw new Error("unexpected probe"); },
        confirm: async () => true, output: () => {}, errorOutput: (text) => { errors += text; },
    })).toBe(1);
    expect(errors).toContain("pipe listing exceeded its limit");
    expect(errors).toContain("Run 'vera host reset' again");
});

test("POSIX reset does not list Windows pipes", async () => {
    for (const platform of ["darwin", "linux"] as const) {
        const home = mkdtempSync(join(tmpdir(), "vera-reset-posix-"));
        homes.push(home);
        const system: ResetSystem = {
            listProcesses: () => [], launchHome: () => ({ state: "unreadable" }),
            startedAt: () => undefined, unixSocketPaths: () => [], hostIdentity: async () => undefined,
            isAlive: () => false, commandOf: () => undefined,
            signal: () => { throw new Error("unexpected signal"); }, wait: async () => {},
        };
        expect(await runHostReset({ home, assumeYes: true }, {
            platform, system, listWindowsPipes: async function* () { throw new Error("unexpected listing"); },
            confirm: async () => true, output: () => {}, errorOutput: () => {},
        })).toBe(0);
    }
});

test("Windows reset on an empty home does not create a pipe key", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-reset-empty-"));
    homes.push(home);
    const system: ResetSystem = {
        listProcesses: () => { throw new Error("unexpected process list"); },
        launchHome: () => { throw new Error("unexpected environment read"); },
        startedAt: () => { throw new Error("unexpected start time read"); },
        unixSocketPaths: () => { throw new Error("unexpected socket scan"); },
        hostIdentity: async () => { throw new Error("unexpected host probe"); },
        isAlive: () => false, commandOf: () => undefined,
        signal: () => { throw new Error("unexpected signal"); }, wait: async () => {},
    };
    let output = "";
    expect(await runHostReset({ home, assumeYes: true }, {
        platform: "win32", system,
        listWindowsPipes: async function* () { throw new Error("unexpected pipe listing"); },
        pipeOccupied: async () => { throw new Error("unexpected pipe probe"); },
        confirm: async () => { throw new Error("unexpected confirmation"); },
        output: (text) => { output += text; }, errorOutput: (text) => { throw new Error(text); },
    })).toBe(0);
    expect(output).toContain("Nothing to reset");
    expect(existsSync(join(home, "runtime", "pipe-key"))).toBe(false);
    expect(existsSync(join(home, "runtime"))).toBe(false);
});

test("Windows reset keeps a live record when its key is missing and pipe is occupied", async () => {
    const ctx = setup();
    ctx.host();
    const key = join(ctx.home, "runtime", "pipe-key");
    unlinkSync(key);
    expect(await ctx.run([], [ctx.socket])).toBe(1);
    expect(existsSync(defaultHostLockPath(ctx.home))).toBe(true);
    expect(existsSync(key)).toBe(false);
    expect(ctx.events).toContain(`probe:${ctx.socket}`);
    expect(ctx.events).not.toContain("stop");
});

test("Windows reset keeps an occupied worker record when its key is missing", async () => {
    const ctx = setup();
    ctx.host();
    const worker = windowsPipeName(ctx.home, "w0");
    const workers = join(ctx.home, "runtime", "workers");
    mkdirSync(workers, { recursive: true });
    const record = join(workers, "w0.json");
    writeFileSync(record, JSON.stringify({ id: "w0", pid: 12346, started_at: started, socket_path: worker }));
    const key = join(ctx.home, "runtime", "pipe-key");
    unlinkSync(key);
    expect(await ctx.run([], [worker])).toBe(1);
    expect(existsSync(record)).toBe(true);
    expect(existsSync(key)).toBe(false);
    expect(ctx.events).toContain(`probe:${worker}`);
    expect(ctx.events).not.toContain("stop");
});

test("Windows reset removes a live PID's stale host record when its key and pipe are missing", async () => {
    const ctx = setup();
    ctx.host();
    const key = join(ctx.home, "runtime", "pipe-key");
    unlinkSync(key);
    expect(await ctx.run([], [])).toBe(0);
    expect(existsSync(defaultHostLockPath(ctx.home))).toBe(false);
    expect(existsSync(key)).toBe(false);
    expect(ctx.events).toContain(`probe:${ctx.socket}`);
    expect(ctx.events).not.toContain("stop");
});

test("Windows reset removes a live PID's stale worker record when its key and pipe are missing", async () => {
    const ctx = setup();
    ctx.host();
    const worker = windowsPipeName(ctx.home, "w0");
    const workers = join(ctx.home, "runtime", "workers");
    mkdirSync(workers, { recursive: true });
    const record = join(workers, "w0.json");
    writeFileSync(record, JSON.stringify({ id: "w0", pid: 12346, started_at: started, socket_path: worker }));
    const key = join(ctx.home, "runtime", "pipe-key");
    unlinkSync(key);
    expect(await ctx.run([], [])).toBe(0);
    expect(existsSync(record)).toBe(false);
    expect(existsSync(key)).toBe(false);
    expect(ctx.events).toContain(`probe:${worker}`);
    expect(ctx.events).not.toContain("stop");
});

test("Windows reset checks the namespace before reporting no-op and ignores other homes", async () => {
    const ctx = setup();
    const other = setup();
    expect(await ctx.run([other.name("w42")], [windowsPipeName(other.home, "w42")])).toBe(0);
    expect(ctx.events).toEqual(["list"]);
    expect(ctx.output).toContain("Nothing to reset");
    const path = windowsPipeName(ctx.home, "control");
    expect(await ctx.run([ctx.name("control")], [path])).toBe(1);
    expect(ctx.errors).toContain(path);
});
