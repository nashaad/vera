import { expect } from "bun:test";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    loadVeraConfig,
    updateVeraConfigDefaults,
} from "../../src/config.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { isCatalogRefreshRefusal, type CatalogRefreshRefusal } from "../../src/host/catalog-refresh-refusal.ts";
import type { ModelTurnSettings } from "../../src/engine/model-settings.ts";
import { refreshCatalogThroughHost } from "../../src/host/model-settings-client.ts";
import { connectHost } from "../../src/host/connection.ts";
import { selectProviderModelThroughHost } from "../../src/host/provider-sign-in-client.ts";
import { readProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { emptyUsage, type ModelAdapter } from "../../src/model/types.ts";
import type { AuthStorage } from "../../src/providers/auth-storage.ts";
import { socketAndLoopbackTest, socketTest } from "../support/socket-probe.ts";

const adapter: ModelAdapter = {
    stream() {
        const stream = new ModelEventStream();
        stream.push({ type: "start" });
        stream.push({
            type: "done",
            message: {
                role: "assistant",
                content: [{ type: "text", text: "done" }],
                source: {
                    provider: "openrouter",
                    api: "openai-chat-completions",
                    model: "one/model",
                },
                usage: emptyUsage(),
                stopReason: "stop",
            },
        });
        return stream;
    },
};

function settingsOf(result: ModelTurnSettings | CatalogRefreshRefusal | undefined): ModelTurnSettings {
    if (result === undefined || isCatalogRefreshRefusal(result)) {
        throw new Error(`refresh refused: ${result?.reason ?? "no result"}`);
    }
    return result;
}

socketAndLoopbackTest(
    "a declared credentialless provider refreshes without spending a stale key",
    async () => {
        const root = await realpath(
            await mkdtemp(join(tmpdir(), "vera-custom-refresh-")),
        );
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;

        let listed: string | undefined = "first-model";
        const authorization: Array<string | null> = [];
        const server = Bun.serve({
            port: 0,
            fetch(request) {
                authorization.push(request.headers.get("authorization"));
                return Response.json({
                    data: listed === undefined ? [] : [{ id: listed }],
                });
            },
        });
        const authStorage = {
            getCredential: (provider: string) => provider === "local-gateway"
                ? {
                    type: "api_key" as const,
                    key: "stored-key-that-must-not-be-sent",
                }
                : undefined,
            setCredential: () => {},
            deleteCredential: () => {},
        } satisfies AuthStorage;
        const configPath = join(root, "config.json");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1,
            provider: "openai-codex",
            model: "gpt-5.6-sol",
            approval_mode: "ask",
            model_prices_url: "",
            providers: {
                "local-gateway": {
                    protocol: "openai-chat",
                    base_url: `http://localhost:${server.port}/v1`,
                    credential: "none",
                },
            },
        }));

        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }),
            createAdapter: () => adapter,
            authStorage,
            socketPath: join(root, "host.sock"),
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
            eventLogDirectory: join(root, "logs"),
        });

        try {
            const agent = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "agent.jsonl"),
            });

            listed = "second-model";
            const refreshed = settingsOf(await host.registry.refreshCatalog(
                agent.id,
                "local-gateway",
            ));
            expect(refreshed?.availableModels).toContainEqual(expect.objectContaining({
                provider: "local-gateway",
                model: "second-model",
                refreshable: true,
            }));
            expect(refreshed?.refreshableProviders).toContain("local-gateway");

            listed = undefined;
            const emptied = settingsOf(await host.registry.refreshCatalog(
                agent.id,
                "local-gateway",
            ));
            expect(emptied?.availableModels?.some(
                (model) => model.provider === "local-gateway",
            )).toBe(false);
            expect(emptied?.refreshableProviders).toContain("local-gateway");
            expect(authorization).toEqual([null, null]);
        } finally {
            await host.close();
            server.stop(true);
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    },
    15_000,
);

