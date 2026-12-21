import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { VERA_CONFIG_SCHEMA_VERSION } from "../../src/config.ts";
import { loadEffectiveVeraConfig } from "../../src/config/effective.ts";
import { attachAgent, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { createWorkerAdapter } from "../../src/host/worker/adapter.ts";
import { setPoolMembership } from "../../src/model/pool-file-store.ts";
import { defaultSessionDirectory, SessionStore } from "../../src/store/session-store.ts";
import { seedTestRelease } from "../support/seed-test-release.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("@core attached new and resumed sessions recover after whole-file repair", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-setup-repair-"));
    const home = join(root, "home");
    const configPath = join(home, "config.json");
    const previous = { HOME: process.env.HOME, VERA_HOME: process.env.VERA_HOME, VERA_POOL_FILE: process.env.VERA_POOL_FILE };
    const clients: AttachedAgentClient[] = [];
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    let clearedClient: AttachedAgentClient | undefined;
    const requests: { path: string; model: string }[] = [];
    const provider = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const path = new URL(request.url).pathname;
            if (request.method !== "POST") return new Response("not found", { status: 404 });
            const body = await request.json() as { model: string; messages?: readonly { role: string; content?: unknown }[] };
            if (!JSON.stringify(body.messages?.[0] ?? "").includes("Write a title for this conversation")) requests.push({ path, model: body.model });
            const base = { id: "crow-1", object: "chat.completion.chunk", created: 0, model: body.model };
            const chunks = [
                { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "The crow returns." }, finish_reason: null }] },
                { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
            ];
            return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });
    try {
        mkdirSync(home);
        seedTestRelease(root);
        process.env.HOME = root;
        process.env.VERA_HOME = home;
        process.env.VERA_POOL_FILE = join(home, "pool.json");
        mkdirSync(defaultSessionDirectory(home), { recursive: true });
        setPoolMembership(["stub/stub-model"], true, { path: join(home, "pool.json") });
        for (const id of ["saved-selected", "saved-default", "saved-cleared"]) {
            const store = await SessionStore.create(join(defaultSessionDirectory(home), `${id}.jsonl`), { sessionId: id, cwd: root });
            if (id === "saved-selected") await store.appendModelSettings({ provider: "stub", model: "stub-model" });
            if (id === "saved-cleared") await store.appendModelSettings({ model: "", selectionCleared: true });
        }
        const damaged = "{ invalid json\n";
        writeFileSync(configPath, damaged);
        const initial = loadEffectiveVeraConfig({ path: configPath })!;
        expect(initial.setupRequired).toBe(true);
        host = await startResidentHost({
            home, configPath, config: { ...initial.config, curated_models_url: "" }, inProcessWorker: true,
            startPageServer: async () => ({ url: "http://127.0.0.1:1/", pid: process.pid, port: 1, busyPort: undefined, close: async () => {} }),
            createAdapter: () => createWorkerAdapter({ config: initial.config, configPath, provider: initial.config.provider, repoRoot: root, sessionId: "setup-repair" }),
        });
        const created = await host.registry.create({ id: "new-session", title: "Crow", workspace: root });
        for (const id of ["saved-selected", "saved-default", created.id]) {
            const client = await attachAgent({ socketPath: host.server.socketPath, agentId: id });
            clients.push(client);
            await client.send({ type: "get_model_settings", requestId: `settings-${id}` });
            await client.send({ type: "get_permissions", requestId: `permissions-${id}` });
            const initialUpdates = new Set<string>();
            while (initialUpdates.size < 2) {
                const update = await client.receive(AbortSignal.timeout(10_000));
                if (update.type === "permissions" && update.requestId === `permissions-${id}`) {
                    expect(update.inspection?.userRules).toContainEqual({ name: "config_unavailable", when: {}, then: "deny" });
                    initialUpdates.add("permissions");
                }
                if (update.type !== "model_settings" || update.requestId !== `settings-${id}`) continue;
                expect(update.settings.pooled?.some((entry) => entry.provider === "stub" && entry.model === "stub-model")).toBe(true);
                if (id !== "saved-selected") {
                    expect(update.settings.model).toBe("");
                    expect(update.settings.selectionCleared).toBe(true);
                } else {
                    expect(update.settings.model).toBe("stub-model");
                    expect(update.settings.selectionCleared).not.toBe(true);
                }
                initialUpdates.add("settings");
            }
            await expect(client.send({ type: "prompt", content: "blocked" })).rejects.toThrow(/home config/i);
            expect(client.closed).toBe(false);
        }
        clearedClient = await attachAgent({ socketPath: host.server.socketPath, agentId: "saved-cleared" });
        expect(requests).toEqual([]);
        expect(readFileSync(configPath, "utf8")).toBe(damaged);
        const repaired = `${JSON.stringify({
            schema_version: VERA_CONFIG_SCHEMA_VERSION,
            provider: "stub",
            model: "stub-model",
            providers: { stub: { protocol: "openai-chat", base_url: `http://127.0.0.1:${provider.port}/v1`, credential: "none" } },
        })}\n`;
        writeFileSync(configPath, repaired);
        for (const [index, client] of clients.entries()) {
            for (let turn = 0; turn < 2; turn += 1) {
                let recoveredSettings = false;
                await client.send({ type: "prompt", content: `turn ${turn}` });
                while (true) {
                    const update = await client.receive(AbortSignal.timeout(10_000));
                    if (update.type === "model_settings") {
                        expect(update.settings).toMatchObject({ provider: "stub", model: "stub-model", selectionCleared: false });
                        recoveredSettings = true;
                    }
                    if (update.type === "turn_finished") {
                        expect(update.outcome).toBeUndefined();
                        break;
                    }
                }
                expect(client.closed).toBe(false);
                if (index > 0 && turn === 0) expect(recoveredSettings).toBe(true);
            }
            await client.send({ type: "get_model_settings", requestId: "after-repair" });
            await client.send({ type: "get_permissions", requestId: "permissions-after-repair" });
            const repairedUpdates = new Set<string>();
            while (repairedUpdates.size < 2) {
                const update = await client.receive(AbortSignal.timeout(10_000));
                if (update.type === "permissions" && update.requestId === "permissions-after-repair") {
                    expect(update.inspection?.userRules?.some((rule) => rule.name === "config_unavailable") ?? false).toBe(false);
                    repairedUpdates.add("permissions");
                }
                if (update.type !== "model_settings" || update.requestId !== "after-repair") continue;
                expect(update.settings.model).toBe("stub-model");
                expect(update.settings.provider).toBe("stub");
                expect(update.settings.selectionCleared).not.toBe(true);
                repairedUpdates.add("settings");
            }
        }
        await clearedClient.send({ type: "get_model_settings", requestId: "explicitly-cleared" });
        while (true) {
            const update = await clearedClient.receive(AbortSignal.timeout(10_000));
            if (update.type === "model_settings" && update.requestId === "explicitly-cleared") {
                expect(update.settings.model).toBe("");
                expect(update.settings.selectionCleared).toBe(true);
                break;
            }
        }
        expect(requests).toHaveLength(6);
        const damagedAgain = `{"schema_version":${VERA_CONFIG_SCHEMA_VERSION}}\n`;
        writeFileSync(configPath, damagedAgain);
        for (const client of clients) {
            await expect(client.send({ type: "prompt", content: "blocked again" })).rejects.toThrow(/home config/i);
            expect(client.closed).toBe(false);
        }
        expect(requests).toHaveLength(6);
        expect(readFileSync(configPath, "utf8")).toBe(damagedAgain);
        writeFileSync(configPath, repaired);
        for (const client of clients) {
            await client.send({ type: "prompt", content: "repaired again" });
            while (true) {
                const update = await client.receive(AbortSignal.timeout(10_000));
                if (update.type === "turn_finished") {
                    expect(update.outcome).toBeUndefined();
                    break;
                }
            }
            expect(client.closed).toBe(false);
        }
        expect(requests).toHaveLength(9);
        expect(requests.every((request) => request.path === "/v1/chat/completions" && request.model === "stub-model")).toBe(true);
    } finally {
        for (const client of clients) client.close();
        clearedClient?.close();
        await host?.close();
        provider.stop(true);
        for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        rmSync(root, { recursive: true, force: true });
    }
}, 30_000);
