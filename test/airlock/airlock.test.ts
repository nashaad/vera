import { describe, expect, test } from "bun:test";

import { AirlockPathMap } from "../../src/airlock/paths.ts";
import { routeAirlockTool, type AirlockToolContext } from "../../src/airlock/tools.ts";
import { searchToolOptionsOf, type VeraConfig } from "../../src/config.ts";
import { AIRLOCK_BLOCKED, parseAirlockConfig } from "../../src/config/airlock.ts";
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

    test("absent means not configured", () => {
        expect(parseAirlockConfig(undefined)).toBeNull();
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

describe("Airlock turned on in config", () => {
    /** A session with one tool that counts its runs, and a config that can change between calls. */
    function sessionWithCountingTool(placement: RegisteredTool["placement"]) {
        const session = { airlockSettings: undefined as unknown, runs: 0, call };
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
            const airlock = parseAirlockConfig(session.airlockSettings);
            return searchToolOptionsOf((airlock ? { airlock } : {}) as VeraConfig);
        };
        function call() {
            const request = { type: "tool_call", id: "call-1", name: "count_runs", input: {} } as const;
            return executeToolHandler(request, runtime, new AbortController().signal, [countingTool]);
        }
        return session;
    }

    for (const placement of ["host", "vm", "internal", "host_approval", undefined] as const) {
        test(`@core runs no tool that declares ${placement ?? "nothing"}`, async () => {
            const session = sessionWithCountingTool(placement);
            session.airlockSettings = { enabled: true };
            expect(await session.call()).toEqual({ kind: "output", output: AIRLOCK_BLOCKED, isError: true });
            expect(session.runs).toBe(0);
        });
    }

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
        expect(await session.call()).toMatchObject({ output: AIRLOCK_BLOCKED, isError: true });
        session.airlockSettings = { enabled: false };
        await session.call();
        expect(session.runs).toBe(2);
    });
});
