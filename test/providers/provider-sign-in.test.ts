import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import { createProviderSignInService } from "../../src/providers/provider-sign-in.ts";
import { providerCatalogCachePath, readProviderCatalogSnapshot, writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { connectedProviderCatalogs, modelsFromConnectedCatalogs } from "../../src/providers/catalog-state.ts";
import { findConfiguredProvider } from "../../src/providers/registry.ts";
import { selectOnboardingModel } from "../../src/providers/select-onboarding-model.ts";
import { loadOptionalVeraConfig, VERA_CONFIG_SCHEMA_VERSION } from "../../src/config.ts";

const declaration = { protocol: "openai-chat" as const, credential: "api_key" as const, base_url: "https://example.invalid/v1" };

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
