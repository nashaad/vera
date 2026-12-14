import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import { createProviderSignInService } from "../../src/providers/provider-sign-in.ts";
import { providerCatalogCachePath, readProviderCatalogSnapshot, writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { connectedProviderCatalogs, modelsFromConnectedCatalogs } from "../../src/providers/catalog-state.ts";
import { findConfiguredProvider } from "../../src/providers/registry.ts";
import { selectOnboardingModel } from "../../src/providers/select-onboarding-model.ts";
import { loadOptionalVeraConfig, VERA_CONFIG_SCHEMA_VERSION } from "../../src/config.ts";
import { describeProviders, MAX_LISTED_ROWS } from "../../src/core-extensions/help/checks.ts";

const declaration = { protocol: "openai-chat" as const, credential: "api_key" as const, base_url: "https://example.invalid/v1" };

test("@core setup is required when Ollama answered but nothing was chosen", () => {
    withSetupHome(({ service, cacheDir }) => {
        answeredOllama(cacheDir);
        expect(service.list().find((provider) => provider.id === "ollama")).toMatchObject({ connected: true, catalog_connected: true, connected_by: "none" });
        expect(service.needsSetup()).toBe(true);
    });
});

interface SetupHome {
    readonly root: string;
    readonly service: ReturnType<typeof createProviderSignInService>;
    readonly auth: ReturnType<typeof createAuthStorage>;
    readonly cacheDir: string;
}

function withSetupHome(run: (home: SetupHome) => void): void {
    const root = mkdtempSync(join(tmpdir(), "vera-provider-setup-"));
    const cacheDir = join(root, "cache");
    const auth = createAuthStorage({ path: join(root, "auth.json") });
    const service = createProviderSignInService({
        env: {}, configPath: join(root, "config.json"), poolPath: join(root, "pool.json"), cacheDir, authStorage: auth,
    });
    try { run({ root, service, auth, cacheDir }); }
    finally { rmSync(root, { recursive: true, force: true }); }
}

function answeredOllama(cacheDir: string): void {
    writeProviderCatalogSnapshot({ schema_version: 2, provider: "ollama", models: [{ id: "crow", label: "Crow", levels: [] }] }, { cacheDir });
}

test("provider help does not claim an answered Ollama is disconnected", () => {
    withSetupHome(({ service, cacheDir }) => {
        answeredOllama(cacheDir);
        const ollama = service.list().find((provider) => provider.id === "ollama")!;
        const disconnected = { ...ollama, connected: false, catalog_connected: false };
        expect(describeProviders({ needsSetup: service.needsSetup(), providers: [ollama] })).toBe(`${ollama.name} (ollama): connected`);
        expect(describeProviders({ needsSetup: true, providers: [disconnected] })).toStartWith("No provider is connected yet.\n");
        expect(describeProviders({ needsSetup: true, providers: [...Array(MAX_LISTED_ROWS).fill(disconnected), ollama] })).not.toContain("No provider is connected yet.");
    });
});

test("setup assumes no kept models without a pool path", () => {
    withSetupHome(({ root, auth, cacheDir }) => {
        answeredOllama(cacheDir);
        writeFileSync(join(root, "pool.json"), JSON.stringify({ models: { "ollama/crow": { added: true } } }));
        const service = createProviderSignInService({ env: {}, configPath: join(root, "config.json"), cacheDir, authStorage: auth });
        expect(service.needsSetup()).toBe(true);
    });
});

test("setup without a pool path preserves other provider decisions", () => {
    withSetupHome(({ root, auth, cacheDir }) => {
        const service = createProviderSignInService({ env: {}, configPath: join(root, "config.json"), cacheDir, authStorage: auth });
        expect(service.needsSetup()).toBe(true);
        writeFileSync(join(root, "config.json"), JSON.stringify({ schema_version: 1, model: "crow", providers: {
            crow: { protocol: "openai-chat", credential: "none", base_url: "https://crow.example/v1" },
        } }));
        expect(service.needsSetup()).toBe(false);
        writeFileSync(join(root, "config.json"), JSON.stringify({ schema_version: 1, model: "crow", provider_endpoints: { ollama: "https://crow.example/v1" } }));
        expect(service.needsSetup()).toBe(false);
        writeFileSync(join(root, "config.json"), JSON.stringify({ schema_version: 1, model: "crow" }));
        auth.setCredential("openrouter", { type: "api_key", key: "test-key" });
        expect(service.needsSetup()).toBe(false);
    });
});

test("setup is satisfied when Ollama is the default", () => {
    withSetupHome(({ root, service, cacheDir }) => {
        answeredOllama(cacheDir);
        writeFileSync(join(root, "config.json"), JSON.stringify({ schema_version: 1, provider: "ollama", model: "crow" }));
        expect(service.needsSetup()).toBe(false);
    });
});

test("setup is satisfied by a kept Ollama model", () => {
    withSetupHome(({ root, service, cacheDir }) => {
        answeredOllama(cacheDir);
        writeFileSync(join(root, "pool.json"), JSON.stringify({ models: { "ollama/crow": { added: true } } }));
        expect(service.needsSetup()).toBe(false);
    });
});

test("setup ignores unkept and other providers' pool entries", () => {
    withSetupHome(({ root, service, cacheDir }) => {
        answeredOllama(cacheDir);
        writeFileSync(join(root, "pool.json"), JSON.stringify({ models: { "ollama/crow": { added: false }, "other/crow": { added: true } } }));
        expect(service.needsSetup()).toBe(true);
    });
});

test("setup ignores project pool choices", () => {
    withSetupHome(({ root, service, cacheDir }) => {
        answeredOllama(cacheDir);
        mkdirSync(join(root, "project", ".vera"), { recursive: true });
        writeFileSync(join(root, "project", ".vera", "pool.json"), JSON.stringify({ models: { "ollama/crow": { added: true } } }));
        expect(service.needsSetup()).toBe(true);
    });
});

test("setup sees pool choices made after the first check", () => {
    withSetupHome(({ root, service, cacheDir }) => {
        answeredOllama(cacheDir);
        expect(service.needsSetup()).toBe(true);
        writeFileSync(join(root, "pool.json"), JSON.stringify({ models: { "ollama/crow": { added: true } } }));
        expect(service.needsSetup()).toBe(false);
    });
});

test("setup is satisfied when the pool cannot be parsed", () => {
    withSetupHome(({ root, service, cacheDir }) => {
        answeredOllama(cacheDir);
        writeFileSync(join(root, "pool.json"), "{");
        expect(service.needsSetup()).toBe(false);
    });
});

test("setup is satisfied by a custom keyless provider", () => {
    withSetupHome(({ root, service }) => {
        writeFileSync(join(root, "config.json"), JSON.stringify({ schema_version: 1, model: "crow", providers: {
            crow: { protocol: "openai-chat", credential: "none", base_url: "https://crow.example/v1" },
        } }));
        expect(service.needsSetup()).toBe(false);
    });
});

test("setup is satisfied by an overridden Ollama endpoint", () => {
    withSetupHome(({ root, service }) => {
        writeFileSync(join(root, "config.json"), JSON.stringify({ schema_version: 1, model: "crow", provider_endpoints: { ollama: "https://crow.example/v1" } }));
        expect(service.needsSetup()).toBe(false);
    });
});

test("setup is satisfied by a provider with a key", () => {
    withSetupHome(({ service, auth }) => {
        auth.setCredential("openrouter", { type: "api_key", key: "test-key" });
        expect(service.needsSetup()).toBe(false);
    });
});

test("setup is required when no provider is connected", () => {
    withSetupHome(({ service }) => {
        expect(service.needsSetup()).toBe(true);
    });
});

test("sign-in refuses empty keys, bad endpoints and unknown providers", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-provider-service-"));
    const service = createProviderSignInService({ env: {}, configPath: join(root, "config.json"), cacheDir: join(root, "cache"), authStorage: createAuthStorage({ path: join(root, "auth.json") }) });
    try {
        expect(service.list().find((provider) => provider.id === "openrouter")).toMatchObject({ protocol: "openai-chat", methods: ["key"] });
        await expect(service.save({ id: "unknown", declaration, apiKey: "fake", custom: false })).rejects.toThrow("Unknown provider");
        await expect(service.save({ id: "unknown", declaration, apiKey: " ", custom: true })).rejects.toThrow("Missing API key");
        await expect(service.save({ id: "unknown", declaration: { ...declaration, base_url: "file:///tmp" }, apiKey: "fake", custom: true })).rejects.toThrow("HTTP or HTTPS");
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("@core damaged setup keeps each key and catalog with its endpoint until verified save", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-provider-candidate-"));
    const configPath = join(root, "config.json");
    const cacheDir = join(root, "cache");
    const authPath = join(root, "auth.json");
    const auth = createAuthStorage({ path: authPath });
    const requests: { url: string; authorization: string | null }[] = [];
    const mockFetch = (async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        requests.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization") });
        return Response.json({ data: [{ id: "crow-0", supported_parameters: ["tools"] }] });
    }) as typeof fetch;
    const service = createProviderSignInService({ env: {}, configPath, cacheDir, authStorage: auth, fetch: mockFetch });
    const restoredEndpoint = findConfiguredProvider("openrouter", undefined)!.baseUrl;
    const input = { id: "openrouter", editing: "openrouter", custom: false, apiKey: "candidate-key", declaration };
    try {
        writeFileSync(configPath, "{ invalid");
        auth.setCredential("openrouter", { type: "api_key", key: "old-key" });
        writeProviderCatalogSnapshot({ schema_version: 2, provider: "openrouter", endpoint: "https://old.invalid/v1/models", models: [{ id: "old", label: "old", levels: [] }] }, { cacheDir });
        const oldAuth = readFileSync(authPath);
        const catalogPath = providerCatalogCachePath("openrouter", cacheDir);
        const oldCatalog = readFileSync(catalogPath);
        await service.save(input);
        expect(service.setupConfig()?.provider_endpoints?.openrouter).toBe(declaration.base_url);
        expect(service.setupAuthStorage().getCredential("openrouter")).toEqual({ type: "api_key", key: "candidate-key" });
        expect(readFileSync(authPath)).toEqual(oldAuth);
        expect(readFileSync(catalogPath)).toEqual(oldCatalog);
        await service.save({ ...input, apiKey: "restored-key", restore: true });
        const draft = service.setupDraft()!;
        const config = service.setupConfig()!;
        expect(config.provider_endpoints?.openrouter).toBeUndefined();
        expect(draft.catalog.endpoint).toBe(`${restoredEndpoint}/models`);
        expect(requests).toEqual([
            { url: `${declaration.base_url}/models`, authorization: "Bearer candidate-key" },
            { url: `${restoredEndpoint}/models`, authorization: "Bearer restored-key" },
        ]);
        const catalogOptions = { authStorage: service.setupAuthStorage(), cacheDir, snapshot: draft.catalog, env: {} };
        expect(connectedProviderCatalogs(config, catalogOptions).some((entry) => entry.id === "openrouter")).toBe(true);
        expect(modelsFromConnectedCatalogs(config, [], catalogOptions).some((model) => model.provider === "openrouter" && model.model === "crow-0")).toBe(true);
        expect(readFileSync(authPath)).toEqual(oldAuth);
        expect(readFileSync(catalogPath)).toEqual(oldCatalog);
        const select = () => selectOnboardingModel({
            provider: "openrouter", model: "crow-0", configPath, poolPath: join(root, "pool.json"),
            verify: async () => ({ provider: "openrouter", model: "crow-0", status: "passed" }),
            commitSetupConfig: (replace) => service.commitSetupConfig(draft, replace),
            onSetupSaved: () => service.publishSetupDraft(draft),
        });
        const setCredential = auth.setCredential;
        auth.setCredential = () => { throw new Error("credential store unavailable"); };
        try {
            await expect(select()).rejects.toThrow("credential store unavailable");
            expect(readFileSync(configPath, "utf8")).toBe("{ invalid");
            expect(readFileSync(authPath)).toEqual(oldAuth);
            expect(readFileSync(catalogPath)).toEqual(oldCatalog);
        } finally {
            auth.setCredential = setCredential;
        }
        expect(() => service.commitSetupConfig(draft, () => { throw new Error("replacement failed"); })).toThrow("replacement failed");
        expect(auth.getCredential("openrouter")).toEqual({ type: "api_key", key: "old-key" });
        await select();
        expect(loadOptionalVeraConfig({ path: configPath })).toMatchObject({ provider: "openrouter", model: "crow-0" });
        expect(loadOptionalVeraConfig({ path: configPath })?.provider_endpoints?.openrouter).toBeUndefined();
        expect(auth.getCredential("openrouter")).toEqual({ type: "api_key", key: "restored-key" });
        expect(readProviderCatalogSnapshot("openrouter", { cacheDir }).endpoint).toBe(`${restoredEndpoint}/models`);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("@core external repair during candidate discovery preserves the live stores", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-provider-discovery-race-"));
    const configPath = join(root, "config.json");
    const cacheDir = join(root, "cache");
    const authPath = join(root, "auth.json");
    const auth = createAuthStorage({ path: authPath });
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const mockFetch = Object.assign(async () => {
        entered();
        await gate;
        return Response.json({ data: [{ id: "crow-0", supported_parameters: ["tools"] }] });
    }, { preconnect: fetch.preconnect });
    const service = createProviderSignInService({ env: {}, configPath, cacheDir, authStorage: auth, fetch: mockFetch });
    const repaired = JSON.stringify({ schema_version: VERA_CONFIG_SCHEMA_VERSION, provider: "openrouter", model: "old" });
    try {
        writeFileSync(configPath, "{ invalid");
        auth.setCredential("openrouter", { type: "api_key", key: "old-key" });
        writeProviderCatalogSnapshot({ schema_version: 2, provider: "openrouter", endpoint: "https://old.invalid/v1/models", models: [{ id: "old", label: "old", levels: [] }] }, { cacheDir });
        const oldAuth = readFileSync(authPath);
        const catalogPath = providerCatalogCachePath("openrouter", cacheDir);
        const oldCatalog = readFileSync(catalogPath);
        const pending = service.save({ id: "openrouter", editing: "openrouter", custom: false, apiKey: "candidate-key", declaration });
        await started;
        writeFileSync(configPath, repaired);
        release();
        await expect(pending).rejects.toThrow("changed during setup");
        expect(readFileSync(configPath, "utf8")).toBe(repaired);
        expect(readFileSync(authPath)).toEqual(oldAuth);
        expect(readFileSync(catalogPath)).toEqual(oldCatalog);
        expect(service.setupDraft()).toBeUndefined();
    } finally { release?.(); rmSync(root, { recursive: true, force: true }); }
});

test("provider refusal never returns the submitted key", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-provider-secret-"));
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ message: "rejected fake-secret-value" }, { status: 401 }) });
    const service = createProviderSignInService({ env: {}, configPath: join(root, "config.json"), cacheDir: join(root, "cache"), authStorage: createAuthStorage({ path: join(root, "auth.json") }) });
    try {
        const reason = await service.save({ id: "gateway", custom: true, apiKey: "fake-secret-value", declaration: { ...declaration, base_url: `http://127.0.0.1:${server.port}/v1` } }).then(() => "", (error: Error) => error.message);
        expect(reason).toContain("[redacted]");
        expect(reason).not.toContain("fake-secret-value");
        expect(JSON.stringify(service.list())).not.toContain("fake-secret-value");
    } finally { server.stop(true); rmSync(root, { recursive: true, force: true }); }
});
