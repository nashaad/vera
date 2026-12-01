import { describe, expect, test } from "bun:test";
import { decideToolPermission, type DecideToolPermissionOptions } from "../../src/engine/permissions.ts";
import { permissionGrantProposals } from "../../src/engine/permission-grants.ts";
import { includedExtensionConfigs } from "../../src/extensions/included.ts";
import { startExtensionRegistry, type ExtensionRegistry } from "../../src/extensions/registry.ts";
import { buildExtensionCatalog, remoteExtensions } from "../../src/host/pool/extension-catalog.ts";
import type { ControlChannel } from "../../src/host/pool/control.ts";
import { workerToolDefinition } from "../../src/host/worker/handle.ts";
import { createRemoteHostBoundary, type RemoteHostBoundaryOptions } from "../../src/host/worker/remote-boundary.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";

function tool(name: string, operation?: string): RegisteredTool {
    return {
        definition: { name, description: "", inputSchema: { type: "object" } },
        ...(operation === undefined ? {} : { permissionOperation: operation }),
        async execute() { return { kind: "output", output: "", isError: false }; },
    };
}

function decide(mode: string, registered: RegisteredTool, grants: Parameters<typeof decideToolPermission>[3] = [], options: DecideToolPermissionOptions = {}) {
    return decideToolPermission(mode, { id: "call", name: registered.definition.name, input: {} }, "/workspace", grants, {
        homeDirectory: "/home/test",
        extensionTools: [registered],
        ...options,
    });
}

describe("structured data tool permissions", () => {
    test("task reads use data.read and other Arc tools use per-tool permissions", async () => {
        const extensions = includedExtensionConfigs([]).filter((entry) => entry.path.endsWith("/core-extensions/arc"));
        const registry = await startExtensionRegistry({ extensions });
        try {
            const tools = registry.tools();
            const names = ["list", "get", "comments", "create", "update", "transition", "comment", "record_session"];
            expect(tools.map((entry) => entry.definition.name).sort()).toEqual(names.map((name) => `arc_task_${name}`).sort());
            for (const registered of tools) {
                if (["arc_task_list", "arc_task_get", "arc_task_comments"].includes(registered.definition.name)) {
                    expect(registered.permissionOperation).toBe("data.read");
                    expect(decide("ask", registered).behavior).toBe("allow");
                    expect(decide("readonly", registered).behavior).toBe("allow");
                    expect(decide("auto", registered).behavior).toBe("allow");
                    for (const when of [{ operation: "data.read" }, { tool: registered.definition.name }]) {
                        const rule = { name: "deny-read", when, then: "deny" as const };
                        for (const mode of ["ask", "auto", "readonly"]) {
                            expect(decide(mode, registered, [], { permissionRules: [rule] }))
                                .toMatchObject({ behavior: "deny", actions: [{ rule: "deny-read" }] });
                        }
                        const custom = { name: "custom", rules: [rule], defaultOutcome: "allow" as const };
                        expect(decide("custom", registered, [], { permissionModes: { custom } }))
                            .toMatchObject({ behavior: "deny", actions: [{ rule: "deny-read" }] });
                    }
                    continue;
                }
                expect(registered.permissionOperation).toBeUndefined();
                expect(decide("ask", registered).behavior).toBe("ask");
                expect(decide("readonly", registered).behavior).toBe("deny");
                expect(decide("auto", registered).behavior).toBe("review");
                const proposal = permissionGrantProposals(decide("ask", registered))[0]!;
                expect(proposal.when).toEqual({ tool: registered.definition.name, verb: "unknown" });
                const grants = [{ ...proposal, id: "grant" }];
                expect(decide("ask", registered, grants).behavior).toBe("allow");
                expect(decide("auto", registered, grants).behavior).toBe("allow");
                expect(decide("readonly", registered, grants).behavior).toBe("deny");
                for (const other of tools.filter((entry) => entry !== registered && entry.permissionOperation === undefined)) {
                    expect(decide("ask", other, grants).behavior).toBe("ask");
                    expect(decide("auto", other, grants).behavior).toBe("review");
                    expect(decide("readonly", other, grants).behavior).toBe("deny");
                }
            }
        } finally {
            await registry.close();
        }
    });

    test("pool catalog and per-turn boundary retain permission metadata", () => {
        const read = tool("help_guide", "extension.storage.read");
        const arcRead = tool("arc_task_list", "data.read");
        const registry = {
            extensionIds: () => ["vera.mcp", "vera.arc"],
            toolsByExtension: () => [
                { extensionId: "vera.mcp", tool: read },
                { extensionId: "vera.arc", tool: arcRead },
            ],
            commands: () => [],
        } as unknown as ExtensionRegistry;
        const catalog = JSON.parse(JSON.stringify(buildExtensionCatalog(registry)));
        const pooledTools = remoteExtensions({} as ControlChannel, catalog).tools.map((entry) => entry.tool);
        const pooled = pooledTools[0]!;
        const pooledArcRead = pooledTools[1]!;
        expect(pooled.permissionOperation).toBe("extension.storage.read");
        expect(decide("readonly", pooled).behavior).toBe("allow");
        expect(pooledArcRead.permissionOperation).toBe("data.read");
        expect(decide("readonly", pooledArcRead).behavior).toBe("allow");

        const definitions = JSON.parse(JSON.stringify([workerToolDefinition(pooled), workerToolDefinition(tool("arc_task_create")), workerToolDefinition(pooledArcRead)]));
        const options = {
            pipe: { notify() {}, request() {} },
            session: { path: "/nonexistent-session", header: { type: "session", version: 1, id: "test", timestamp: "2026-01-01", cwd: "/workspace" }, lineCount: 1 },
            offers: {},
            capabilities: {},
            state: {},
            extensionToolDefinitions: definitions,
            onReplicaDiverged() {},
        } as unknown as RemoteHostBoundaryOptions;
        const tools = createRemoteHostBoundary(options).boundary.owned.extensionTools!;
        expect(tools[0]!.permissionOperation).toBe("extension.storage.read");
        expect(decide("readonly", tools[0]!).behavior).toBe("allow");
        expect(decide("readonly", tools[1]!).behavior).toBe("deny");
        expect(tools[2]!.permissionOperation).toBe("data.read");
        expect(decide("readonly", tools[2]!).behavior).toBe("allow");
    });
});
