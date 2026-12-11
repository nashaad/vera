import { afterEach, beforeEach, expect, test } from "bun:test";
import {
    existsSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli, runCliMain } from "../clients/cli/main.ts";
import { defaultVeraConfigPath, loadOptionalVeraConfig } from "../src/config.ts";

let home: string;
let previousHome: string | undefined;

beforeEach(() => {
    previousHome = process.env.VERA_HOME;
    home = mkdtempSync(join(tmpdir(), "vcr-"));
    process.env.VERA_HOME = home;
});

afterEach(() => {
    if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
    else process.env.VERA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
});

const GOOD = { schema_version: 1, model: "stub/example-model" };
const BAD = { ...GOOD, extensions: [{ path: "/opt/vera-a" }, { enabled: true }] };

function writeConfig(value: unknown): string {
    const path = defaultVeraConfigPath();
    writeFileSync(path, JSON.stringify(value, null, 2));
    return path;
}

function backups(): string[] {
    return readdirSync(home).filter((name) => name.endsWith(".bak"));
}

// A start that reads the config the way a real one does, so the retry sees the rewritten file.
function capture(options: {
    readonly interactive: boolean;
    readonly answers?: boolean[];
}) {
    const run = {
        out: "",
        err: "",
        questions: [] as string[],
        starts: 0,
        dependencies: {} as Parameters<typeof runCliMain>[1],
    };
    run.dependencies = {
        configRecoveryInteractive: options.interactive,
        confirmConfigSetAside: async (question: string) => {
            run.questions.push(question);
            return options.answers?.[run.questions.length - 1] ?? false;
        },
        runTui: async () => {
            run.starts += 1;
            loadOptionalVeraConfig();
        },
        stdout: { write: (text: string) => { run.out += text; } },
        stderr: { write: (text: string) => { run.err += text; } },
    };
    return run;
}

test("@core vera offers to set aside the failing extension entry and starts after yes", async () => {
    const path = writeConfig(BAD);
    const before = readFileSync(path, "utf8");
    const run = capture({ interactive: true, answers: [true] });

    expect(await runCliMain([], run.dependencies)).toBe(0);

    expect(run.starts).toBe(2);
    expect(run.questions).toHaveLength(1);
    expect(run.questions[0]).toContain("Set aside extensions[1]");
    expect(run.err).toContain("extensions[1]: path is missing; it must be an absolute path");
    expect(run.err).toContain("The whole file before the change is at");
    expect(backups()).toHaveLength(1);
    expect(readFileSync(join(home, backups()[0]!), "utf8")).toBe(before);
    expect(loadOptionalVeraConfig()?.model).toBe(GOOD.model);
});

test("declining the offer leaves the file alone and exits nonzero with the way out", async () => {
    const path = writeConfig(BAD);
    const before = readFileSync(path, "utf8");
    const run = capture({ interactive: true, answers: [false] });

    expect(await runCliMain([], run.dependencies)).toBe(1);

    expect(run.starts).toBe(1);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(backups()).toEqual([]);
    expect(run.err).toContain(`Fix or remove ${path} and run Vera again.`);
    expect(run.err).toContain("vera doctor --config --yes");
});

test("without a terminal there is no prompt, only the cause and one command", async () => {
    const path = writeConfig(BAD);
    const run = capture({ interactive: false });

    expect(await runCliMain([], run.dependencies)).toBe(1);

    expect(run.questions).toEqual([]);
    expect(run.starts).toBe(1);
    expect(backups()).toEqual([]);
    expect(run.err).toContain("extensions[1]: path is missing");
    expect(run.err).toContain(`Fix or remove ${path} and run Vera again.`);
    expect(run.err).toContain(
        "To set aside extensions[1] and keep the rest (a copy of the file is saved first), run:"
        + ` VERA_HOME=${home} vera doctor --config --yes`,
    );
});

