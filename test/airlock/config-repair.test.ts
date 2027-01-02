import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli, runCliMain } from "../../clients/cli/main.ts";
import { airlockOnInHome } from "../../src/airlock/home-setting.ts";
import { airlockHomeProblem } from "../../src/airlock/manager.ts";
import { defaultVeraConfigPath, loadOrCreateVeraConfig, updateVeraConfigDefaults } from "../../src/config.ts";
import { selectOnboardingModel } from "../../src/providers/select-onboarding-model.ts";

let home: string;
let previousHome: string | undefined;

beforeEach(() => {
    previousHome = process.env.VERA_HOME;
    home = mkdtempSync(join(tmpdir(), "acr-"));
    process.env.VERA_HOME = home;
});

afterEach(() => {
    if (previousHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
});

const GOOD = { schema_version: 1, model: "stub/example-model", experimental: { airlock: true } };
const MISTYPED = { ...GOOD, airlock: { enabled: "true", allowed_hosts: ["example.com"] } };

function writeConfig(value: unknown): string {
    const path = defaultVeraConfigPath();
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2));
    return path;
}

function installAirlockMarker(): void {
    mkdirSync(join(home, "airlock"), { recursive: true });
    writeFileSync(join(home, "airlock", "install.json"), "{}");
}

const TRAILING_COMMA = '{"schema_version": 1, "model": "stub/example-model", "airlock": {"enabled": true},}';

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const backups = () => readdirSync(home).filter((name) => name.endsWith(".bak"));

function capture(options: { readonly interactive: boolean; readonly answer?: boolean }) {
    const run = { text: "", notices: [] as readonly string[], questions: [] as string[], starts: 0, dependencies: {} as Parameters<typeof runCliMain>[1] };
    const write = (text: string) => { run.text += text; };
    run.dependencies = {
        configRecoveryInteractive: options.interactive,
        confirmConfigSetAside: async (question: string) => {
            run.questions.push(question);
            return options.answer === true;
        },
        runTui: async (_target, tui) => {
            run.starts += 1;
            run.notices = tui?.startupNotices ?? [];
        },
        stdout: { write },
        stderr: { write },
    };
    return run;
}

test("@core no at the Airlock question changes nothing and still starts", async () => {
    const path = writeConfig(MISTYPED);
    const before = readFileSync(path, "utf8");
    const run = capture({ interactive: true });

    expect(await runCliMain([], run.dependencies)).toBe(0);

    expect(run.questions).toEqual(["Turn Airlock off? Tools would then run on this computer, not in the VM. [y/N] "]);
    expect(run.text).toContain("airlock.enabled");
    expect(run.text).toContain("No tools will run");
    expect(run.text).toContain('"enabled": true');
    expect(run.starts).toBe(1);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(backups()).toEqual([]);
});

test("@core yes turns Airlock off after a backup and keeps the rest of the entry", async () => {
    const path = writeConfig(MISTYPED);
    const run = capture({ interactive: true, answer: true });

    expect(await runCliMain([], run.dependencies)).toBe(0);

    expect(read(path).airlock).toEqual({ enabled: false, allowed_hosts: ["example.com"] });
    expect(run.text).toContain("Airlock is now off");
    expect(backups()).toHaveLength(1);
});

test("@core --yes and a pipe never answer for Airlock", async () => {
    const path = writeConfig(MISTYPED);
    const before = readFileSync(path, "utf8");
    for (const [args, interactive] of [[["--yes"], true], [[], false]] as const) {
        const run = capture({ interactive, answer: true });
        expect(await runCliMain(args, run.dependencies)).toBe(0);
        expect(run.questions).toEqual([]);
        expect(run.text).toContain('"enabled": true');
    }
    expect(readFileSync(path, "utf8")).toBe(before);
});

test("@core doctor --yes leaves the airlock entry and still sets aside another one", async () => {
    const path = writeConfig({ ...MISTYPED, extensions: [{ enabled: true }] });
    const run = capture({ interactive: false });

    expect(await runCli(["doctor", "--config", "--yes"], run.dependencies)).toBe(1);

    expect(read(path).airlock).toEqual(MISTYPED.airlock);
    expect(read(path).extensions).toEqual([]);
    expect(run.text).toContain('"enabled": true');
});

test("an airlock failure is not given the set-aside command", async () => {
    writeConfig(MISTYPED);
    const run = capture({ interactive: false });

    expect(await runCli(["doctor", "--config"], run.dependencies)).toBe(1);

    expect(run.text).not.toContain("--yes");
    expect(run.text).toContain('"enabled": true');
});

