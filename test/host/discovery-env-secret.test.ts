import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
    discoverOllamaModelCatalog,
    discoveredOpenRouterModelsResult,
    refreshProviderCatalogListings,
} from "../../src/host/runtime.ts";
import { refreshOpenRouterCatalogResult } from "../../src/model/openrouter-catalog.ts";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import { configuredProviders } from "../../src/providers/registry.ts";
import type { VeraConfig } from "../../src/config.ts";

test("ollama discovery keeps an endpoint secret out of logs and cache", async () => {
    const directory = mkdtempSync(join(process.env.TMPDIR!, "discovery-secret-"));
    const secret = "distinctive-discovery-secret";
    const logs: unknown[] = [];
    const requests: string[] = [];
    try {
        const result = await discoverOllamaModelCatalog({
            host: `https://example.test/${secret}`,
            hostIdentity: "{env:OLLAMA_ENDPOINT}",
            cacheDir: directory,
            log: (entry) => { logs.push(entry); },
            fetch: async (input) => {
                requests.push(String(input));
                if (requests.length === 1) return Response.json({ data: [{ id: "crow" }] });
                throw new Error(`failed ${secret}`);
            },
        });
        expect(result.available).toBe(true);
        expect(requests.every((url) => url.includes(secret))).toBe(true);
        expect(JSON.stringify(logs)).not.toContain(secret);
        expect(readFileSync(join(directory, "ollama.json"), "utf8")).not.toContain(secret);
        expect(readFileSync(join(directory, "ollama.json"), "utf8")).toContain("{env:OLLAMA_ENDPOINT}");
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("ollama discovery authenticates referenced userinfo and keeps query credentials", async () => {
    const directory = mkdtempSync(join(process.env.TMPDIR!, "discovery-secret-"));
    const logs: unknown[] = [];
    const requests: string[] = [];
    try {
        const result = await discoverOllamaModelCatalog({
            host: "https://captain:treasure@reef.example/berth/v1?token=crow-secret",
            hostIdentity: "{env:OLLAMA_ENDPOINT}",
            cacheDir: directory,
            log: (entry) => { logs.push(entry); },
            fetch: async (input, init) => {
                requests.push(String(input));
                expect(new Headers(init?.headers).get("authorization"))
                    .toBe(`Basic ${Buffer.from("captain:treasure").toString("base64")}`);
                return requests.length === 1
                    ? Response.json({ data: [{ id: "crow" }] })
                    : Response.json({ capabilities: ["completion"] });
            },
        });
        expect(result.available).toBe(true);
        expect(requests).toEqual([
            "https://reef.example/berth/v1/models?token=crow-secret",
            "https://reef.example/berth/api/show?token=crow-secret",
        ]);
        const saved = readFileSync(join(directory, "ollama.json"), "utf8");
        expect(saved).toContain("{env:OLLAMA_ENDPOINT}");
        expect(saved).not.toContain("crow-secret");
        expect(JSON.stringify(logs)).not.toContain("crow-secret");
        const echoed = await discoverOllamaModelCatalog({
            host: "https://reef.example?token=crow-secret",
            hostIdentity: "{env:OLLAMA_ENDPOINT}", cacheDir: directory,
            log: (entry) => { logs.push(entry); },
            fetch: async () => Response.json({ data: [{ id: "crow-secret" }] }),
        });
        expect(echoed.available).toBe(false);
        expect(JSON.stringify(logs)).not.toContain("crow-secret");
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("missing provider discovery references report the variable and setting", async () => {
    const directory = mkdtempSync(join(process.env.TMPDIR!, "discovery-secret-"));
    const name = "VERA_TEST_MISSING_DISCOVERY_URL";
    const previous = process.env[name];
    const logs: Record<string, unknown>[] = [];
    const log = (entry: { readonly type: string } & Record<string, unknown>) => { logs.push(entry); };
    try {
        for (const value of [undefined, ""]) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
            const router: VeraConfig = {
                schema_version: 1, provider: "openrouter", model: "crow", approval_mode: "ask",
                provider_endpoints: { openrouter: `{env:${name}}` },
            };
            const result = await discoveredOpenRouterModelsResult(router, { cacheDir: directory, log });
            expect(result.failure).toBe("unavailable");
            expect(JSON.stringify(logs.at(-1))).toContain(name);
            expect(JSON.stringify(logs.at(-1))).toContain("provider_endpoints.openrouter");
            const ollama: VeraConfig = {
                ...router, provider: "ollama", provider_endpoints: { ollama: `{env:${name}}` },
                disabled_providers: configuredProviders(router).map((entry) => entry.id).filter((id) => id !== "ollama"),
            };
            const listings = await refreshProviderCatalogListings(ollama, {
                cacheDir: directory, log, authStorage: createAuthStorage({ path: join(directory, "auth.json") }),
            });
            expect(listings.find((entry) => entry.provider === "ollama")?.outcome.failure).toBe("unavailable");
            expect(JSON.stringify(logs.at(-1))).toContain(name);
            expect(JSON.stringify(logs.at(-1))).toContain("provider_endpoints.ollama");
        }
    } finally {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
        rmSync(directory, { recursive: true, force: true });
    }
});

test("openrouter discovery stores the raw endpoint identity", async () => {
    const directory = mkdtempSync(join(process.env.TMPDIR!, "discovery-secret-"));
    const secret = "distinctive-openrouter-secret";
    try {
        const result = await refreshOpenRouterCatalogResult({
            endpoint: `https://example.test/${secret}/models`,
            endpointIdentity: "{env:ROUTER_ENDPOINT}/models",
            cacheDir: directory,
            fetch: (async (input: string | URL | Request) => {
                expect(String(input)).toContain(secret);
                return Response.json({ data: [{ id: "crow", supported_parameters: ["tools"] }] });
            }) as typeof fetch,
        });
        expect(result.catalog?.models).toHaveLength(1);
        const cache = readFileSync(join(directory, "openrouter.json"), "utf8");
        expect(cache).not.toContain(secret);
        expect(cache).toContain("{env:ROUTER_ENDPOINT}/models");
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