test("vera -p never prompts, even on a terminal", async () => {
    writeConfig(BAD);
    const run = capture({ interactive: true, answers: [true] });
    const exitCode = await runCliMain(["-p", "hello"], {
        ...run.dependencies,
        runOnce: async () => {
            loadOptionalVeraConfig();
            throw new Error("the config loaded");
        },
    });

    expect(exitCode).toBe(1);
    expect(run.questions).toEqual([]);
    expect(run.err).toContain("vera doctor --config --yes");
    expect(backups()).toEqual([]);
});

test("a config that is missing a required key offers first-run setup", async () => {
    const path = writeConfig({ schema_version: 1 });
    const run = capture({ interactive: true, answers: [true] });

    expect(await runCliMain([], run.dependencies)).toBe(0);

    expect(run.questions[0]).toContain("first-run setup");
    expect(existsSync(path)).toBe(false);
    expect(backups()).toHaveLength(1);
});

test("vera doctor --config --yes sets aside the failing entry and touches nothing else", async () => {
    writeConfig(BAD);
    const run = capture({ interactive: false });

    const exitCode = await runCli(["doctor", "--config", "--yes"], {
        ...run.dependencies,
        doctor: async () => { throw new Error("must not inspect processes"); },
        tmuxSockets: async () => { throw new Error("must not inspect tmux"); },
        sweepTmuxSockets: async () => { throw new Error("must not sweep tmux"); },
        stopStrayProcesses: async () => { throw new Error("must not stop processes"); },
        providerDoctor: async () => { throw new Error("must not contact providers"); },
    });

    expect(exitCode).toBe(0);
    expect(run.questions).toEqual([]);
    expect(run.out).toContain("Removed extensions[1]");
    expect(run.out).toContain("Vera's config loads.");
    expect(backups()).toHaveLength(1);
    expect(loadOptionalVeraConfig()?.model).toBe(GOOD.model);
});

test("@core explicit doctor repairs reported search indexes without losing siblings", async () => {
    const secret = "relative-secret";
    const path = writeConfig({
        ...GOOD,
        provider: "digitalocean",
        providers: { digitalocean: {
            protocol: "openai-chat", base_url: "https://inference.do-ai.run/v1", credential: "api_key",
        } },
        extensions: [{ path: "/opt/kept" }, { enabled: true }],
        search: { skip_folders: ["~/kept", secret, "/workspace/kept", 42] },
    });
    const before = readFileSync(path, "utf8");
    const readonly = capture({ interactive: false });
    expect(await runCli(["doctor", "--config"], readonly.dependencies)).toBe(1);
    expect(readonly.out).toContain("search.skip_folders[1]");
    expect(readonly.out).toContain("search.skip_folders[3]");
    expect(readonly.out).not.toContain(secret);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(backups()).toEqual([]);

    const repair = capture({ interactive: false });
    expect(await runCli(["doctor", "--config", "--yes"], repair.dependencies)).toBe(0);
    expect(repair.out).toContain("Removed extensions[1]");
    expect(repair.out).toContain("Removed search.skip_folders[1]");
    expect(repair.out).toContain("Removed search.skip_folders[2]");
    expect(repair.out).not.toContain(secret);
    expect(repair.err).not.toContain(secret);
    const disk = JSON.parse(readFileSync(path, "utf8"));
    expect(disk.search.skip_folders).toEqual(["~/kept", "/workspace/kept"]);
    expect(disk.extensions).toEqual([{ path: "/opt/kept" }]);
    expect(backups()).toHaveLength(3);
    expect(backups().some((name) => readFileSync(join(home, name), "utf8") === before)).toBe(true);
});

