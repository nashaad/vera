import { describe, expect, test } from "bun:test";

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expectedHelperVersion } from "../../src/airlock/helper-version.ts";
import { airlockInstallPath, airlockStateDirectory, airlockToolContext, vmProblem } from "../../src/airlock/manager.ts";
import { AirlockPathMap } from "../../src/airlock/paths.ts";
import { routeAirlockTool, type AirlockToolContext } from "../../src/airlock/tools.ts";
import { createLiveVeraConfigReader, searchToolOptionsOf, startingVeraConfig } from "../../src/config.ts";
import { parseAirlockConfig } from "../../src/config/airlock.ts";
import { effectiveVeraConfigValue } from "../../src/config/effective.ts";
import { createLiveEffectiveVeraConfigReader } from "../../src/config/live-effective.ts";
import { defaultVeraHomeDirectory, veraHomeDirectory } from "../../src/profile-paths.ts";
import { veraSecretPaths } from "../../src/secret-files.ts";
import { executeToolHandler } from "../../src/tools/execute.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import { bashTool } from "../../src/tools/bash.ts";
import { processTool } from "../../src/tools/process.ts";
import { readTool, writeTool } from "../../src/tools/files.ts";
import { editTool } from "../../src/tools/edit.ts";
import { grepTool } from "../../src/tools/grep.ts";
import { listTool } from "../../src/tools/list.ts";
import { webFetchTool } from "../../src/tools/web-fetch-tool.ts";
import { webDownloadTool } from "../../src/tools/web-download.ts";
import { askUserTool } from "../../src/tools/ask-user.ts";
import { subagentTool } from "../../src/tools/subagent.ts";

describe("Airlock path map", () => {
    const map = new AirlockPathMap("/Users/n/app", [
        { id: "a", host_path: "/Users/n/notes", guest_path: "/lend/notes-a1", read_only: true },
    ]);

    test("maps the workspace and lends both ways", () => {
        expect(map.toGuest("src/x.ts")).toBe("/work/src/x.ts");
        expect(map.toGuest("/Users/n/app")).toBe("/work");
        expect(map.toGuest("/Users/n/notes/a.md")).toBe("/lend/notes-a1/a.md");
        expect(map.toGuest("/work/src/x.ts")).toBe("/work/src/x.ts");
        expect(map.toHost("/work/src/x.ts")).toBe("/Users/n/app/src/x.ts");
        expect(map.toHost("/lend/notes-a1")).toBe("/Users/n/notes");
    });

    test("nothing outside the workspace and lends maps into the VM", () => {
        for (const hidden of ["/Users/n/.ssh/id_ed25519", "/Users/n/app2/x", "../secret", "/etc/passwd", "/lend/other/x", "/work/../etc/passwd"]) {
            expect(map.toGuest(hidden)).toBeUndefined();
        }
    });
});

describe("Airlock config", () => {
    test("accepts a full config", () => {
        expect(parseAirlockConfig({
            enabled: true,
            allowed_hosts: ["api.anthropic.com", "*.github.com", "example.com:8443"],
            pass_env: ["ANTHROPIC_API_KEY"],
            memory: "1GiB",
        })).toMatchObject({ enabled: true, pass_env: ["ANTHROPIC_API_KEY"] });
    });

    test("refuses reserved env, wildcards and unknown keys", () => {
        expect(parseAirlockConfig({ pass_env: ["HTTPS_PROXY"] })).toBeUndefined();
        expect(parseAirlockConfig({ allowed_hosts: ["*"] })).toBeUndefined();
        expect(parseAirlockConfig({ mounts: [] })).toBeUndefined();
    });

    test("refuses a port that does not exist", () => {
        for (const port of ["0", "65536", "99999"]) {
            expect(parseAirlockConfig({ allowed_hosts: [`example.com:${port}`] })).toBeUndefined();
        }
        expect(parseAirlockConfig({ allowed_hosts: ["example.com:65535"] })).toMatchObject({ allowed_hosts: ["example.com:65535"] });
    });

    test("absent means not configured", () => {
        expect(parseAirlockConfig(undefined)).toBeNull();
    });
});

