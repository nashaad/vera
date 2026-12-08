import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../../packages/arc/src/index.ts";
import { includedExtensionConfigs } from "../../src/extensions/included.ts";
import { checkToolOperation } from "../../src/extensions/tool-operations.ts";
import { loadExtensionManifest } from "../../src/extensions/manifest.ts";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";
import type { ExtensionHostServices } from "../../src/extensions/host-services.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import type { HostArcDatabase } from "../../src/host/arc-store.ts";
import { executeArcTool } from "../../src/host/arc-tool-handler.ts";
import { bindArcSessionTools } from "../../src/host/arc-session-tools.ts";
import { buildExtensionCatalog, remoteExtensions, serveWorkerExtensionRequest } from "../../src/host/pool/extension-catalog.ts";
import type { ControlChannel } from "../../src/host/pool/control.ts";
import { workerSessionOptions } from "../../src/host/pool/in-process.ts";
import { HostRouter, type HostRouterOptions } from "../../src/host/pool/router.ts";
import type { StartSessionHostOptions } from "../../src/host/session-host/types.ts";
import { withoutArcExtension, withoutHostExtensions } from "../../src/host/session-host/extensions.ts";
import { createWorkerBoundaryServer, type WorkerBoundaryServerOptions } from "../../src/host/worker/boundary-server.ts";
import { workerToolDefinition } from "../../src/host/worker/handle.ts";
import { createRemoteHostBoundary, type RemoteHostBoundaryOptions } from "../../src/host/worker/remote-boundary.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool, ToolExecutionResult } from "../../src/tools/types.ts";

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function configs(disabled: readonly string[] = []) {
    return includedExtensionConfigs({ disabled_included_extensions: disabled }).filter((entry) => entry.path.endsWith("/core-extensions/arc"));
}

function context(id: string) {
    const runtime = new ToolRuntime("/workspace");
    runtime.sessionId = id;
    return runtime;
}

function value(result: ToolExecutionResult): Record<string, any> {
    if (result.kind !== "output") throw new Error("Expected tool output");
    expect(result.isError).toBe(false);
    return JSON.parse(result.output);
}

function tool(tools: readonly RegisteredTool[], name: string): RegisteredTool {
    const found = tools.find((entry) => entry.definition.name === `arc_task_${name}`);
    if (found === undefined) throw new Error(`Missing ${name}`);
    return found;
}

function queueTool(tools: readonly RegisteredTool[], name: string): RegisteredTool {
    const found = tools.find((entry) => entry.definition.name === `arc_queue_${name}`);
    if (found === undefined) throw new Error(`Missing queue ${name}`);
    return found;
}