socketAndLoopbackTest(
    "a real host asks the provider again only when a refresh is requested",
    async () => {
        const root = await realpath(
            await mkdtemp(join(tmpdir(), "vera-catalog-refresh-")),
        );
        const previousHome = process.env.VERA_HOME;
        const previousKey = process.env.OPENROUTER_API_KEY;
        process.env.VERA_HOME = root;
        process.env.OPENROUTER_API_KEY = "test-key";

        let requests = 0;
        let failing = false;
        let listed = "first/model";
        const server = Bun.serve({
            port: 0,
            fetch() {
                requests += 1;
                if (failing) {
                    return new Response("nope", { status: 500 });
                }
                return Response.json({
                    data: [{
                        id: listed,
                        name: listed,
                        supported_parameters: ["tools", "reasoning"],
                        reasoning: {
                            supported_efforts: ["low", "high", "max"],
                        },
                    }],
                });
            },
        });

        const configPath = join(root, "config.json");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1,
            provider: "openrouter",
            model: "first/model",
            approval_mode: "ask",
            model_prices_url: "",
            provider_endpoints: {
                openrouter: `http://localhost:${server.port}/api/v1`,
            },
        }));

        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }),
            createAdapter: () => adapter,
            socketPath: join(root, "host.sock"),
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
            eventLogDirectory: join(root, "logs"),
        });

        try {
            const agent = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "agent.jsonl"),
            });
            const beforeRefresh = requests;

            listed = "second/model";
            const settings = settingsOf(await host.registry.refreshCatalog(
                agent.id,
                "openrouter",
            ));
            expect(requests).toBe(beforeRefresh + 1);
            const fetched = settings?.availableModels?.find(
                (model) => model.model === "second/model",
            );
            expect(fetched).toBeDefined();
            // The announced vocabulary survives the round trip rather than
            // being flattened to the three OpenRouter documents.
            expect(fetched?.levels).toMatchObject([
                { id: "max" },
                { id: "high" },
                { id: "low" },
            ]);

            // A provider whose list is not fetched costs no request.
            expect(await host.registry.refreshCatalog(agent.id, "openai-codex"))
                .toEqual({ reason: "The provider is not signed in." });
            expect(requests).toBe(beforeRefresh + 1);

            // A provider that cannot answer is a refusal, not a refresh.
            // Discovery still hands back the snapshot it remembers, so
            // without this the user is told their list is current when
            // nothing was fetched.
            failing = true;
            expect(await host.registry.refreshCatalog(agent.id, "openrouter"))
                .toEqual({ reason: "Catalog request returned HTTP 500: nope." });
            expect(requests).toBe(beforeRefresh + 2);

            // And the remembered list is still there afterwards.
            failing = false;
            listed = "third/model";
            const after = settingsOf(await host.registry.refreshCatalog(
                agent.id,
                "openrouter",
            ));
            expect(after?.availableModels?.map((model) => model.model))
                .toContain("third/model");
        } finally {
            await host.close();
            server.stop(true);
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
            else process.env.OPENROUTER_API_KEY = previousKey;
            await rm(root, { recursive: true, force: true });
        }
    },
    15_000,
);