describe("Airlock VM shared by two Vera processes", () => {
    const config = parseAirlockConfig({ enabled: true, allowed_hosts: ["example.com"] })!;
    const servingPath = join(mkdtempSync(join(tmpdir(), "airlock-serving-")), "vm.serving.json");
    const problemWith = (serving: unknown): string | undefined => {
        writeFileSync(servingPath, JSON.stringify({ ...(serving as object), helper_version: expectedHelperVersion() }));
        return vmProblem(servingPath, config);
    };

    test("is used only when it is ready and has the same allowed hosts", () => {
        expect(vmProblem(servingPath, config)).toContain("not ready yet");
        expect(problemWith({ ready: false, allowed_hosts: ["example.com"] })).toContain("restarting");
        expect(problemWith({ ready: true, allowed_hosts: ["example.com", "other.com"] })).toContain("different allowed hosts");
        expect(problemWith({ ready: true, allowed_hosts: ["example.com"] })).toBeUndefined();
    });
});

describe("Airlock start", () => {
    test("every call that arrives during a start waits for its check", async () => {
        const folder = mkdtempSync(join(tmpdir(), "airlock-start-"));
        const binary = join(folder, "vera-airlock");
        writeFileSync(binary, "#!/bin/sh\nsleep 0.3\necho '{\"event\":\"failed\",\"error\":\"outbound traffic is not blocked\"}'\n", { mode: 0o700 });
        mkdirSync(airlockStateDirectory(), { recursive: true });
        writeFileSync(airlockInstallPath(), JSON.stringify({ binary, guest_bin: folder, limactl: "limactl", version: "0", helper_version: expectedHelperVersion() }));
        const airlock = airlockToolContext(folder, parseAirlockConfig({ enabled: true })!);
        const calls = await Promise.allSettled([airlock.ready(), Bun.sleep(50).then(() => airlock.ready())]);
        for (const call of calls) {
            expect(call.status).toBe("rejected");
            expect(String((call as PromiseRejectedResult).reason)).toContain("outbound traffic is not blocked");
        }
        rmSync(airlockInstallPath());
    });
});

describe("Airlock router", () => {
    const context: AirlockToolContext = {
        configPath: "/nonexistent.json",
        binary: "vera-airlock",
        async ready() {},
        paths: () => new AirlockPathMap("/tmp"),
        passEnv: () => ({}),
    };
    const runtime = new ToolRuntime("/tmp");
    const signal = new AbortController().signal;
    const tool = (name: string, placement?: RegisteredTool["placement"]): RegisteredTool => ({
        definition: { name, description: "", inputSchema: { type: "object", properties: {} } },
        ...(placement === undefined ? {} : { placement }),
        async execute() { return { kind: "output", output: "ran on host", isError: false }; },
    });

    test("refuses host tools and tools that declare nothing", async () => {
        for (const t of [tool("x"), tool("y", "host"), tool("z", "host_approval")]) {
            const result = await routeAirlockTool(t, {}, runtime, context, signal);
            expect(result?.kind === "output" && result.isError && /Airlock refused/.test(result.output)).toBe(true);
        }
    });

    test("refuses a vm tool with no VM version", async () => {
        const result = await routeAirlockTool(tool("mystery", "vm"), {}, runtime, context, signal);
        expect(result?.kind === "output" && result.isError).toBe(true);
    });

    test("lets internal tools and process run as usual", async () => {
        expect(await routeAirlockTool(tool("ask", "internal"), {}, runtime, context, signal)).toBeUndefined();
        expect(await routeAirlockTool(processTool, {}, runtime, context, signal)).toBeUndefined();
    });

    test("refuses a path outside the VM", async () => {
        const result = await routeAirlockTool(readTool, { path: "/etc/hosts" }, runtime, context, signal)
            .catch((error: Error) => ({ kind: "output" as const, output: error.message, isError: true }));
        expect(result?.kind === "output" && /outside the Airlock VM/.test(result.output)).toBe(true);
    });

    test("built-in tools declare where they run", () => {
        for (const t of [bashTool, processTool, readTool, writeTool, editTool, grepTool, listTool, webFetchTool, webDownloadTool]) {
            expect(t.placement).toBe("vm");
        }
        expect(askUserTool.placement).toBe("internal");
        expect(subagentTool.placement).toBe("internal");
    });
});

