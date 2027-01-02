// Airlock runs only with both the experimental flag and its own switch, and never falls back to the host.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
    chmodSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli, runCliMain } from "../../clients/cli/main.ts";
import { airlockOnInHome } from "../../src/airlock/home-setting.ts";
import { airlockSettingsToKeep, listAirlockFlag } from "../../src/config/airlock-repair.ts";
import { loadEffectiveVeraConfig } from "../../src/config/effective.ts";
import { createLiveEffectiveVeraConfigReader } from "../../src/config/live-effective.ts";
import {
    createLiveVeraConfigReader,
    defaultVeraConfigPath,
    loadOrCreateVeraConfig,
    loadVeraConfig,
    searchToolOptionsOf,
    startingVeraConfig,
    updateVeraConfigDefaults,
    type VeraConfig,
} from "../../src/config.ts";
import { executeToolHandler } from "../../src/tools/execute.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";

const FLAG_LINE = '"experimental": { "airlock": true }';
const ON = { airlock: { enabled: true } };
const FLAG = { experimental: { airlock: true } };

let home: string;
let previousHome: string | undefined;

beforeEach(() => {
    previousHome = process.env.VERA_HOME;
    home = mkdtempSync(join(tmpdir(), "alf-"));
    process.env.VERA_HOME = home;
});