socketAndLoopbackTest(
    "a resident host refresh removes an oMLX model that disappeared",
    async () => {
        const root = await realpath(
            await mkdtemp(join(tmpdir(), "vera-omlx-refresh-")),
        );
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;

        let listed = true;
        let requests = 0;
        const server = createServer((request, response) => {
            requests += 1;
            if (request.url !== "/v1/models") {
                response.writeHead(404);
                response.end("not found");
                return;
            }
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({
                data: listed ? [{ id: "deleted-model" }] : [],
            }));
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });
        const address = server.address();
        if (address === null || typeof address === "string") {
            throw new Error("refresh test server did not expose a port");
        }

        const configPath = join(root, "config.json");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1,
            provider: "omlx",
            model: "configured-model",
            approval_mode: "ask",
            model_prices_url: "",
            provider_endpoints: {
                omlx: `http://127.0.0.1:${address.port}/v1`,
            },
        }));

        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }),
            socketPath: join(root, "host.sock"),
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
            eventLogDirectory: join(root, "logs"),
        });

        try {
            const agent = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "agent.jsonl"),
            });
            expect(requests).toBe(1);
            listed = false;
            const refreshed = settingsOf(await host.registry.refreshCatalog(agent.id, "omlx"));
            expect(requests).toBe(2);
            expect(refreshed?.availableModels?.map((model) => model.model)).not.toContain(
                "deleted-model",
            );
            expect(refreshed?.availableModels?.map((model) => model.model)).toContain(
                "configured-model",
            );
        } finally {
            await host.close();
            await new Promise<void>((resolve, reject) => {
                server.close((error) => error === undefined ? resolve() : reject(error));
            });
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    },
    15_000,
);

socketAndLoopbackTest(
    "editing a custom provider endpoint refreshes the new URL, not the old one",
    async () => {
        const root = await realpath(
            await mkdtemp(join(tmpdir(), "vera-moved-refresh-")),
        );
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;

        const oldHits: string[] = [];
        const newHits: string[] = [];
        const oldServer = Bun.serve({
            port: 0,
            fetch(request) {
                oldHits.push(new URL(request.url).pathname);
                return Response.json({
                    data: [{ id: "qwen3-1.7b" }],
                });
            },
        });
        const newServer = Bun.serve({
            port: 0,
            fetch(request) {
                newHits.push(new URL(request.url).pathname);
                return Response.json({
                    data: [{ id: "qwen35-9b-provisional" }],
                });
            },
        });
        const configPath = join(root, "config.json");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1,
            provider: "openai-codex",
            model: "gpt-5.6-sol",
            approval_mode: "ask",
            model_prices_url: "",
            providers: {
                "test-gateway": {
                    protocol: "openai-chat",
                    base_url: `http://127.0.0.1:${oldServer.port}/v1`,
                    credential: "none",
                },
            },
        }));

        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }),
            createAdapter: () => adapter,
            socketPath: join(root, "host.sock"),
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
            eventLogDirectory: join(root, "logs"),
        });

        try {
            const agent = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "agent.jsonl"),
            });
            const first = settingsOf(await host.registry.refreshCatalog(agent.id, "test-gateway"));
            expect(first?.availableModels).toContainEqual(expect.objectContaining({
                provider: "test-gateway",
                model: "qwen3-1.7b",
            }));
            expect(oldHits).toEqual(["/v1/models"]);
            expect(newHits).toEqual([]);
            const cachedBefore = readProviderCatalogSnapshot("test-gateway");
            expect(cachedBefore.models.map((model) => model.id))
                .toEqual(["qwen3-1.7b"]);

            updateVeraConfigDefaults({
                custom_provider: {
                    id: "test-gateway",
                    declaration: {
                        protocol: "openai-chat",
                        base_url: `http://127.0.0.1:${newServer.port}/v1`,
                        credential: "none",
                    },
                },
            }, { path: configPath });

            const moved = settingsOf(await host.registry.refreshCatalog(agent.id, "test-gateway"));
            expect(moved?.availableModels).toContainEqual(expect.objectContaining({
                provider: "test-gateway",
                model: "qwen35-9b-provisional",
            }));
            expect(
                moved?.availableModels?.some((model) =>
                    model.provider === "test-gateway" && model.model === "qwen3-1.7b"
                ),
            ).toBe(false);
            expect(oldHits).toEqual(["/v1/models"]);
            expect(newHits).toEqual(["/v1/models"]);
            expect(readProviderCatalogSnapshot("test-gateway").models.map((model) => model.id))
                .toEqual(["qwen35-9b-provisional"]);
            expect(readProviderCatalogSnapshot("test-gateway").fetched_at)
                .not.toBe(cachedBefore.fetched_at);
        } finally {
            await host.close();
            oldServer.stop(true);
            newServer.stop(true);
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    },
    15_000,
);

