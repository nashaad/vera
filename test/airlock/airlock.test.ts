import { describe, expect, test } from "bun:test";

import { AirlockPathMap } from "../../src/airlock/paths.ts";
import { routeAirlockTool, type AirlockToolContext } from "../../src/airlock/tools.ts";
import { GuestClient } from "../../src/airlock/guest-client.ts";
import { parseAirlockConfig } from "../../src/config/airlock.ts";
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
        client: new GuestClient("/nonexistent.sock"),
        execSocket: "/nonexistent.sock",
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