afterEach(() => {
    if (previousHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
});

function save(extra: object): string {
    const path = defaultVeraConfigPath();
    writeFileSync(path, JSON.stringify({ ...startingVeraConfig(), ...extra }));
    return path;
}

const read = () => JSON.parse(readFileSync(defaultVeraConfigPath(), "utf8"));

/** Runs one host tool under the options a session would read from `config`. */
async function runTool(config: VeraConfig): Promise<{ readonly runs: number; readonly output: string }> {
    let runs = 0;
    const tool: RegisteredTool = {
        definition: { name: "count_runs", description: "", inputSchema: { type: "object", properties: {} } },
        placement: "host",
        async execute() {
            runs += 1;
            return { kind: "output", output: "ran", isError: false };
        },
    };
    const runtime = new ToolRuntime(home);
    runtime.readToolOptions = () => searchToolOptionsOf(config);
    const call = { type: "tool_call", id: "call-1", name: "count_runs", input: {} } as const;
    const result = await executeToolHandler(call, runtime, new AbortController().signal, [tool]);
    return { runs, output: result.kind === "output" ? result.output : "" };
}

function cli(interactive: boolean, answer = false) {
    const run = { text: "", dependencies: {} as Parameters<typeof runCliMain>[1] };
    const write = (text: string) => { run.text += text; };
    run.dependencies = {
        configRecoveryInteractive: interactive,
        confirmConfigSetAside: async () => answer,
        runTui: async () => {},
        stdout: { write },
        stderr: { write },
    };
    return run;
}

describe("the experimental Airlock flag", () => {
    test("@core enabled without the flag runs no tool and names the line to add", async () => {
        for (const experimental of [{}, { experimental: {} }, { experimental: { airlock: false } }, { experimental: { airlock: "true" } }]) {
            save({ ...ON, ...experimental });
            const config = loadEffectiveVeraConfig()!.config;

            const result = await runTool(config);

            expect(result.runs).toBe(0);
            expect(result.output).toContain(FLAG_LINE);
            expect(airlockOnInHome()).toBe(true);
        }
    });

    test("@core a strict load refuses enabled without the flag", () => {
        save(ON);
        expect(() => loadVeraConfig()).toThrow("experimental.airlock");
    });

    test("@core Airlock is on with the flag and its switch", () => {
        save({ ...ON, ...FLAG });

        const options = searchToolOptionsOf(loadVeraConfig());

        expect(options.airlock).toMatchObject({ enabled: true });
        expect(options.airlockUnreadable).toBeUndefined();
        expect(airlockOnInHome()).toBe(true);
    });

    test("@core the flag alone changes nothing", async () => {
        for (const entry of [{}, { airlock: { enabled: false } }]) {
            save({ ...FLAG, ...entry });
            expect((await runTool(loadVeraConfig())).runs).toBe(1);
            expect(airlockOnInHome()).toBe(false);
        }
    });

    test("@core removing the flag during a session stops tools in both live readers", () => {
        save({ ...ON, ...FLAG });
        const initial = loadVeraConfig();
        const host = createLiveEffectiveVeraConfigReader(initial);
        const sdk = createLiveVeraConfigReader(initial);
        host();
        sdk();

        rmSync(defaultVeraConfigPath());
        save(ON);

        for (const config of [host(), sdk()]) {
            expect(searchToolOptionsOf(config).airlockUnreadable).toBe("experimental.airlock");
            const airlock = searchToolOptionsOf(config).airlock as { readonly enabled?: boolean } | undefined;
            expect(airlock?.enabled).not.toBe(true);
        }
    });

    test("@core a file that stops parsing after an unflagged switch keeps tools stopped", () => {
        save({});
        const sdk = createLiveVeraConfigReader(loadVeraConfig());
        sdk();
        rmSync(defaultVeraConfigPath());
        save(ON);
        sdk();

        writeFileSync(defaultVeraConfigPath(), '{"airlock":{"enabled":tr');

        expect(searchToolOptionsOf(sdk()).airlockUnreadable).toBeDefined();
    });

    test("@core a replacement config gets the flag only if it was there or Airlock is installed", () => {
        writeFileSync(defaultVeraConfigPath(), JSON.stringify(ON));
        expect(airlockSettingsToKeep(defaultVeraConfigPath()).experimental).toEqual({ airlock: false });

        writeFileSync(defaultVeraConfigPath(), '{"experimental":{"airlock":true},}');
        expect(airlockSettingsToKeep(defaultVeraConfigPath())).toEqual({ experimental: { airlock: false } });

        mkdirSync(join(home, "airlock"));
        writeFileSync(join(home, "airlock", "install.json"), "{}");
        expect(airlockSettingsToKeep(defaultVeraConfigPath())).toMatchObject({ ...FLAG, ...ON });
    });

    test("@core a replacement config never turns an explicit false into true", () => {
        mkdirSync(join(home, "airlock"));
        writeFileSync(join(home, "airlock", "install.json"), "{}");
        writeFileSync(defaultVeraConfigPath(), JSON.stringify({ ...ON, experimental: { airlock: false } }));

        expect(airlockSettingsToKeep(defaultVeraConfigPath()).experimental).toEqual({ airlock: false });
    });

    test("@core a missing config.json where Airlock is installed gets the flag and the switch", () => {
        mkdirSync(join(home, "airlock"));
        writeFileSync(join(home, "airlock", "install.json"), "{}");

        loadOrCreateVeraConfig();

        expect(read()).toMatchObject({ ...FLAG, ...ON });
    });

    test("@core a new config.json lists the flag as false", () => {
        loadOrCreateVeraConfig();
        expect(read().experimental).toEqual({ airlock: false });

        rmSync(defaultVeraConfigPath());
        updateVeraConfigDefaults({ approval_mode: "ask" });
        expect(read().experimental).toEqual({ airlock: false });
    });

    test("@core saving a setting does not add the flag to an existing config", () => {
        save({});
        updateVeraConfigDefaults({ approval_mode: "ask" });
        expect(read().experimental).toBeUndefined();
    });

    test("@core listing the flag keeps other keys and never changes a value", () => {
        save({ ...ON, experimental: { outrider_onboarding: true }, my_own_key: 1 });
        expect(listAirlockFlag(defaultVeraConfigPath())).toBe(true);
        expect(read()).toMatchObject({ ...ON, my_own_key: 1, experimental: { outrider_onboarding: true, airlock: false } });

        for (const value of [true, false, "true", null]) {
            const path = save({ experimental: { airlock: value } });
            const before = readFileSync(path, "utf8");
            expect(listAirlockFlag(path)).toBe(true);
            expect(readFileSync(path, "utf8")).toBe(before);
        }
    });

    test("@core a config.json that is a link or cannot be written asks for the line to be added", async () => {
        const target = join(home, "elsewhere.json");
        writeFileSync(target, JSON.stringify({ ...startingVeraConfig(), ...ON }));
        symlinkSync(target, defaultVeraConfigPath());
        expect(listAirlockFlag(defaultVeraConfigPath())).toBe(false);
        expect(lstatSync(defaultVeraConfigPath()).isSymbolicLink()).toBe(true);

        rmSync(defaultVeraConfigPath());
        const path = save(ON);
        chmodSync(home, 0o500);
        const run = cli(false);
        try {
            expect(await runCli(["install", "airlock"], run.dependencies)).toBe(1);
        } finally {
            chmodSync(home, 0o700);
        }
        expect(run.text).toContain(`add ${FLAG_LINE} to ${path}`);
    });

    test("@core the start card offers the opt-in, and turning Airlock off works", async () => {
        save(ON);
        const kept = cli(true);
        expect(await runCliMain([], kept.dependencies)).toBe(0);
        expect(kept.text).toContain("has not opted in to the experimental version");
        expect(kept.text).toContain(`set this in config.json: ${FLAG_LINE}`);
        expect(kept.text).not.toContain("cannot read");
        expect(read().experimental).toEqual({ airlock: false });

        const off = cli(true, true);
        expect(await runCliMain([], off.dependencies)).toBe(0);
        expect(read().airlock).toEqual({ enabled: false });
        expect((await runTool(loadVeraConfig())).runs).toBe(1);
    });

    test("@core advice with nobody to answer lists the flag and never turns it on", async () => {
        save(ON);
        const run = cli(false);

        expect(await runCli(["doctor", "--config"], run.dependencies)).toBe(1);

        expect(run.text).toContain(`set this in config.json: ${FLAG_LINE}`);
        expect(read().experimental).toEqual({ airlock: false });
    });

    test("a mistyped switch without the flag is told both lines", async () => {
        save({ airlock: { enabled: "true" } });
        const run = cli(false);

        expect(await runCli(["doctor", "--config"], run.dependencies)).toBe(1);

        expect(run.text).toContain('"enabled": true');
        expect(run.text).toContain(FLAG_LINE);
        expect(read().experimental).toBeUndefined();
    });

    test("@core vera install airlock refuses without the flag and lists it as false", async () => {
        for (const extra of [{}, ON]) {
            save(extra);
            const run = cli(false);

            expect(await runCli(["install", "airlock"], run.dependencies)).toBe(1);

            expect(run.text).toContain(`set ${FLAG_LINE} in`);
            expect(read().experimental).toEqual({ airlock: false });
        }
    });

    test("@core vera install airlock with no config.json asks for the line", async () => {
        const run = cli(false);

        expect(await runCli(["install", "airlock"], run.dependencies)).toBe(1);

        expect(run.text).toContain(`add ${FLAG_LINE} to`);
    });
});