socketAndLoopbackTest(
    "home refreshes a moved custom provider without a session",
    async () => {
        const root = await realpath(
            await mkdtemp(join(tmpdir(), "vera-home-moved-refresh-")),
        );
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;

        const oldHits: string[] = [];
        const newHits: string[] = [];
        const oldServer = Bun.serve({
            port: 0,
            fetch() {
                oldHits.push("hit");
                return Response.json({ data: [{ id: "qwen3-1.7b" }] });
            },
        });
        const newServer = Bun.serve({
            port: 0,
            fetch() {
                newHits.push("hit");
                return Response.json({
                    data: [{ id: "qwen35-9b-provisional" }],
                });
            },
        });
        const configPath = join(root, "config.json");
        const socketPath = join(root, "host.sock");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1,
            provider: "openai-codex",
            model: "gpt-5.6-sol",
            approval_mode: "ask",
            model_prices_url: "",
            providers: {
                "test-gateway": {
                    protocol: "openai-chat",
                    base_url: `http://127.0.0.1:${oldServer.port}/v1`,
                    credential: "none",
                },
            },
        }));

        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }),
            createAdapter: () => adapter,
            socketPath,
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
            eventLogDirectory: join(root, "logs"),
        });

        try {
            const first = await refreshCatalogThroughHost(socketPath, "test-gateway", root);
            expect(first?.availableModels).toContainEqual(expect.objectContaining({
                provider: "test-gateway",
                model: "qwen3-1.7b",
            }));
            expect(oldHits).toHaveLength(1);
            expect(newHits).toHaveLength(0);

            updateVeraConfigDefaults({
                custom_provider: {
                    id: "test-gateway",
                    declaration: {
                        protocol: "openai-chat",
                        base_url: `http://127.0.0.1:${newServer.port}/v1`,
                        credential: "none",
                    },
                },
            }, { path: configPath });

            const moved = await refreshCatalogThroughHost(socketPath, "test-gateway", root);
            expect(moved?.availableModels).toContainEqual(expect.objectContaining({
                provider: "test-gateway",
                model: "qwen35-9b-provisional",
            }));
            expect(oldHits).toHaveLength(1);
            expect(newHits).toHaveLength(1);
        } finally {
            await host.close();
            oldServer.stop(true);
            newServer.stop(true);
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    },
    15_000,
);

