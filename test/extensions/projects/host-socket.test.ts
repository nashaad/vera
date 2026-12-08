import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requestExtensionThroughHost } from "../../../src/host/extension-request-client.ts";
import { startResidentHost } from "../../../src/host/runtime.ts";
import type { JsonValue } from "../../../src/sdk/json.ts";
import { socketAndLoopbackTest } from "../../support/socket-probe.ts";

const DESCRIPTION_TEMPLATE = "## Goals\n\n## Scope\n\n## Budget\n\n## Decisions\n";
const TEMPLATE_VERSION = createHash("sha256").update(DESCRIPTION_TEMPLATE, "utf8").digest("hex");

function hash(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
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
        expect(await request("get", { id: created.id })).toMatchObject({
            id: created.id,
            title: "Crow chart",
            ask: "Find where the shiny buttons went.",
            sessions: [],
            values: {},
        });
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