describe("Airlock and Vera's secret files", () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "airlock-secrets-")));
    const workspace = join(folder, "work");
    const calls = join(folder, "calls");
    // Stands in for the VM: it records each command and answers as if a file
    // held "A=b". A path ending in "link" resolves to a secret file.
    const binary = join(folder, "vera-airlock");
    writeFileSync(binary, `#!/bin/sh
echo "$*" >> '${calls}'
while [ "$1" != "--" ]; do shift; done
shift
case "$1" in
  sh) p=$5 ;;
  realpath) p=$4 ;;
  *) exit 0 ;;
esac
case "$p" in *link) p=/work/.vera-other/machine/env ;; esac
echo "$p"
if [ "$1" = sh ]; then case "$3" in *stat*) printf '3\\nA=b' ;; esac; fi
`, { mode: 0o700 });
    const context: AirlockToolContext = {
        configPath: "/nonexistent.json",
        binary,
        async ready() {},
        paths: () => new AirlockPathMap(workspace),
        passEnv: () => ({}),
    };
    const inputs: ReadonlyArray<readonly [RegisteredTool, Record<string, unknown>]> = [
        [readTool, {}],
        [writeTool, { content: "x" }],
        [editTool, { edits: [{ old_string: "A", new_string: "B" }] }],
        [grepTool, { pattern: "A" }],
    ];

    for (const [tool, input] of inputs) {
        test(`@core ${tool.definition.name} refuses a Vera home's env and auth.json`, async () => {
            for (const path of [".vera-other/machine/env", ".vera-other/machine/auth.json", "link"]) {
                rmSync(calls, { force: true });
                const runtime = new ToolRuntime(workspace);
                runtime.airlock = context;
                const result = await executeToolHandler(
                    { type: "tool_call", id: "call-1", name: tool.definition.name, input: { path, ...input } },
                    runtime, new AbortController().signal, [tool],
                );
                expect(result).toMatchObject({ isError: true });
                expect(result.kind === "output" && result.output).toContain("holds a Vera home's secrets");
                expect(result.kind === "output" && result.output).not.toContain("A=b");
                // One command looked the path up; none read it out or changed it.
                expect(readFileSync(calls, "utf8").match(/ -- (sh|realpath|rg) /g)).toHaveLength(1);
            }
        });
    }

    test("the homes and their secret files are named for the VM to keep out", () => {
        for (const home of [veraHomeDirectory(), defaultVeraHomeDirectory()]) {
            expect(veraSecretPaths()).toContain(home);
            expect(veraSecretPaths()).toContain(join(home, "machine", "env"));
            expect(veraSecretPaths()).toContain(join(home, "machine", "auth.json"));
        }
    });
});

/** A session with one tool that counts its runs, and a config that can change between calls. */
function sessionWithCountingTool(placement: RegisteredTool["placement"]) {
    const session = { airlockSettings: undefined as unknown, runs: 0, warnings: [] as string[], call };
    const countingTool: RegisteredTool = {
        definition: { name: "count_runs", description: "", inputSchema: { type: "object", properties: {} } },
        ...(placement === undefined ? {} : { placement }),
        async execute() {
            session.runs += 1;
            return { kind: "output", output: "ran", isError: false };
        },
    };
    const runtime = new ToolRuntime("/tmp");
    runtime.readToolOptions = () => {
        const effective = effectiveVeraConfigValue("/nonexistent/config.json", {
            ...startingVeraConfig(),
            experimental: { airlock: true },
            ...(session.airlockSettings === undefined ? {} : { airlock: session.airlockSettings }),
        });
        session.warnings = effective.diagnostics.map((diagnostic) => diagnostic.field);
        return searchToolOptionsOf(effective.config);
    };
    function call() {
        const request = { type: "tool_call", id: "call-1", name: "count_runs", input: {} } as const;
        return executeToolHandler(request, runtime, new AbortController().signal, [countingTool]);
    }
    return session;
}

