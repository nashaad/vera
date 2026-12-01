import { expect, test } from "bun:test";
import type { ExtensionRegistry } from "../../src/extensions/registry.ts";
import { remoteExtensions, serveExtensionRequest } from "../../src/host/pool/extension-catalog.ts";
import type { ControlChannel } from "../../src/host/pool/control.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";

test("pooled extension transports opaque tool options", async () => {
    let options = { searchSkipFolders: ["/crow/treasure"], crow: { ship: "raven" } };
    const tool: RegisteredTool = {
        definition: { name: "crow", description: "Crow", inputSchema: { type: "object", properties: {} } },
        async execute(_input, context) {
            return { kind: "output", output: JSON.stringify(context.toolOptions), isError: false };
        },
    };
    const registry = { toolsByExtension: () => [{ extensionId: "vera.mcp", tool }] } as unknown as ExtensionRegistry;
    const peer = {
        request: (method: string, args: readonly unknown[], signal: AbortSignal) =>
            serveExtensionRequest(registry, method, args, signal),
    } as unknown as ControlChannel;
    const remote = remoteExtensions(peer, {
        extensionOrder: ["vera.mcp"],
        toolCatalog: [{ extensionId: "vera.mcp", tool }],
        commandCatalog: [],
    });
    const runtime = new ToolRuntime("/crow");
    runtime.readToolOptions = () => options;
    try {
        const result = await remote.tools[0]!.tool.execute({}, runtime, new AbortController().signal);
        expect(result).toEqual({ kind: "output", output: JSON.stringify(options), isError: false });
        options = { searchSkipFolders: [], crow: { ship: "blackwing" } };
        const next = await remote.tools[0]!.tool.execute({}, runtime, new AbortController().signal);
        expect(next).toEqual({ kind: "output", output: JSON.stringify(options), isError: false });
    } finally {
        await runtime.close();
    }
});

test("pooled extension rejects malformed tool options", async () => {
    const registry = {} as ExtensionRegistry;
    await expect(serveExtensionRequest(registry, "extension.executeTool", ["crow", {}, {
        workspace: "/crow", isSubagent: false, toolOptions: [],
    }], new AbortController().signal)).rejects.toThrow("Invalid extension tool request");
});