describe("arc session tool routing", () => {
    test("host, pool worker and turn worker call the same home store with bound sessions", async () => {
        const dir = mkdtempSync(join(tmpdir(), "arc-tool-routing-"));
        dirs.push(dir);
        const owner = createHostArcOwner<HostArcDatabase>(join(dir, "arc.sqlite"), Promise.resolve(true), (path) => {
            const store = openArcStore({ path, account: "bird", place: "ship" });
            return { path, account: "bird", place: "ship", store, setPlace() {}, close: () => store.close() };
        });
        const failures: string[] = [];
        const registry = await startExtensionRegistry({
            extensions: configs(),
            storageRoots: { profile: dir, machine: dir },
            onFailure: (failure) => failures.push(failure.message),
        });
        const arcTool: NonNullable<ExtensionHostServices["arcTool"]> = (name, input, sessionId, signal) =>
            executeArcTool(owner, name, input, sessionId, signal);
        registry.bindHost({ arcTool } as ExtensionHostServices);
        const inProcessOptions = workerSessionOptions({ arcTool } as StartSessionHostOptions, {
            startupConfig: {}, currentConfig: () => ({}),
        } as Parameters<typeof workerSessionOptions>[1]);
        const inProcessRegistry = await startExtensionRegistry({
            extensions: configs(), storageRoots: { profile: dir, machine: dir },
        });
        inProcessRegistry.bindHost({ arcTool: inProcessOptions.arcTool } as ExtensionHostServices);
        const hostContext = context("host-session");
        const poolContext = context("pool-session");
        const forgedContext = context("another-session");
        const missingContext = context("");
        try {
            expect(failures).toEqual([]);
            expect(registry.tools()).toHaveLength(12);
            const signal = new AbortController().signal;
            const store = (await owner.get()).store;
            const project = store.createProject({ name: "Voyage" });
            const epic = store.createEpic({ project: project.key, name: "Reef" });
            const created = value(await tool(registry.tools(), "create").execute({ title: "Star chart", epic: epic.key }, hostContext, signal));
            expect(created.created_session).toBe("host-session");

            const catalog = JSON.parse(JSON.stringify(buildExtensionCatalog(registry)));
            const peer = {
                request: (method: string, args: readonly unknown[], callSignal: AbortSignal) =>
                    serveWorkerExtensionRequest(registry, method, args, callSignal, (id) => id === "pool-session"),
            } as unknown as ControlChannel;
            const poolTools = remoteExtensions(peer, catalog).tools.map((entry) => entry.tool);
            expect(poolTools).toHaveLength(12);
            for (const name of ["list", "get", "comments"]) {
                expect(tool(inProcessRegistry.tools(), name).permissionOperation).toBe("data.read");
                expect(tool(poolTools, name).permissionOperation).toBe("data.read");
            }
            expect(queueTool(poolTools, "list").permissionOperation).toBe("data.read");
            for (const name of ["add", "remove", "move"]) expect(queueTool(poolTools, name).permissionOperation).toBe("data.write");
            expect(value(await queueTool(registry.tools(), "add").execute({ ref: created.id }, hostContext, signal))).toMatchObject({ id: created.id, session_linked: true });
            expect(value(await queueTool(poolTools, "list").execute({}, poolContext, signal)).items[0].id).toBe(created.id);
            const updated = value(await tool(inProcessRegistry.tools(), "update").execute({ ref: created.id, title: "Revised chart" }, poolContext, signal));
            expect(updated.session_linked).toBe(true);
            expect(value(await tool(poolTools, "get").execute({ ref: created.id }, poolContext, signal)).title).toBe("Revised chart");
            const poolUpdate = tool(poolTools, "update");
            const schema = poolUpdate.definition.inputSchema as { allOf: Array<{ anyOf?: Array<{ required: string[] }> }> };
            expect(schema.allOf.some((clause) => clause.anyOf?.some((choice) => choice.required.includes("epic")))).toBe(true);
            expect(value(await poolUpdate.execute({ ref: created.id, epic: null }, poolContext, signal)).epic).toBeNull();
            expect(value(await poolUpdate.execute({ ref: created.id, epic: epic.key }, poolContext, signal)).epic).toBe(epic.key);
            for (const unowned of [forgedContext, missingContext]) {
                const refused = await tool(poolTools, "record_session").execute({ ref: created.id }, unowned, signal);
                expect(refused.kind).toBe("output");
                if (refused.kind !== "output") throw new Error("Expected tool output");
                expect(refused.isError).toBe(true);
                expect(JSON.parse(refused.output)).toMatchObject({ error: "unavailable", message: expect.stringContaining("assigned to this worker") });
            }
            const invalidPriority = await tool(poolTools, "create").execute({ title: "Chart", priority: 6 }, poolContext, signal);
            expect(invalidPriority.kind).toBe("output");
            if (invalidPriority.kind !== "output") throw new Error("Expected tool output");
            expect(invalidPriority.isError).toBe(true);
            expect(JSON.parse(invalidPriority.output)).toEqual({ error: "invalid_request", message: "priority must be an integer from 0 to 5" });

            const server = createWorkerBoundaryServer({
                pipe: { closed: new Promise<void>(() => {}), notify() {} },
                store: {},
                services: {},
                extensionTools: poolTools,
                toolRuntime: poolContext,
            } as unknown as WorkerBoundaryServerOptions);
            const turn = createRemoteHostBoundary({
                pipe: { notify() {}, request: (request: unknown) => server.handleRequest(request) },
                session: { path: "/nonexistent-session", header: { type: "session", version: 1, id: "pool-session", timestamp: "2026-01-01", cwd: "/workspace" }, lineCount: 1 },
                offers: {}, capabilities: {}, state: {},
                extensionToolDefinitions: poolTools.map(workerToolDefinition),
                onReplicaDiverged() {},
            } as unknown as RemoteHostBoundaryOptions).boundary.owned.extensionTools!;
            expect(value(await queueTool(turn, "remove").execute({ ref: created.id }, forgedContext, signal))).toMatchObject({ id: created.id, session_linked: true });
            expect(store.isQueued(created.id)).toBe(false);
            const comment = value(await tool(turn, "comment").execute({ ref: created.id, body: "Plot the reef" }, forgedContext, signal));
            expect(comment.author.session_id).toBe("pool-session");
            expect(store.getTask(created.id)).toMatchObject({ title: "Revised chart", epic: epic.key });
            expect(store.listTaskSessions(created.id).items.map((entry) => entry.sessionId).sort()).toEqual(["host-session", "pool-session"]);
            expect(store.listComments(created.id).items[0]?.author.sessionId).toBe("pool-session");
            const missing = await tool(turn, "update").execute({ ref: created.id, epic: "Missing reef" }, forgedContext, signal);
            expect(missing.kind).toBe("output");
            if (missing.kind !== "output") throw new Error("Expected tool output");
            expect(missing.isError).toBe(true);
            expect(JSON.parse(missing.output)).toEqual({ error: "not_found", message: "Epic not found: Missing reef. Check the epic name or number and try again." });
        } finally {
            await hostContext.close();
            await poolContext.close();
            await forgedContext.close();
            await missingContext.close();
            await inProcessRegistry.close();
            await registry.close();
            owner.close();
        }
    });

    test("child writes use their resident binding, not a forged session header", async () => {
        const dir = mkdtempSync(join(tmpdir(), "arc-child-routing-"));
        dirs.push(dir);
        const sessions = join(dir, "sessions");
        mkdirSync(sessions);
        writeFileSync(join(sessions, "child.jsonl"), JSON.stringify({ type: "session", id: "child", parentId: "victim" }) + "\n");
        const owner = createHostArcOwner<HostArcDatabase>(join(dir, "arc.sqlite"), Promise.resolve(true), (path) => {
            const store = openArcStore({ path, account: "bird", place: "ship" });
            return { path, account: "bird", place: "ship", fileIdentity: { device: 0, inode: 0 }, store, setPlace() {}, close: () => store.close() };
        });
        const registry = await startExtensionRegistry({ extensions: configs(), storageRoots: { profile: dir, machine: dir } });
        registry.bindHost({ arcTool: (name, input, id, signal) => executeArcTool(owner, name, input, id, signal) } as ExtensionHostServices);
        const owned = new Set(["parent", "victim", "async-child"]);
        const peer = { request: (method: string, args: readonly unknown[], signal: AbortSignal) =>
            serveWorkerExtensionRequest(registry, method, args, signal, (id) => owned.has(id)) } as unknown as ControlChannel;
        const remoteTools = remoteExtensions(peer, buildExtensionCatalog(registry)).tools.map((entry) => entry.tool);
        const arcTools = new Set(remoteTools);
        let active = true;
        const parentTools = bindArcSessionTools(remoteTools, arcTools, "parent", () => active);
        const asyncTools = bindArcSessionTools(remoteTools, arcTools, "async-child", () => true);
        const runtime = new ToolRuntime("/workspace", undefined, undefined, undefined, undefined, undefined, true);
        runtime.sessionId = "child";
        const signal = new AbortController().signal;
        try {
            const created = value(await tool(parentTools, "create").execute({ title: "Child task" }, runtime, signal));
            expect(created.created_session).toBe("parent");
            expect(runtime.sessionId).toBe("child");
            const comment = value(await tool(parentTools, "comment").execute({ ref: created.id, body: "Charted" }, runtime, signal));
            expect(comment.author.session_id).toBe("parent");
            const store = (await owner.get()).store;
            expect(store.getTask(created.id)?.createdSession).toBe("parent");
            expect(store.listTaskSessions(created.id).items.map((entry) => entry.sessionId)).toEqual(["parent"]);
            expect(store.listComments(created.id).items[0]?.author.sessionId).toBe("parent");

            runtime.sessionId = "async-child";
            const direct = value(await tool(asyncTools, "comment").execute({ ref: created.id, body: "Direct" }, runtime, signal));
            expect(direct.author.session_id).toBe("async-child");
            expect(store.listTaskSessions(created.id).items.map((entry) => entry.sessionId).sort()).toEqual(["async-child", "parent"]);
            expect(value(await queueTool(parentTools, "add").execute({ ref: created.id }, runtime, signal)).session_linked).toBe(true);
            expect(value(await queueTool(asyncTools, "move").execute({ ref: created.id, direction: "up" }, runtime, signal)).session_linked).toBe(true);
            expect(store.listTaskSessions(created.id).items.map((entry) => entry.sessionId).sort()).toEqual(["async-child", "parent"]);

            active = false;
            const ended = await tool(parentTools, "comment").execute({ ref: created.id, body: "Not written" }, runtime, signal);
            expect(ended).toMatchObject({ kind: "output", isError: true });
            expect(await queueTool(parentTools, "remove").execute({ ref: created.id }, runtime, signal)).toMatchObject({ isError: true });
            owned.delete("async-child");
            const unowned = await tool(asyncTools, "comment").execute({ ref: created.id, body: "Not written" }, runtime, signal);
            expect(unowned).toMatchObject({ kind: "output", isError: true });
            expect(await queueTool(asyncTools, "remove").execute({ ref: created.id }, runtime, signal)).toMatchObject({ isError: true });
            expect(store.isQueued(created.id)).toBe(true);
            expect(store.listComments(created.id).items).toHaveLength(2);
        } finally {
            await runtime.close();
            await registry.close();
            owner.close();
        }
    });

    test("worker session ownership never falls back to an id hash", async () => {
        const endpoint = { residents: async () => [] };
        const router = new HostRouter({
            host: endpoint, worker: endpoint, hostSocket: "host", workerSocket: "worker", buildId: "test",
        } as unknown as HostRouterOptions);
        expect(router.ownsWorkerSession("unknown", "w0")).toBe(false);
        await router.beginWorkerCreate("w0", "opening");
        expect(router.ownsWorkerSession("opening", "w0")).toBe(true);
        expect(router.ownsWorkerSession("opening", "w1")).toBe(false);
        router.endWorkerOpen("opening");
        expect(router.ownsWorkerSession("opening", "w0")).toBe(false);
        router.observe("w0", [{ id: "resident", sessionPath: "/session", workspace: "/workspace" }]);
        expect(router.ownsWorkerSession("resident", "w0")).toBe(true);
        expect(router.ownsWorkerSession("resident", "w1")).toBe(false);
        router.observe("w0", []);
        expect(router.ownsWorkerSession("resident", "w0")).toBe(false);
    });

    test("an installed extension cannot claim data.read", async () => {
        const dir = mkdtempSync(join(tmpdir(), "arc-tool-reserved-"));
        dirs.push(dir);
        writeFileSync(join(dir, "vera.extension.json"), JSON.stringify({
            id: "crow.tools", version: "1.0.0", sdk: "1", entrypoint: "extension.ts",
            capabilities: ["tools.register"], unreviewed_tools: ["crow_read"],
        }));
        writeFileSync(join(dir, "extension.ts"), `
            export function activate(vera) {
                vera.tools.register({
                    name: "crow_read",
                    description: "Read a chart",
                    inputSchema: { type: "object", properties: {} },
                    permissionOperation: "data.read",
                    run() { return { output: "chart" }; },
                });
            }
        `);
        const failures: string[] = [];
        const registry = await startExtensionRegistry({
            extensions: [{ path: dir, enabled: true, config: null }],
            onFailure: (failure) => failures.push(failure.message),
        });
        try {
            expect(registry.extensionIds()).toEqual([]);
            expect(registry.tools()).toEqual([]);
            expect(failures).toEqual([
                "Extension crow.tools failed to load: Extension tool crow_read declares reserved operation data.read",
            ]);
        } finally {
            await registry.close();
        }
    });

    test("included extension defaults on, can be disabled, and never activates in turn workers", async () => {
        const enabled = configs();
        expect(enabled).toHaveLength(1);
        const loaded = loadExtensionManifest(enabled[0]!.path);
        expect(() => checkToolOperation(loaded, "arc_task_list", "data.read")).not.toThrow();
        expect(() => checkToolOperation({ ...loaded, directory: "/untrusted-extension" }, "arc_task_list", "data.read")).toThrow("reserved operation");
        expect(configs(["vera.arc"])).toEqual([]);
        expect(withoutArcExtension(enabled)).toEqual([]);
        expect(withoutHostExtensions(enabled)).toEqual([]);
        const disabled = await startExtensionRegistry({ extensions: configs(["vera.arc"]) });
        try {
            expect(disabled.tools()).toEqual([]);
            expect(buildExtensionCatalog(disabled).toolCatalog).toEqual([]);
        } finally {
            await disabled.close();
        }
    });
});
