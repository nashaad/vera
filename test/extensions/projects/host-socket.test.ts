import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requestExtensionThroughHost } from "../../../src/host/extension-request-client.ts";
import { attachAgent, type AttachedAgentClient } from "../../../src/host/attached-client.ts";
import { listAgentsThroughHost } from "../../../src/host/agent-list-client.ts";
import { connectHost } from "../../../src/host/connection.ts";
import { requestHostIdentity, requestStartProjectCoordinator } from "../../../src/host/protocol.ts";
import { startResidentHost } from "../../../src/host/runtime.ts";
import type { JsonValue } from "../../../src/sdk/json.ts";
import { SessionStore } from "../../../src/store/session-store.ts";
import { socketAndLoopbackTest } from "../../support/socket-probe.ts";

const DESCRIPTION_TEMPLATE = "## Goals\n\n## Scope\n\n## Budget\n\n## Decisions\n";
const TEMPLATE_VERSION = createHash("sha256").update(DESCRIPTION_TEMPLATE, "utf8").digest("hex");

function hash(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

async function folderGrants(client: AttachedAgentClient): Promise<readonly string[]> {
    await client.send({ type: "get_permissions", requestId: "folder-grants" });
    for (;;) {
        const update = await client.receive(AbortSignal.timeout(10_000));
        if (update.type === "permissions") {
            return (update.inspection?.activeGrants ?? [])
                .filter((grant) => grant.kind === "action" && grant.when.tool === "start_thread")
                .flatMap((grant) => grant.when.path === undefined ? [] : [grant.when.path]);
        }
    }
}

async function locate(socketPath: string, id: string): Promise<{ socket_path: string; worker_id: string }> {
    const connection = await connectHost({ socketPath });
    try {
        await connection.send({ type: "locate_agent", agent_id: id });
        const reply = await connection.receiveWithin(5_000, "Agent location deadline exceeded") as {
            type?: string;
            socket_path?: unknown;
            worker_id?: unknown;
        };
        if (reply.type !== "agent_location" || typeof reply.socket_path !== "string" || typeof reply.worker_id !== "string") {
            throw new Error(`No agent location for ${id}`);
        }
        return { socket_path: reply.socket_path, worker_id: reply.worker_id };
    } finally {
        connection.close();
    }
}

socketAndLoopbackTest("@core direct host socket requests create and save projects", async () => {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = mkdtempSync(join(tmpdir(), "vera-dev", "projects-host-"));
    const webRoot = join(home, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>Vera</title>");
    writeFileSync(join(webRoot, "main.js"), "");
    writeFileSync(join(webRoot, "styles.css"), "");
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        host = await startResidentHost({
            home, webRoot, inProcessWorker: true, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask", curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
                experimental: { projects: true },
            },
        });
        const socket = host.server.socketPath;
        const request = (name: string, payload: JsonValue) =>
            requestExtensionThroughHost(socket, "vera.projects", name, payload, AbortSignal.timeout(10_000));
        const created = await request("create", {
            title: "Crow chart",
            ask: "Find where the shiny buttons went.",
        }) as { id: string };
        expect(created.id).toMatch(/^proj_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
        const folder = join(home, "extension-data", "vera.projects", "projects", created.id);
        expect(existsSync(join(folder, "plan.md"))).toBe(true);
        expect(existsSync(join(folder, "files"))).toBe(true);
        expect(await request("get", { id: created.id })).toMatchObject({
            id: created.id,
            title: "Crow chart",
            ask: "Find where the shiny buttons went.",
            folders: [],
            sessions: [],
            values: {},
        });
        expect(await request("for-project", { project_id: created.id })).toMatchObject({
            project: { id: created.id, folder, files: join(folder, "files"), folders: [] },
        });
        const work = join(home, "work");
        mkdirSync(work);
        const canonicalWork = realpathSync(work);
        expect(await request("add-folder", { project_id: created.id, folder: work }))
            .toMatchObject({ folders: [canonicalWork] });
        expect(await request("add-folder", { project_id: created.id, folder: work }))
            .toMatchObject({ folders: [canonicalWork] });
        expect(await request("for-project", { project_id: created.id }))
            .toMatchObject({ project: { folders: [canonicalWork] } });
        await expect(request("remove-folder", { project_id: created.id, folder: join(home, "other") }))
            .rejects.toThrow("is not in project");
        expect(await request("remove-folder", { project_id: created.id, folder: work }))
            .toMatchObject({ folders: [] });
        await request("update", { id: created.id, title: "Crow chart revised" });
        expect(await request("add-session", {
            project_id: created.id,
            session_id: "host-session",
            role: "thread",
        })).toMatchObject({ session: { id: "host-session", role: "thread", values: {} } });
        await request("set-values", {
            project_id: created.id,
            set: { mood: { value: "calm", by: "host" } },
        });
        await request("set-values", {
            project_id: created.id,
            session_id: "host-session",
            set: { up_to: { value: 2, by: "host" } },
        });
        expect(await request("for-session", { session_id: "host-session" })).toMatchObject({
            project: { id: created.id, title: "Crow chart revised", role: "thread", plan_path: join(folder, "threads", "host-session", "plan.md") },
        });
        expect(await request("get-description", { project_id: created.id })).toMatchObject({
            text: DESCRIPTION_TEMPLATE,
            version: TEMPLATE_VERSION,
        });
        rmSync(join(folder, "description.md"));
        expect(await request("get-description", { project_id: created.id })).toMatchObject({
            text: DESCRIPTION_TEMPLATE,
            version: TEMPLATE_VERSION,
        });
        expect(existsSync(join(folder, "description.md"))).toBe(false);
        const description = "## Goals\n\nFind the shiny buttons.\n";
        expect(await request("set-description", {
            project_id: created.id,
            text: description,
            base_version: TEMPLATE_VERSION,
        })).toEqual({ version: hash(description), updated_at: expect.any(Number) });
        expect(await request("get-description", { project_id: created.id })).toMatchObject({
            text: description,
            version: hash(description),
        });
        await expect(request("set-description", {
            project_id: created.id,
            text: "## Goals\n\nA later edit.\n",
            base_version: TEMPLATE_VERSION,
        })).rejects.toThrow("stale description version");
        expect(await request("list", {})).toMatchObject({
            total: 1,
            projects: [{ id: created.id, title: "Crow chart revised", session_count: 1, coordinator_count: 0 }],
        });
        expect(await request("list", { sessions: true })).toMatchObject({
            projects: [{ sessions: [{ id: "host-session", role: "thread" }] }],
        });
        expect(await request("report-thread", {
            project_id: created.id,
            session_id: "host-session",
            status: "ready_for_review",
            summary: "The socket path works.",
        })).toEqual({
            report: {
                status: "ready_for_review",
                summary: "The socket path works.",
                reported_at: expect.any(Number),
            },
            updated_at: expect.any(Number),
        });
        expect(await request("mark-thread-read", {
            project_id: created.id,
            session_id: "host-session",
        })).toEqual({ read_at: expect.any(Number), updated_at: expect.any(Number) });
        expect(await request("set-thread-resolved", {
            project_id: created.id,
            session_id: "host-session",
            resolved: true,
        })).toEqual({ resolved: true, updated_at: expect.any(Number) });
        expect(await request("get", { id: created.id })).toMatchObject({
            sessions: [{
                id: "host-session",
                status: "ready_for_review",
                summary: "The socket path works.",
                read_at: expect.any(Number),
                resolved: true,
            }],
        });
        await expect(request("report-thread", {
            project_id: created.id,
            session_id: "host-session",
            status: "blocked",
            summary: "Not a status.",
        })).rejects.toThrow("invalid thread status");
        expect(await request("remove-session", {
            project_id: created.id,
            session_id: "host-session",
        })).toEqual({ removed: true, updated_at: expect.any(Number) });
        await expect(request("get", { id: "proj_00000000000000000000000000" })).rejects.toThrow("unknown project");
        await expect(request("create", { title: "" })).rejects.toThrow("title must be");
        await expect(request("add-session", {
            project_id: created.id,
            session_id: "host-session",
            role: "owner",
        })).rejects.toThrow("invalid role");
    } finally {
        try {
            await host?.close();
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    }
}, 30_000);

socketAndLoopbackTest("@core remove-folder revokes the coordinator's folder grant", async () => {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = mkdtempSync(join(tmpdir(), "vera-dev", "projects-grant-"));
    const webRoot = join(home, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>Vera</title>");
    writeFileSync(join(webRoot, "main.js"), "");
    writeFileSync(join(webRoot, "styles.css"), "");
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        host = await startResidentHost({
            home, webRoot, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask", curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
                experimental: { projects: true },
            },
        });
        const socket = host.server.socketPath;
        const request = (name: string, payload: JsonValue) =>
            requestExtensionThroughHost(socket, "vera.projects", name, payload, AbortSignal.timeout(10_000));
        const work = join(home, "work");
        mkdirSync(work);
        const created = await request("create", { title: "Crow chart", folders: [work] }) as { id: string };
        const ready = await requestStartProjectCoordinator(socket, created.id);
        expect(ready?.type).toBe("agent_ready");
        if (ready?.type !== "agent_ready") {
            throw new Error(ready?.type === "agent_start_failed" ? ready.reason : "No coordinator reply");
        }
        const entry = host.registry.agents.get(ready.agent_id);
        expect(entry).toBeDefined();
        const canonicalWork = realpathSync(work);
        expect(entry!.store.permissionGrants()).toMatchObject([{
            kind: "action",
            when: { tool: "start_thread", verb: "write", path: canonicalWork },
        }]);
        const extra = join(home, "extra");
        mkdirSync(extra);
        const canonicalExtra = realpathSync(extra);
        await request("add-folder", { project_id: created.id, folder: extra });
        expect(entry!.store.permissionGrants()).toMatchObject([
            { when: { tool: "start_thread", verb: "write", path: canonicalWork } },
            { when: { tool: "start_thread", verb: "write", path: canonicalExtra } },
        ]);
        await expect(request("remove-folder", { project_id: created.id, folder: join(home, "other") }))
            .rejects.toThrow("is not in project");
        expect(entry!.store.permissionGrants()).toHaveLength(2);
        await request("remove-folder", { project_id: created.id, folder: work });
        expect(host.registry.agents.has(ready.agent_id)).toBe(true);
        expect(entry!.store.permissionGrants()).toMatchObject([
            { when: { tool: "start_thread", verb: "write", path: canonicalExtra } },
        ]);
        await request("remove-folder", { project_id: created.id, folder: extra });
        expect(entry!.store.permissionGrants()).toEqual([]);
        expect((await SessionStore.open(entry!.store.path)).permissionGrants()).toEqual([]);
    } finally {
        try {
            await host?.close();
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    }
}, 30_000);

socketAndLoopbackTest("@core add and remove folder reach a stored coordinator through its session file", async () => {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = mkdtempSync(join(tmpdir(), "vera-dev", "projects-stored-grant-"));
    const webRoot = join(home, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>Vera</title>");
    writeFileSync(join(webRoot, "main.js"), "");
    writeFileSync(join(webRoot, "styles.css"), "");
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        host = await startResidentHost({
            home, webRoot, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask", curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
                experimental: { projects: true },
            },
        });
        const socket = host.server.socketPath;
        const request = (name: string, payload: JsonValue) =>
            requestExtensionThroughHost(socket, "vera.projects", name, payload, AbortSignal.timeout(10_000));
        const work = join(home, "work");
        mkdirSync(work);
        const extra = join(home, "extra");
        mkdirSync(extra);
        const canonicalWork = realpathSync(work);
        const canonicalExtra = realpathSync(extra);
        const created = await request("create", { title: "Crow chart", folders: [work] }) as { id: string };
        const ready = await requestStartProjectCoordinator(socket, created.id);
        expect(ready?.type).toBe("agent_ready");
        if (ready?.type !== "agent_ready") {
            throw new Error(ready?.type === "agent_start_failed" ? ready.reason : "No coordinator reply");
        }
        const sessionPath = host.registry.agents.get(ready.agent_id)!.store.path;
        const connection = await connectHost({ socketPath: socket });
        try {
            await connection.send({ type: "close_agent", target_agent_id: ready.agent_id });
            const reply = await connection.receiveWithin(10_000, "Close deadline exceeded") as { type?: string };
            expect(reply.type).toBe("agent_closed");
        } finally {
            connection.close();
        }
        expect(host.registry.agents.has(ready.agent_id)).toBe(false);
        await request("add-folder", { project_id: created.id, folder: extra });
        expect((await SessionStore.open(sessionPath)).permissionGrants()).toMatchObject([
            { when: { tool: "start_thread", verb: "write", path: canonicalWork } },
            { when: { tool: "start_thread", verb: "write", path: canonicalExtra } },
        ]);
        await request("remove-folder", { project_id: created.id, folder: work });
        expect((await SessionStore.open(sessionPath)).permissionGrants()).toMatchObject([
            { when: { tool: "start_thread", verb: "write", path: canonicalExtra } },
        ]);
    } finally {
        try {
            await host?.close();
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    }
}, 30_000);

socketAndLoopbackTest("@core a pooled coordinator receives and loses folder grants through its worker", async () => {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = mkdtempSync(join(tmpdir(), "vera-dev", "projects-pooled-grant-"));
    const webRoot = join(home, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>Vera</title>");
    writeFileSync(join(webRoot, "main.js"), "");
    writeFileSync(join(webRoot, "styles.css"), "");
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    let client: AttachedAgentClient | undefined;
    try {
        host = await startResidentHost({
            home, webRoot, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask", curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
                experimental: { projects: true },
            },
        });
        const socket = host.server.socketPath;
        const request = (name: string, payload: JsonValue) =>
            requestExtensionThroughHost(socket, "vera.projects", name, payload, AbortSignal.timeout(10_000));
        const work = join(home, "work");
        mkdirSync(work);
        const extra = join(home, "extra");
        mkdirSync(extra);
        const canonicalWork = realpathSync(work);
        const canonicalExtra = realpathSync(extra);
        const created = await request("create", { title: "Crow chart", folders: [work] }) as { id: string };
        const ready = await requestStartProjectCoordinator(socket, created.id);
        expect(ready?.type).toBe("agent_ready");
        if (ready?.type !== "agent_ready") {
            throw new Error(ready?.type === "agent_start_failed" ? ready.reason : "No coordinator reply");
        }
        expect(host.registry.agents.has(ready.agent_id)).toBe(false);
        const location = await locate(socket, ready.agent_id);
        expect(location).toMatchObject({ worker_id: "w0" });
        const identity = await requestHostIdentity(location.socket_path);
        expect(identity).toMatchObject({ role: "worker", worker_id: "w0" });
        expect(identity!.pid).not.toBe(process.pid);
        const row = (await listAgentsThroughHost(socket)).find((agent) => agent.id === ready.agent_id);
        expect(row?.session_path).toBeDefined();
        client = await attachAgent({ socketPath: socket, agentId: ready.agent_id });
        expect((await client.receive()).type).toBe("history");
        expect(await folderGrants(client)).toEqual([canonicalWork]);
        await request("add-folder", { project_id: created.id, folder: extra });
        expect(await folderGrants(client)).toEqual([canonicalWork, canonicalExtra]);
        await expect(request("remove-folder", { project_id: created.id, folder: join(home, "other") }))
            .rejects.toThrow("is not in project");
        expect(await folderGrants(client)).toEqual([canonicalWork, canonicalExtra]);
        await request("remove-folder", { project_id: created.id, folder: extra });
        expect(await folderGrants(client)).toEqual([canonicalWork]);
        await request("remove-folder", { project_id: created.id, folder: work });
        expect(await folderGrants(client)).toEqual([]);
        client.close();
        client = undefined;
        await host.close();
        host = undefined;
        expect((await SessionStore.open(row!.session_path)).permissionGrants()).toEqual([]);
    } finally {
        client?.close();
        try {
            await host?.close();
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    }
}, 30_000);
