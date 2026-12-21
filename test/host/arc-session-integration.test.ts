import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openArcStore } from "../../packages/arc/src/index.ts";
import { isToolApprovalUiRequestUpdate } from "../../src/engine/protocol.ts";
import { includedExtensionConfigs } from "../../src/extensions/included.ts";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";
import type { ExtensionHostServices } from "../../src/extensions/host-services.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import type { HostArcDatabase } from "../../src/host/arc-store.ts";
import { executeArcTool } from "../../src/host/arc-tool-handler.ts";
import { createConsumerRegistry } from "../../src/host/consumers.ts";
import { InboxDeliveryCoordinator } from "../../src/host/inbox-delivery.ts";
import type { ControlChannel } from "../../src/host/pool/control.ts";
import { buildExtensionCatalog, remoteExtensions, serveWorkerExtensionRequest } from "../../src/host/pool/extension-catalog.ts";
import { HostRouter, type HostRouterOptions } from "../../src/host/pool/router.ts";
import { startSessionHost } from "../../src/host/session-host.ts";
import { sessionEndpoint } from "../../src/host/session-host/endpoint.ts";
import { StartupFindings } from "../../src/host/startup-findings.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import { Inbox } from "../../src/store/inbox.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

function response(content: AssistantMessage["content"], stopReason: "tool_use" | "stop"): AssistantMessage {
    return { role: "assistant", content, source: { provider: "faux", api: "scripted", model: "proof" }, usage: emptyUsage(), stopReason };
}