const FLAGGED = { ...startingVeraConfig(), experimental: { airlock: true } };

describe("Airlock turned on in config", () => {
    test("@core a host tool does not run", async () => {
        const session = sessionWithCountingTool("host");
        session.airlockSettings = { enabled: true };
        expect(await session.call()).toMatchObject({ output: expect.stringContaining("Airlock refused"), isError: true });
        expect(session.runs).toBe(0);
    });

    test("@core tools run when Airlock is off or not configured", async () => {
        const session = sessionWithCountingTool("host");
        for (const settings of [undefined, {}, { enabled: false }]) {
            session.airlockSettings = settings;
            expect(await session.call()).toMatchObject({ output: "ran", isError: false });
        }
        expect(session.runs).toBe(3);
    });

    test("@core a changed setting applies to the next tool call", async () => {
        const session = sessionWithCountingTool("host");
        await session.call();
        session.airlockSettings = { enabled: true };
        expect(await session.call()).toMatchObject({ isError: true });
        session.airlockSettings = { enabled: false };
        await session.call();
        expect(session.runs).toBe(2);
    });
});

describe("Airlock setting that cannot be read", () => {
    const unreadable: ReadonlyArray<readonly [unknown, string]> = [
        [{ enabled: "true" }, "airlock.enabled"],
        ["on", "airlock"],
        [{ enable: true }, "airlock.enable"],
        [{ enabled: false, allowed_hosts: ["*"] }, "airlock.allowed_hosts[0]"],
    ];

    for (const [settings, field] of unreadable) {
        for (const placement of ["host", "vm", "internal"] as const) {
            test(`@core ${JSON.stringify(settings)} runs no ${placement} tool`, async () => {
                const session = sessionWithCountingTool(placement);
                session.airlockSettings = settings;
                const result = await session.call();
                expect(result).toMatchObject({ isError: true });
                expect(result.kind === "output" && result.output).toContain(`setting ${field} in config.json`);
                expect(session.warnings).toContain(field);
                expect(session.runs).toBe(0);
            });
        }
    }

    test("@core a mistyped setting saved during a session applies to the next tool call", () => {
        const path = join(mkdtempSync(join(tmpdir(), "airlock-config-")), "config.json");
        const save = (airlock: unknown) => writeFileSync(path, JSON.stringify({ ...FLAGGED, airlock }));
        save({ enabled: true });
        const read = createLiveEffectiveVeraConfigReader(startingVeraConfig(), { path });
        expect(searchToolOptionsOf(read()).airlock).toMatchObject({ enabled: true });

        save({ enabled: "true" });
        expect(searchToolOptionsOf(read()).airlockUnreadable).toBe("airlock.enabled");
    });

    test("@core the SDK's config reader runs no tools after a mistyped edit", () => {
        const path = join(mkdtempSync(join(tmpdir(), "airlock-config-")), "config.json");
        const save = (text: string) => writeFileSync(path, text);
        const saveEntry = (airlock: unknown) => save(JSON.stringify({ ...FLAGGED, airlock }));
        saveEntry({ enabled: false });
        const read = createLiveVeraConfigReader(startingVeraConfig(), { path });
        expect(searchToolOptionsOf(read()).airlockUnreadable).toBeUndefined();

        saveEntry({ enabled: "true" });
        expect(searchToolOptionsOf(read()).airlockUnreadable).toBe("airlock.enabled");

        save("{ half a sav");
        expect(searchToolOptionsOf(read()).airlockUnreadable).toBeUndefined();

        saveEntry({ enabled: true });
        expect(searchToolOptionsOf(read()).airlock).toMatchObject({ enabled: true });
    });

    test("@core another broken setting does not keep the SDK from turning Airlock on", () => {
        const path = join(mkdtempSync(join(tmpdir(), "airlock-config-")), "config.json");
        const read = createLiveVeraConfigReader(startingVeraConfig(), { path });
        writeFileSync(path, JSON.stringify({ ...FLAGGED, approval_mode: 7, airlock: { enabled: true } }));
        expect(searchToolOptionsOf(read()).airlock).toMatchObject({ enabled: true });
    });
});
