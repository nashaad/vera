import { expect, test } from "bun:test";
import type { ExtensionRegistry } from "../../src/extensions/registry.ts";
import { bindArcSessionTools } from "../../src/host/arc-session-tools.ts";
import type { ControlChannel } from "../../src/host/pool/control.ts";
import { remoteExtensions, serveWorkerExtensionRequest, type ExtensionCatalog } from "../../src/host/pool/extension-catalog.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";

test("@core a claimed owner cannot authorize an unowned Arc session", async () => {
    const writes: string[] = [];
    const tool = {
        definition: { name: "arc_task_create" },
        execute: async (_input: unknown, runtime: ToolRuntime) => {
            writes.push(runtime.sessionId!);
            return { kind: "output", output: "created", isError: false };
        },
    };
    const registry = {
        toolsByExtension: () => [{ extensionId: "vera.arc", tool }],
    } as unknown as ExtensionRegistry;
    const result = await serveWorkerExtensionRequest(registry, "extension.executeTool", [
        "arc_task_create", {}, {
            workspace: "/workspace",
            isSubagent: true,
            sessionId: "child",
            ownerSessionId: "unrelated-resident",
        },
    ], new AbortController().signal, (id) => id === "unrelated-resident");
    expect(result).toMatchObject({ kind: "output", isError: true });
    expect(writes).toEqual([]);
});

test("@core resident binding leaves other extension tools unchanged", async () => {
    const seen: string[] = [];
    const arc: RegisteredTool = {
        definition: { name: "arc_task_create", description: "Create a task.", inputSchema: { type: "object", properties: {} } },
        execute: async (_input: unknown, runtime: ToolRuntime) => {
            seen.push(runtime.sessionId!);
            return { kind: "output", output: "ok", isError: false };
        },
    };
    const other = { definition: { name: "other" } } as RegisteredTool;
    let active = true;
    const bound = bindArcSessionTools([arc, other], new Set([arc]), "resident", () => active);
    const runtime = new ToolRuntime("/workspace");
    runtime.sessionId = "child";
    try {
        expect(bound[1]).toBe(other);
        await bound[0]!.execute({}, runtime, new AbortController().signal);
        expect(seen).toEqual(["resident"]);
        expect(runtime.sessionId).toBe("child");
        active = false;
        expect(await bound[0]!.execute({}, runtime, new AbortController().signal)).toMatchObject({ isError: true });
        expect(seen).toEqual(["resident"]);
    } finally {
        await runtime.close();
    }
});

test("@core older ownership markers do not trigger a retry", async () => {
    let calls = 0;
    const tool = { definition: { name: "arc_task_create" } };
    const catalog = { extensionOrder: ["vera.arc"], commandCatalog: [], toolCatalog: [{ extensionId: "vera.arc", tool }] } as unknown as ExtensionCatalog;
    const peer = { request: async () => {
        calls += 1;
        return { kind: "output", output: "unavailable", isError: true, ownershipRefused: true };
    } } as unknown as ControlChannel;
    const runtime = new ToolRuntime("/workspace");
    runtime.sessionId = "child";
    try {
        const result = await remoteExtensions(peer, catalog).tools[0]!.tool.execute({}, runtime, new AbortController().signal);
        expect(result).toMatchObject({ output: "unavailable", isError: true });
        expect(result).not.toHaveProperty("ownershipRefused");
        expect(calls).toBe(1);
    } finally {
        await runtime.close();
    }
});