test.each([
    ["a malformed exclusions field", { skip_folders: "relative-secret" }, "search.skip_folders", {}],
    ["a malformed search section", "relative-secret", "search", undefined],
])("@core explicit doctor repairs %s", async (_name, search, field, expected) => {
    const path = writeConfig({ ...GOOD, search });
    const before = readFileSync(path, "utf8");
    const readonly = capture({ interactive: false });
    expect(await runCli(["doctor", "--config"], readonly.dependencies)).toBe(1);
    expect(readonly.out).toContain(field);
    expect(readFileSync(path, "utf8")).toBe(before);

    const repair = capture({ interactive: false });
    expect(await runCli(["doctor", "--config", "--yes"], repair.dependencies)).toBe(0);
    expect(repair.out).toContain(`Removed ${field}`);
    expect(repair.out).not.toContain("relative-secret");
    expect(JSON.parse(readFileSync(path, "utf8")).search).toEqual(expected);
    expect(backups()).toHaveLength(1);
    expect(readFileSync(join(home, backups()[0]!), "utf8")).toBe(before);
});

test("vera doctor --config on a healthy config only says it loads", async () => {
    writeConfig(GOOD);
    const run = capture({ interactive: false });

    expect(await runCli(["doctor", "--config"], run.dependencies)).toBe(0);

    expect(run.out).toBe("Vera's config loads.\n");
    expect(backups()).toEqual([]);
});

test("vera doctor --config lists leftover tier keys and still exits 0", async () => {
    writeConfig({ ...GOOD, model_assignments: { eco: { models: [{ provider: "openrouter", model: "example/small" }] } } });
    const run = capture({ interactive: false });

    expect(await runCli(["doctor", "--config"], run.dependencies)).toBe(0);

    expect(run.out).toContain("model_assignments.eco");
    expect(run.out).toContain("snappy, eco and extra were removed; this setting is ignored");
});

test("vera doctor --config exits 1 when a leftover tier key sits beside another problem", async () => {
    writeConfig({
        ...GOOD, context_limit: -1,
        model_assignments: { eco: { models: [{ provider: "openrouter", model: "example/small" }] } },
    });
    const run = capture({ interactive: false });

    expect(await runCli(["doctor", "--config"], run.dependencies)).toBe(1);

    expect(run.out).toContain("model_assignments.eco");
    expect(run.out).toContain("context_limit");
});

test("vera doctor --config without a terminal or --yes reports the failure and changes nothing", async () => {
    const path = writeConfig(BAD);
    const before = readFileSync(path, "utf8");
    const run = capture({ interactive: false });

    const exitCode = await runCli(["doctor", "--config"], run.dependencies);

    expect(exitCode).toBe(1);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(backups()).toEqual([]);
    expect(run.out).toContain("extensions[1]: path is missing");
    expect(run.out).toContain("vera doctor --config --yes");
});

test("@core doctor reports multiple invalid settings without values or writes", async () => {
    const secret = "private-config-value";
    const path = writeConfig({
        ...GOOD,
        context_limit: secret,
        cut_short_max_age_days: secret,
        extensions: [{ path: "/opt/valid" }, { path: secret }],
    });
    const before = readFileSync(path, "utf8");
    const run = capture({ interactive: true, answers: [true] });
    expect(await runCli(["doctor", "--config"], run.dependencies)).toBe(1);
    expect(run.out).toContain("context_limit");
    expect(run.out).toContain("cut_short_max_age_days");
    expect(run.out).toContain("extensions[1]");
    expect(run.out).not.toContain(secret);
    expect(run.err).not.toContain(secret);
    expect(run.questions).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(backups()).toEqual([]);
});

test("explicit provider repair removes only the entry without printing its value", async () => {
    const secret = "private-provider-value";
    const path = writeConfig({ ...GOOD, provider: secret });
    const before = readFileSync(path, "utf8");
    const run = capture({ interactive: false });
    expect(await runCli(["doctor", "--config", "--yes"], run.dependencies)).toBe(0);
    expect(run.out).not.toContain(secret);
    expect(run.err).not.toContain(secret);
    expect(backups()).toHaveLength(1);
    expect(readFileSync(join(home, backups()[0]!), "utf8")).toBe(before);
    expect(loadOptionalVeraConfig()?.model).toBe(GOOD.model);
    expect(existsSync(path)).toBe(true);
});
