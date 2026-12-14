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
    test("@core task reads and writes use their data operations in every mode", async () => {
        const extensions = includedExtensionConfigs({}).filter((entry) => entry.path.endsWith("/core-extensions/arc"));
        const registry = await startExtensionRegistry({ extensions });
        try {
            const tools = registry.tools();
            const names = ["list", "get", "comments", "create", "update", "transition", "comment", "record_session"];
            expect(tools.map((entry) => entry.definition.name).sort()).toEqual([
                ...names.map((name) => `arc_task_${name}`),
                "arc_queue_list", "arc_queue_add", "arc_queue_remove", "arc_queue_move",
            ].sort());
            for (const registered of tools) {
                if (["arc_task_list", "arc_task_get", "arc_task_comments", "arc_queue_list"].includes(registered.definition.name)) {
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
                expect(registered.permissionOperation).toBe("data.write");
                const unclassified = { ...registered, permissionOperation: undefined };
                const ask = decide("ask", registered);
                expect(ask.behavior).toBe("ask");
                expect(ask.reason).toBe(decide("ask", unclassified).reason);
                const before = decide("readonly", unclassified);
                const after = decide("readonly", registered);
                expect(after.behavior).toBe(before.behavior);
                expect(after.reason).toBe(before.reason);
                expect(after).toMatchObject({ behavior: "deny", source: "mode", actions: [{ rule: "readonly.default" }] });
                expect(decide("auto", registered)).toMatchObject({
                    behavior: "allow", actions: [{ rule: "routine.data_write" }],
                });
                const proposal = permissionGrantProposals(decide("ask", registered))[0]!;
                expect(proposal.when).toEqual({ operation: "data.write", tool: registered.definition.name });
                const grants = [{ ...proposal, id: "grant" }];
                expect(decide("ask", registered, grants).behavior).toBe("allow");
                expect(decide("auto", registered, grants).behavior).toBe("allow");
                expect(decide("readonly", registered, grants).behavior).toBe("deny");
                for (const other of tools.filter((entry) => entry !== registered && entry.permissionOperation === "data.write")) {
                    expect(decide("ask", other, grants).behavior).toBe("ask");
                    expect(decide("auto", other, grants).behavior).toBe("allow");
                    expect(decide("readonly", other, grants).behavior).toBe("deny");
                }
            }
            const create = tools.find((entry) => entry.definition.name === "arc_task_create")!;
            const transition = tools.find((entry) => entry.definition.name === "arc_task_transition")!;
            const grant = { ...permissionGrantProposals(decide("ask", create))[0]!, id: "create-grant" };
            const publish = { id: "publish", name: "arc_task_transition", input: { ref: "crow-1", transition: "publish" } };
            expect(decideToolPermission("ask", publish, "/workspace", [grant], {
                homeDirectory: "/home/test", extensionTools: [transition],
            }).behavior).toBe("ask");
            expect(decideToolPermission("auto", publish, "/workspace", [], {
                homeDirectory: "/home/test", extensionTools: [transition],
            })).toMatchObject({ behavior: "allow", actions: [{ rule: "routine.data_write" }] });
            const readonlyPublish = decideToolPermission("readonly", publish, "/workspace", [grant], {
                homeDirectory: "/home/test", extensionTools: [transition],
            });
            const readonlyBefore = decideToolPermission("readonly", publish, "/workspace", [], {
                homeDirectory: "/home/test", extensionTools: [{ ...transition, permissionOperation: undefined }],
            });
            expect(readonlyPublish.behavior).toBe(readonlyBefore.behavior);
            expect(readonlyPublish.reason).toBe(readonlyBefore.reason);
        } finally {
            await registry.close();
        }
    });

    test("pool catalog and per-turn boundary retain permission metadata", () => {
        const read = tool("help_guide", "extension.storage.read");
        const arcRead = tool("arc_task_list", "data.read");
        const arcWrite = tool("arc_task_create", "data.write");
        const offTool = { ...tool("browser_read"), enabledByDefault: false };
        const registry = {
            extensionIds: () => ["vera.mcp", "vera.arc", "vera.builtin-browser"],
            toolsByExtension: () => [
                { extensionId: "vera.mcp", tool: read },
                { extensionId: "vera.arc", tool: arcRead },
                { extensionId: "vera.arc", tool: arcWrite },
                { extensionId: "vera.builtin-browser", tool: offTool },
            ],
            commands: () => [],
        } as unknown as ExtensionRegistry;
        const catalog = JSON.parse(JSON.stringify(buildExtensionCatalog(registry)));
        expect(catalog.toolCatalog.find((entry: { tool: { definition: { name: string } } }) =>
            entry.tool.definition.name === "browser_read").tool.enabledByDefault).toBe(false);
        const pooledTools = remoteExtensions({} as ControlChannel, catalog).tools.map((entry) => entry.tool);
        const pooled = pooledTools[0]!;
        const pooledArcRead = pooledTools[1]!;
        const pooledArcWrite = pooledTools[2]!;
        const pooledOff = pooledTools[3]!;
        expect(pooledOff.enabledByDefault).toBe(false);
        expect(pooledArcWrite.permissionOperation).toBe("data.write");
        expect(decide("auto", pooledArcWrite)).toMatchObject({ behavior: "allow", actions: [{ rule: "routine.data_write" }] });
        expect(pooled.permissionOperation).toBe("extension.storage.read");
        expect(decide("readonly", pooled).behavior).toBe("allow");
        expect(pooledArcRead.permissionOperation).toBe("data.read");
        expect(decide("readonly", pooledArcRead).behavior).toBe("allow");

        const definitions = JSON.parse(JSON.stringify([workerToolDefinition(pooled), workerToolDefinition(pooledArcWrite), workerToolDefinition(pooledArcRead), workerToolDefinition(pooledOff)]));
        expect(workerToolDefinition(pooledOff).enabledByDefault).toBe(false);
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
        expect(tools[1]!.permissionOperation).toBe("data.write");
        expect(decide("readonly", tools[1]!).behavior).toBe("deny");
        expect(decide("ask", tools[1]!).behavior).toBe("ask");
        expect(decide("auto", tools[1]!)).toMatchObject({ behavior: "allow", actions: [{ rule: "routine.data_write" }] });
        expect(tools[2]!.permissionOperation).toBe("data.read");
        expect(decide("readonly", tools[2]!).behavior).toBe("allow");
    });
});
