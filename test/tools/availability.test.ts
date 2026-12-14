import { expect, test } from "bun:test";

import type { PermissionRule } from "../../src/engine/permissions.ts";
import type { ToolCallContent } from "../../src/model/types.ts";
import { unavailableTools, wholeToolDenial } from "../../src/tools/availability.ts";
import { executeToolHandler, toolDefinitionsForCapabilities } from "../../src/tools/execute.ts";
import { workerToolDefinition } from "../../src/host/worker/handle.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";

function tool(name: string, enabledByDefault?: boolean): RegisteredTool {
    return {
        definition: { name, description: name, inputSchema: { type: "object" } },
        ...(enabledByDefault === undefined ? {} : { enabledByDefault }),
        execute: async () => ({ kind: "output", output: "ok", isError: false }),
    };
}

function rule(when: PermissionRule["when"], then: PermissionRule["then"] = "deny"): PermissionRule {
    return { name: "test", when, then };
}

test("@core a whole-tool deny removes the tool from the session offer", () => {
    const offered = toolDefinitionsForCapabilities(
        [],
        false,
        [tool("note_read"), tool("note_patch")],
        "top_level",
        undefined,
        undefined,
        new Set(["note_patch"]),
    ).map((definition) => definition.name);

    expect(offered).toContain("note_read");
    expect(offered).not.toContain("note_patch");
});

test("@core a tool that ships off waits for enabled_tools", () => {
    const extensionTools = [tool("note_read", false), tool("note_find", false), tool("read_file")];

    expect([...unavailableTools(extensionTools, undefined, undefined)])
        .toEqual(["note_read", "note_find"]);
    expect([...unavailableTools(extensionTools, ["note_read"], undefined)])
        .toEqual(["note_find"]);
});

test("@core only a deny with no call condition removes a tool", () => {
    expect(wholeToolDenial(rule({ tool: "note_patch" }))).toBe("note_patch");
    expect(wholeToolDenial(rule({ tool: "note_patch", path: "*.md" }))).toBeUndefined();
    expect(wholeToolDenial(rule({ tool: "note_patch" }, "allow"))).toBeUndefined();
    expect(wholeToolDenial(rule({ path: "*.md" }))).toBeUndefined();

    const names = unavailableTools([], undefined, [
        rule({ tool: "note_patch" }),
        rule({ tool: "note_read", path: "*.md" }),
    ]);
    expect([...names]).toEqual(["note_patch"]);
});

test("@core the worker wire keeps whether a tool ships off", () => {
    expect(workerToolDefinition(tool("note_read", false))).toMatchObject({
        definition: { name: "note_read" },
        enabledByDefault: false,
    });
    expect(workerToolDefinition(tool("read_file"))).not.toHaveProperty("enabledByDefault");
});

test("@core an unavailable tool is refused even when the model calls it", async () => {
    const runtime = new ToolRuntime("/tmp");
    const call: ToolCallContent = { type: "tool_call", id: "call-1", name: "note_patch", input: {} };

    const result = await executeToolHandler(
        call,
        runtime,
        new AbortController().signal,
        [tool("note_patch", false)],
        new Set(["note_patch"]),
    );
    expect(result.kind).toBe("output");
    if (result.kind === "output") {
        expect(result.isError).toBe(true);
        expect(result.output).toContain("not available in this session");
    }
});