socketAndLoopbackTest(
    "forgetting a provider clears the live reply and the persisted selection",
    async () => {
        const { forgetProviderThroughHost } = await import("../../src/host/provider-forget-client.ts");
        const { modelSelectionCleared } = await import("../../src/host/model-catalog-settings.ts");
        const { SessionStore } = await import("../../src/store/session-store.ts");
        const root = await realpath(await mkdtemp(join(tmpdir(), "vera-forget-flow-")));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;
        let hasKey = true;
        const authStorage: AuthStorage = {
            getCredential: (id) => id === "test-gateway" && hasKey ? { type: "api_key", key: "fixture" } : undefined,
            setCredential() { hasKey = true; }, deleteCredential() { hasKey = false; },
        };
        const server = Bun.serve({ port: 0, fetch: () => Response.json({ data: [{ id: "alpha" }] }) });
        const configPath = join(root, "config.json");
        const sessionPath = join(root, "sessions", "agent.jsonl");
        const socketPath = join(root, "host.sock");
        await writeFile(configPath, JSON.stringify({ schema_version: 1, provider: "test-gateway", model: "alpha", approval_mode: "ask", model_prices_url: "",
            providers: { "test-gateway": { protocol: "openai-chat", base_url: `http://127.0.0.1:${server.port}/v1`, credential: "api_key" } },
            model_assignments: { compaction: { models: [{ provider: "test-gateway", model: "alpha" }] } },
        }));
        await writeFile(join(root, "pool.json"), JSON.stringify({ models: { "test-gateway/alpha": { added: true, learned: { probe: { ok: true, seen: "2026-09-06" } } } } }));
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const slowAdapter: ModelAdapter = { stream(request) {
            started.resolve();
            const stream = adapter.stream(request);
            return { async *[Symbol.asyncIterator]() { await release.promise; yield* stream; }, result: () => stream.result() };
        } };
        const host = await startResidentHost({ config: loadVeraConfig({ path: configPath }), createAdapter: () => slowAdapter,
            authStorage, socketPath, lockPath: join(root, "host.json"), sessionDirectory: join(root, "sessions"), eventLogDirectory: join(root, "logs") });
        try {
            const agent = await host.registry.create({ workspace: root, sessionPath });
            const attachment = agent.attach();
            try {
                const { operateModelsThroughHost } = await import("../../src/host/model-operation-client.ts");
                const { readUserPoolFile } = await import("../../src/model/pool-file-store.ts");
                const outcomes: string[] = [];
                const verification = operateModelsThroughHost(socketPath, { operation: "verify",
                    models: [{ provider: "test-gateway", model: "alpha" }] }, (row) => outcomes.push(row.reason ?? row.status), root);
                await started.promise;
                const settings = await forgetProviderThroughHost(socketPath, "test-gateway", root);
                release.resolve();
                await verification;
                expect(outcomes).toEqual(["Provider connection changed; verification discarded."]);
                expect(readUserPoolFile().models["test-gateway/alpha"]).toBeUndefined();
                expect(settings?.pooled?.some((model) => model.provider === "test-gateway")).toBe(false);
                expect(loadVeraConfig({ path: configPath }).model_assignments?.compaction).toBeUndefined();
                attachment.send({ type: "get_model_settings", requestId: "after-forget" });
                while (true) {
                    const update = await attachment.receive(AbortSignal.timeout(3_000));
                    if (update.type === "model_settings" && update.requestId === "after-forget") {
                        expect(modelSelectionCleared(update.settings)).toBe(true);
                        break;
                    }
                }
                expect(modelSelectionCleared((await SessionStore.open(sessionPath)).modelSettings())).toBe(true);
                updateVeraConfigDefaults({ custom_provider: { id: "test-gateway", declaration: {
                    protocol: "openai-chat", base_url: `http://127.0.0.1:${server.port}/v1`, credential: "api_key",
                } } });
                authStorage.setCredential("test-gateway", { type: "api_key", key: "fixture" });
                const effortOnly = await host.registry.applySessionModelSettings(agent.id, { reasoningEffort: null });
                expect(effortOnly).toBeDefined();
                expect(modelSelectionCleared(effortOnly?.settings)).toBe(true);
                expect(modelSelectionCleared((await SessionStore.open(sessionPath)).modelSettings())).toBe(true);
                const selected = await host.registry.applySessionModelSettings(agent.id, { provider: "test-gateway", model: "alpha" });
                expect(selected).toBeDefined();
                expect(modelSelectionCleared(selected?.settings)).toBe(false);

            } finally { attachment.detach(); }
        } finally {
            release.resolve();
            await host.close(); server.stop(true);
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    }, 15_000,
);

socketTest(
    "a Codex credential that arrives after startup brings its models in on a refresh",
    async () => {
        const root = await realpath(
            await mkdtemp(join(tmpdir(), "vera-codex-refresh-")),
        );
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;
        const fixture = await readFile(fileURLToPath(
            new URL("../fixtures/codex-models-cache.json", import.meta.url),
        ), "utf8");
        const asked: string[] = [];
        const catalogFetch = (async (input: string | URL | Request) => {
            asked.push(String(input));
            return new Response(fixture, { headers: { "Content-Type": "application/json" } });
        }) as typeof globalThis.fetch;

        let token: string | undefined;
        const authStorage = {
            getCredential: (provider: string) =>
                provider === "openai-codex" && token !== undefined
                    ? { type: "oauth" as const, token }
                    : undefined,
            setCredential: () => {},
            deleteCredential: () => {},
        } satisfies AuthStorage;
        const configPath = join(root, "config.json");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1,
            provider: "openrouter",
            model: "one/model",
            approval_mode: "ask",
            model_prices_url: "",
        }));

        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }),
            createAdapter: () => adapter,
            authStorage,
            catalogFetch,
            socketPath: join(root, "host.sock"),
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
            eventLogDirectory: join(root, "logs"),
        });

        try {
            const agent = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "agent.jsonl"),
            });
            const before = await host.registry.readHostModelSettings(root);
            expect(before?.availableModels?.some(
                (model) => model.provider === "openai-codex",
            )).toBe(false);
            expect(before?.refreshableProviders).not.toContain("openai-codex");

            token = JSON.stringify({
                schema_version: 1,
                access_token: "signed-in-just-now",
                refresh_token: "refresh-1",
                expires_at: Date.now() + 3_600_000,
            });
            const refreshed = settingsOf(await host.registry.refreshCatalog(
                agent.id,
                "openai-codex",
            ));
            expect(asked.some((url) => url.includes("/backend-api/codex/models?client_version="))).toBe(true);
            expect(refreshed?.availableModels).toContainEqual(
                expect.objectContaining({
                    provider: "openai-codex",
                    model: "gpt-5.6-sol",
                }),
            );
            const after = await host.registry.readHostModelSettings(root);
            expect(after?.refreshableProviders).toContain("openai-codex");
        } finally {
            await host.close();
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    },
    15_000,
);