test("@core doctor --yes does not move a broken config aside where Airlock is installed", async () => {
    installAirlockMarker();
    const path = writeConfig("{ broken");
    const run = capture({ interactive: false });

    expect(await runCli(["doctor", "--config", "--yes"], run.dependencies)).toBe(1);

    expect(readFileSync(path, "utf8")).toBe("{ broken");
    expect(backups()).toEqual([]);
    expect(run.text).toContain("Removing the file keeps Airlock on with its default settings");
    expect(run.text).not.toContain("doctor --config --yes");
});

test("the offer to move a broken config aside says what Airlock will be", async () => {
    installAirlockMarker();
    writeConfig("{ broken");
    const run = capture({ interactive: true });

    expect(await runCli(["doctor", "--config"], { ...run.dependencies })).toBe(1);
    expect(await runCli(["doctor"], run.dependencies)).toBe(1);

    expect(run.questions).toHaveLength(1);
    expect(run.questions[0]).toContain("The new config.json has Airlock on with its default settings.");
});

async function replaceThroughSetup(original: string): Promise<unknown> {
    const path = writeConfig(original);
    await selectOnboardingModel({
        provider: "openrouter", model: "crow-0", configPath: path, poolPath: join(home, "pool.json"),
        verify: async () => ({ provider: "openrouter", model: "crow-0", status: "passed" }),
    });
    return read(path).airlock;
}

test("@core provider setup keeps a readable airlock entry", async () => {
    installAirlockMarker();
    const entry = { enabled: true, allowed_hosts: ["example.com"] };
    expect(await replaceThroughSetup(JSON.stringify({ schema_version: 1, airlock: entry }))).toEqual(entry);
    expect(read(defaultVeraConfigPath()).experimental).toEqual({ airlock: true });
});

test("@core provider setup turns Airlock on when the old entry cannot be read", async () => {
    installAirlockMarker();
    expect(await replaceThroughSetup("{ broken")).toEqual({ enabled: true });
});

test("provider setup adds no airlock entry to a home without Airlock", async () => {
    expect(await replaceThroughSetup("{ broken")).toBeUndefined();
});

test("a home too long for Airlock sockets is refused with the limit and a way out", () => {
    const limit = process.platform === "darwin" ? 45 : 49;
    expect(airlockHomeProblem(`/${"a".repeat(limit - 1)}`)).toBeUndefined();
    const problem = airlockHomeProblem(`/${"a".repeat(limit)}`);
    expect(problem).toContain(`at most ${limit} characters, and this one is ${limit + 1}`);
    expect(problem).toMatch(/`VERA_HOME=\S+ vera install airlock`/);
});

test("@core a missing config.json keeps Airlock on where it is installed, and Vera says so", async () => {
    installAirlockMarker();
    const said = "config.json is missing and Airlock is installed in this home, so Airlock stays on";
    expect(airlockOnInHome()).toBe(true);

    const run = capture({ interactive: true });
    expect(await runCliMain([], run.dependencies)).toBe(0);

    expect(run.text).toContain(said);
    expect(run.notices.join("\n")).toContain(said);
    loadOrCreateVeraConfig();
    expect(read(defaultVeraConfigPath()).airlock).toMatchObject({ enabled: true });
});

test("@core a first default written where Airlock is installed keeps it on", () => {
    installAirlockMarker();
    updateVeraConfigDefaults({ reasoning_effort: "low" });
    expect(read(defaultVeraConfigPath()).airlock).toMatchObject({ enabled: true });
});

test("@core a home without Airlock gets a starting config without it", () => {
    expect(airlockOnInHome()).toBe(false);
    loadOrCreateVeraConfig();
    expect(read(defaultVeraConfigPath()).airlock).toBeUndefined();
});

test("@core unreadable JSON that mentions Airlock warns before it is moved aside", async () => {
    const path = writeConfig(TRAILING_COMMA);

    const unattended = capture({ interactive: false });
    expect(await runCliMain(["doctor", "--config", "--yes"], unattended.dependencies)).toBe(1);
    expect(unattended.text).toContain("Removing the file turns Airlock off");
    expect(readFileSync(path, "utf8")).toBe(TRAILING_COMMA);

    const asked = capture({ interactive: true });
    await runCliMain(["doctor"], asked.dependencies);
    expect(asked.questions[0]).toContain("This turns Airlock off");
});

test("@core turning Airlock off is said again inside the TUI", async () => {
    writeConfig(MISTYPED);
    const run = capture({ interactive: true, answer: true });

    expect(await runCliMain([], run.dependencies)).toBe(0);

    expect(run.notices).toContain("Airlock is now off: tools run on this computer.");
});