test.each(["async_subagent", "subagent"] as const)("@core %s uses its host-known resident identity", async (kind) => {
    const home = await mkdtemp(join(tmpdir(), "arc-session-integration-"));
    const inbox = Inbox.open(join(home, "inbox.db"));
    const delivery = new InboxDeliveryCoordinator(createConsumerRegistry(inbox));
    const owner = createHostArcOwner<HostArcDatabase>(join(home, "arc.sqlite"), Promise.resolve(true), (path) => {
        const store = openArcStore({ path, account: "bird", place: "ship" });
        return { path, account: "bird", place: "ship", fileIdentity: { device: 0, inode: 0 }, store, setPlace() {}, close: () => store.close() };
    });
    const extensions = await startExtensionRegistry({
        extensions: includedExtensionConfigs({}).filter((entry) => entry.path.endsWith("/core-extensions/arc")),
        storageRoots: { profile: home, machine: home },
    });
    extensions.bindHost({ arcTool: (name, input, id, signal) => executeArcTool(owner, name, input, id, signal) } as ExtensionHostServices);
    const placeholder = { residents: async () => [], canonicalPath: async (path: string) => path };
    const router = new HostRouter({ host: placeholder, worker: placeholder, hostSocket: "host", workerSocket: "worker", buildId: "test" } as unknown as HostRouterOptions);
    let worker: Awaited<ReturnType<typeof startSessionHost>> | undefined;
    let childId: string | undefined;
    let openingReleased = false;
    let requestedDuringOpening = false;
    const requests: string[] = [];
    const peer = { request: (method: string, args: readonly unknown[], signal: AbortSignal) =>
        serveWorkerExtensionRequest(extensions, method, args, signal, async (id) => {
            requests.push(id);
            if (id === childId && !openingReleased) requestedDuringOpening = true;
            return await router.waitForWorkerSession(id, "w0", signal, async () => await sessionEndpoint(worker!).resident(id));
        }) } as unknown as ControlChannel;
    const catalog = buildExtensionCatalog(extensions);
    const workerCatalog = { ...catalog, extensionOrder: [...catalog.extensionOrder, "vera.session-identity"] };
    const config = { schema_version: 1, provider: "openrouter", model: "faux/test", approval_mode: "auto" } as const;
    const parentAdapter = new FauxAdapter([
        response([{ type: "tool_call", id: "delegate", name: kind, input: { description: "Create the Arc task" } }], "tool_use"),
        ...(kind === "subagent" ? [
            response([{ type: "tool_call", id: "create", name: "arc_task_create", input: { title: "Immediate child task" } }], "tool_use"),
            response([{ type: "text", text: "Created" }], "stop"),
        ] : []),
        response([{ type: "text", text: "Delegated" }], "stop"),
        response([{ type: "text", text: "Received" }], "stop"),
    ]);
    const childAdapter = new FauxAdapter([
        response([{ type: "tool_call", id: "create", name: "arc_task_create", input: { title: "Immediate child task" } }], "tool_use"),
        response([{ type: "text", text: "Created" }], "stop"),
    ]);
    let adapters = 0;
    let ending: ReturnType<typeof setTimeout> | undefined;
    try {
        worker = await startSessionHost({
            sessions: "all", config, currentConfig: () => config, currentReachability: () => () => true,
            home, configPath: join(home, "config.json"), cacheDirectory: join(home, "catalog"),
            sessionDirectory: join(home, "sessions"), sessionIdentityReservationRoot: home,
            blockedDirectory: join(home, "blocked"), modelFailureLedgerPath: join(home, "failures.jsonl"),
            authStorage: createAuthStorage({ path: join(home, "auth.json") }),
            createAdapter: () => ++adapters === 1 ? parentAdapter : childAdapter,
            hostLog: () => {}, startupLog: () => {}, startupFindings: new StartupFindings(),
            sessionWorker: true,
            remoteExtensions: remoteExtensions(peer, workerCatalog),
            timed: async (_phase, run) => await run(),
            createServices: () => ({ models: {}, inboxDelivery: delivery }),
            turnsHeld: () => false, inboxActorForSession: () => null, pageServerUrl: () => undefined,
            forgetRestartRecords: () => {}, recentScheduleRuns: () => [], onWorkChanged: () => () => {},
        });
        worker.startStorage();
        const opening = new Set<string>();
        worker.registry.openGuard = {
            async beginCreate(id, path, parentId) {
                if (parentId === undefined) return;
                childId = id;
                await router.beginWorkerCreate("w0", id, path, parentId);
                opening.add(id);
            },
            async beginResume() { throw new Error("Unexpected resume"); },
            end(id) {
                if (!opening.delete(id)) return;
                ending = setTimeout(() => {
                    openingReleased = true;
                    router.endWorkerOpen(id);
                }, 80);
            },
        };
        const parent = await worker.registry.create({ title: "Crow", workspace: home });
        router.observe("w0", [await sessionEndpoint(worker).resident(parent.id) as NonNullable<Awaited<ReturnType<ReturnType<typeof sessionEndpoint>["resident"]>>>]);
        const attachment = parent.attach();
        try {
            expect((await attachment.receive()).type).toBe("history");
            attachment.send({ type: "prompt", content: "Delegate the task." });
            const deadline = Date.now() + 4_000;
            const observed: unknown[] = [];
            let completed = false;
            while (Date.now() < deadline) {
                const update = await Promise.race([
                    attachment.receive(),
                    Bun.sleep(deadline - Date.now()).then(() => { throw new Error(`Child did not finish: ${JSON.stringify({ observed, requests, adapters, childId })}`); }),
                ]);
                if (update.type !== "context" && update.type !== "history") observed.push(update);
                if (update.type === "ui_request" && isToolApprovalUiRequestUpdate(update)) {
                    attachment.send({ type: "ui_response", requestId: update.requestId, response: { type: "tool_approval", decision: "allow_once" } });
                }
                if (kind === "async_subagent" && update.type === "task_notification") {
                    completed = true;
                    break;
                }
                if (kind === "subagent" && update.type === "tool_finished" && update.tool === "subagent") {
                    expect(update.isError).toBe(false);
                    completed = true;
                    break;
                }
            }
            expect(completed).toBe(true);
            const expectedId = kind === "async_subagent" ? childId : parent.id;
            if (expectedId === undefined) throw new Error("Child was not registered");
            if (requests.length === 0) throw new Error(`No Arc request: ${JSON.stringify({ observed, adapters })}`);
            expect(requests).toEqual([expectedId]);
            if (kind === "async_subagent") {
                expect(requestedDuringOpening).toBe(true);
                expect(expectedId).not.toBe(parent.id);
            }
            const tasks = (await owner.get()).store.listTasks({ q: "Immediate child task" }).items;
            expect(tasks).toHaveLength(1);
            expect(tasks[0]?.createdSession).toBe(expectedId);
        } finally {
            attachment.detach();
        }
    } finally {
        if (ending !== undefined) clearTimeout(ending);
        if (childId !== undefined) router.endWorkerOpen(childId);
        await worker?.close();
        await extensions.close();
        owner.close();
        delivery.close();
        inbox.close();
        await rm(home, { recursive: true, force: true });
    }
}, 15_000);
