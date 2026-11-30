import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startingVeraConfig } from "../../src/config.ts";
import { connectedProviderCatalogs, modelsFromConnectedCatalogs } from "../../src/providers/catalog-state.ts";
import { writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { catalogRefreshScope, writeCatalogRefreshRecord } from "../../src/model/catalog-refresh-store.ts";
import { configuredProviders } from "../../src/providers/registry.ts";

test("refresh state tracks snapshots, scopes and legacy local catalogs", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-catalog-state-"));
    try {
        const options = { cacheDir, env: {}, authStorage: { getCredential: () => undefined } };
        const provider = configuredProviders(undefined).find((row) => row.id === "ollama")!;
        const scope = catalogRefreshScope(provider);
        const at = "2026-11-01T00:00:00Z";
        writeCatalogRefreshRecord("ollama", scope, { at, outcome: "failure", hasSavedList: true }, options);
        expect(connectedProviderCatalogs(undefined, options).find((row) => row.id === "ollama")).toBeUndefined();
        writeProviderCatalogSnapshot({ schema_version: 2, provider: "ollama", models: [] }, options);
        expect(connectedProviderCatalogs(undefined, options).find((row) => row.id === "ollama")?.lastAttempt?.hasSavedList).toBe(true);
        writeCatalogRefreshRecord("ollama", scope, { at, outcome: "success", hasSavedList: true }, options);
        expect(connectedProviderCatalogs(undefined, options).find((row) => row.id === "ollama")?.refreshedAt).toBe(at);
        writeCatalogRefreshRecord("ollama", catalogRefreshScope({ baseUrl: "https://other.example" }), { at, outcome: "failure", hasSavedList: true }, options);
        expect(connectedProviderCatalogs(undefined, options).find((row) => row.id === "ollama")?.lastAttempt).toBeUndefined();
        const config = { ...startingVeraConfig(), provider_endpoints: { ollama: "https://other.example" } };
        writeCatalogRefreshRecord("ollama", catalogRefreshScope(configuredProviders(config).find((row) => row.id === "ollama")!), { at, outcome: "failure", hasSavedList: true }, options);
        rmSync(join(cacheDir, "ollama.json"));
        const missing = connectedProviderCatalogs(config, options).find((row) => row.id === "ollama");
        expect(missing?.lastAttempt?.hasSavedList).toBe(false);
        expect(missing?.refreshedAt).toBeUndefined();
        expect(modelsFromConnectedCatalogs(startingVeraConfig(), [], options)).toEqual([]);
    } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});

test("a snapshot from a previous endpoint is not offered or reported as saved", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-catalog-endpoint-"));
    try {
        const config = {
            ...startingVeraConfig(),
            providers: { crow: { protocol: "openai-chat" as const, credential: "none" as const, base_url: "https://new.example/v1" } },
        };
        const options = { cacheDir, env: {}, authStorage: { getCredential: () => undefined } };
        const provider = configuredProviders(config).find((row) => row.id === "crow")!;
        writeProviderCatalogSnapshot({
            schema_version: 2, provider: "crow", endpoint: "https://old.example/v1/models",
            fetched_at: "2026-09-06T00:00:00Z", models: [{ id: "old", label: "Old", levels: [] }],
        }, options);
        writeCatalogRefreshRecord("crow", catalogRefreshScope(provider), {
            at: "2026-11-01T00:00:00Z", outcome: "failure", hasSavedList: true,
        }, options);
        const state = connectedProviderCatalogs(config, options).find((row) => row.id === "crow");
        expect(state?.refreshedAt).toBeUndefined();
        expect(state?.lastAttempt?.hasSavedList).toBe(false);
        expect(modelsFromConnectedCatalogs(config, [], options)).toEqual([]);
    } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});

test("disconnected providers cannot leak shipped models into an empty install", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-catalog-state-"));
    try {
        const options = { cacheDir, env: {}, authStorage: { getCredential: () => undefined } };
        expect(connectedProviderCatalogs(undefined, options)).toEqual([]);
        expect(modelsFromConnectedCatalogs(startingVeraConfig(), [{ provider: "openrouter", model: "ghost", label: "Ghost", description: "" }], options)).toEqual([]);
    } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});

test("connected never-refreshed and refreshed empty catalogs are separate facts", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-catalog-state-"));
    try {
        const config = { ...startingVeraConfig(), providers: { "crow-messages": { protocol: "anthropic-messages" as const, credential: "api_key" as const, base_url: "https://crow.example/v1" } } };
        const options = { cacheDir, env: {}, authStorage: { getCredential: (id: string) => id === "crow-messages" ? { type: "api_key" as const, key: "test" } : undefined } };
        expect(connectedProviderCatalogs(config, options)).toEqual([{ id: "crow-messages", label: "crow-messages" }]);
        writeProviderCatalogSnapshot({ schema_version: 2, provider: "crow-messages", models: [], fetched_at: "2026-09-06T00:00:00Z" }, { cacheDir });
        expect(connectedProviderCatalogs(config, options)[0]?.refreshedAt).toBeDefined();
        expect(modelsFromConnectedCatalogs(config, [], options)).toEqual([]);
        writeProviderCatalogSnapshot({ schema_version: 2, provider: "crow-messages", models: [{ id: "one", label: "One", levels: [] }], fetched_at: "2026-09-06T00:01:00Z" }, { cacheDir });
        expect(modelsFromConnectedCatalogs(config, [], options).map((row) => row.model)).toEqual(["one"]);
    } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});


test("snapshot refreshes preserve reduced browsing and recalculate it from the latest catalog", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-catalog-state-"));
    try {
        const options = { cacheDir, env: { OPENROUTER_API_KEY: "test" }, authStorage: { getCredential: () => undefined } };
        const config = { ...startingVeraConfig(), model_picker_max_age_months: 6 };
        const models = [
            { id: "old", label: "Old", created: 1, levels: [] },
            { id: "recommended", label: "Recommended", created: 1, recommended: true, levels: [] },
            { id: "batch:batch", label: "Batch", levels: [] },
            { id: "fresh", label: "Fresh", created: Math.floor(Date.now() / 1000), levels: [] },
        ];
        writeProviderCatalogSnapshot({ schema_version: 2, provider: "openrouter", models, fetched_at: new Date().toISOString() }, options);
        const first = modelsFromConnectedCatalogs(config, [], options);
        expect(first.map((row) => row.hiddenByDefault)).toEqual(["old", undefined, "batch", undefined]);
        expect(modelsFromConnectedCatalogs(config, first, options)).toEqual(first);
        const unlimited = modelsFromConnectedCatalogs({ ...config, model_picker_max_age_months: 0 }, first, options);
        expect(unlimited[0]?.hiddenByDefault).toBeUndefined();
        writeProviderCatalogSnapshot({ schema_version: 2, provider: "openrouter", models: [models[3]!], fetched_at: new Date().toISOString() }, options);
        expect(modelsFromConnectedCatalogs(config, first, options).map((row) => row.model)).toEqual(["fresh"]);
    } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});