socketAndLoopbackTest(
    "a refused catalog refresh replies with its reason and never the key",
    async () => {
        const root = await realpath(
            await mkdtemp(join(tmpdir(), "vera-refresh-reason-")),
        );
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;

        const secret = "sk-ant-test-secret-9f3c";
        const server = Bun.serve({
            port: 0,
            fetch() {
                return Response.json({
                    type: "error",
                    error: {
                        type: "authentication_error",
                        message: "invalid x-api-key",
                    },
                }, { status: 401 });
            },
        });
        const authStorage = {
            getCredential: (provider: string) => provider === "test-anthropic"
                ? { type: "api_key" as const, key: secret }
                : undefined,
            setCredential: () => {},
            deleteCredential: () => {},
        } satisfies AuthStorage;
        const configPath = join(root, "config.json");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1,
            provider: "openai-codex",
            model: "gpt-5.6-sol",
            approval_mode: "ask",
            model_prices_url: "",
            providers: {
                "test-anthropic": {
                    protocol: "anthropic-messages",
                    base_url: `http://localhost:${server.port}/v1`,
                    credential: "api_key",
                },
            },
        }));
        const socketPath = join(root, "host.sock");
        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }),
            createAdapter: () => adapter,
            authStorage,
            socketPath,
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
            eventLogDirectory: join(root, "logs"),
        });

        try {
            const connection = await connectHost({ socketPath });
            try {
                await connection.send({ type: "catalog_refresh", provider: "test-anthropic" });
                const reply = await connection.receiveWithin(10_000, "no reply");
                expect(reply).toEqual({
                    type: "catalog_refresh_failed",
                    provider: "test-anthropic",
                    reason: "Catalog request returned HTTP 401: invalid x-api-key.",
                });
                expect(JSON.stringify(reply)).not.toContain(secret);
            } finally {
                connection.close();
            }
        } finally {
            await host.close();
            server.stop(true);
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    },
    15_000,
);

socketAndLoopbackTest(
    "a custom openai-chat provider that now answers 401 refuses with a reason that omits the key",
    async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), "vera-401-flow-")));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;
        const key = "sk-uat-SECRET-123456";
        let listing = true;
        const server = Bun.serve({
            port: 0,
            fetch: () => listing
                ? Response.json({ data: [{ id: "alpha" }, { id: "beta" }] })
                : new Response(`bad key ${key}`, { status: 401 }),
        });
        const authStorage: AuthStorage = {
            getCredential: (id) => id === "uat-flip" ? { type: "api_key", key } : undefined,
            setCredential() {}, deleteCredential() {},
        };
        const configPath = join(root, "config.json");
        const socketPath = join(root, "host.sock");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1, provider: "openai-codex", model: "gpt-5.6-sol", approval_mode: "ask", model_prices_url: "",
            providers: { "uat-flip": { protocol: "openai-chat", base_url: `http://127.0.0.1:${server.port}/v1`, credential: "api_key" } },
        }));
        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }), createAdapter: () => adapter, authStorage, socketPath,
            lockPath: join(root, "host.json"), sessionDirectory: join(root, "sessions"), eventLogDirectory: join(root, "logs"),
        });
        try {
            const first = await refreshCatalogThroughHost(socketPath, "uat-flip", root);
            expect(first?.availableModels?.filter((m) => m.provider === "uat-flip")).toHaveLength(2);
            listing = false;
            const connection = await connectHost({ socketPath });
            await connection.send({ type: "catalog_refresh", provider: "uat-flip", workspace: root });
            const reply = await connection.receiveWithin(10_000, "no reply") as { type: string; reason?: string };
            expect(reply.type).toBe("catalog_refresh_failed");
            expect(reply.reason).toBe("The provider rejected the credentials.");
            expect(JSON.stringify(reply)).not.toContain(key);
        } finally {
            await host.close(); server.stop(true);
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    },
    15_000,
);

socketAndLoopbackTest(
    "choosing a listed model outside setup makes it the default without a model request",
    async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), "vera-select-flow-")));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = root;
        let chatRequests = 0;
        const server = Bun.serve({
            port: 0,
            fetch: (request) => {
                if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "alpha" }, { id: "beta" }] });
                chatRequests += 1;
                return new Response("unexpected", { status: 500 });
            },
        });
        let adapters = 0;
        const authStorage: AuthStorage = {
            getCredential: (id) => id === "uat-pick" ? { type: "api_key", key: "sk-uat-pick-123456" } : undefined,
            setCredential() {}, deleteCredential() {},
        };
        const configPath = join(root, "config.json");
        const socketPath = join(root, "host.sock");
        await writeFile(configPath, JSON.stringify({
            schema_version: 1, provider: "openai-codex", model: "gpt-5.6-sol", approval_mode: "ask", model_prices_url: "",
            providers: { "uat-pick": { protocol: "openai-chat", base_url: `http://127.0.0.1:${server.port}/v1`, credential: "api_key" } },
        }));
        const host = await startResidentHost({
            config: loadVeraConfig({ path: configPath }), createAdapter: () => { adapters += 1; return adapter; }, authStorage, socketPath,
            lockPath: join(root, "host.json"), sessionDirectory: join(root, "sessions"), eventLogDirectory: join(root, "logs"),
        });
        try {
            await refreshCatalogThroughHost(socketPath, "uat-pick", root);
            await expect(selectProviderModelThroughHost(socketPath, "uat-pick", "gamma")).rejects.toThrow("Model not discovered");
            await selectProviderModelThroughHost(socketPath, "uat-pick", "alpha");
            const saved = JSON.parse(await readFile(configPath, "utf8")) as { provider: string; model: string };
            expect([saved.provider, saved.model]).toEqual(["uat-pick", "alpha"]);
            expect(chatRequests).toBe(0);
            expect(adapters).toBe(0);
        } finally {
            await host.close(); server.stop(true);
            if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
            else process.env.VERA_HOME = previousHome;
            await rm(root, { recursive: true, force: true });
        }
    },
    15_000,
);
