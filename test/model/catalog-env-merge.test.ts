import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { VeraConfig } from "../../src/config.ts";
import { applyCatalogRefreshListings, refreshProviderCatalogListings } from "../../src/host/runtime.ts";
import { readSavedProviderCatalogSnapshot, writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { catalogRefreshScope, writeCatalogRefreshRecord } from "../../src/model/catalog-refresh-store.ts";
import { catalogReferenceIdentity } from "../../src/providers/catalog-endpoint.ts";
import { connectedProviderCatalogs, modelsFromConnectedCatalogs } from "../../src/providers/catalog-state.ts";
import { providerEndpointIdentity } from "../../src/providers/config-env-endpoint.ts";
import { configuredProviders, findConfiguredProvider } from "../../src/providers/registry.ts";

test("@core referenced catalog identity and saved state survive a new process", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-crow-catalog-"));
    const cacheDir = join(home, "runtime", "cache");
    const name = "VERA_TEST_CROW_MERGE_ENDPOINT";
    const previous = process.env[name];
    const endpoint = "https://captain:treasure@reef.example/v1?token=crow-secret";
    const config: VeraConfig = {
        schema_version: 1, provider: "crows", model: "parrot", approval_mode: "ask",
        providers: { crows: { protocol: "openai-chat", base_url: `{env:${name}}`, credential: "none" } },
    };
    const options = { cacheDir };
    try {
        process.env[name] = endpoint;
        const descriptor = findConfiguredProvider("crows", config)!;
        const identity = catalogReferenceIdentity(descriptor, options)!;
        expect(identity).toContain(`{env:${name}}`);
        expect(identity).not.toContain("crow-secret");
        const modulePath = resolve("src/providers/config-env-endpoint.ts");
        const child = Bun.spawn([process.execPath, "-e", `
            import { providerEndpointIdentity } from ${JSON.stringify(modulePath)};
            process.stdout.write(providerEndpointIdentity(process.env.CROW_REFERENCE, process.env.CROW_URL, process.env.CROW_CACHE));
        `], {
            env: {
                PATH: process.env.PATH,
                VERA_HOME: home,
                CROW_REFERENCE: `{env:${name}}/models`,
                CROW_URL: "https://captain:treasure@reef.example/v1/models?token=crow-secret",
                CROW_CACHE: cacheDir,
            },
            stdout: "pipe", stderr: "pipe",
        });
        const [output, errors, exit] = await Promise.all([
            new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
        ]);
        expect(errors).toBe("");
        expect(exit).toBe(0);
        expect(output).toBe(identity);
        expect(providerEndpointIdentity(`{env:${name}}/models`, "https://reef.example/v1/models?token=other-secret", cacheDir)).not.toBe(identity);
        if (process.platform !== "win32") expect(statSync(join(cacheDir, ".endpoint-identity-key")).mode & 0o777).toBe(0o600);

        writeProviderCatalogSnapshot({
            schema_version: 2, provider: "crows", endpoint: identity,
            fetched_at: "2026-11-01T00:00:00Z", models: [{ id: "crow-saved", label: "crow-saved", levels: [] }],
        }, options);
        const scope = catalogRefreshScope(descriptor, identity);
        writeCatalogRefreshRecord("crows", scope, { at: "2026-11-01T00:00:00Z", outcome: "success", hasSavedList: true }, options);
        writeCatalogRefreshRecord("crows", scope, { at: "2026-11-02T00:00:00Z", outcome: "failure", hasSavedList: true }, options);
        expect(connectedProviderCatalogs(config, options).find((row) => row.id === "crows")?.lastAttempt)
            .toMatchObject({ outcome: "failure", hasSavedList: true });
        expect(modelsFromConnectedCatalogs(config, [], options).map((model) => model.model)).toContain("crow-saved");
        expect(readSavedProviderCatalogSnapshot("crows", options)?.endpoint).toBe(identity);
        const stored = readFileSync(join(cacheDir, "crows.json"), "utf8")
            + readFileSync(join(cacheDir, "catalog-refresh", "crows.json"), "utf8");
        expect(stored).not.toContain("crow-secret");
        expect(stored).not.toContain("treasure");
        expect(stored).not.toContain(endpoint);

        const liveRows = [
            { provider: "crows", model: "crow-saved", label: "crow-saved", description: "saved" },
            { provider: "crows", model: "parrot", label: "parrot", description: "configured model" },
        ];
        const failed = [{ provider: "crows", attempted: true, outcome: { provider: "crows", failure: "unavailable" as const } }];
        expect(applyCatalogRefreshListings(liveRows, config, failed, cacheDir).map((row) => row.model)).toContain("crow-saved");
        process.env[name] = "https://reef.example/v1?token=different-crow-secret";
        expect(modelsFromConnectedCatalogs(config, [], options).map((model) => model.model)).not.toContain("crow-saved");
        expect(connectedProviderCatalogs(config, options).find((row) => row.id === "crows")?.lastAttempt).toBeUndefined();
        expect(applyCatalogRefreshListings(liveRows, config, failed, cacheDir).map((row) => row.model)).toEqual(["parrot"]);
        delete process.env[name];
        expect(modelsFromConnectedCatalogs(config, [], options).map((model) => model.model)).toContain("crow-saved");
        expect(applyCatalogRefreshListings(liveRows, config, failed, cacheDir).map((row) => row.model)).toContain("crow-saved");
        expect(connectedProviderCatalogs(config, options).find((row) => row.id === "crows")?.lastAttempt)
            .toMatchObject({ outcome: "failure", hasSavedList: true });
    } finally {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core missing endpoint references record attempts even when credentials are absent", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-crow-missing-"));
    const names = ["VERA_TEST_CROW_CHAT_URL", "VERA_TEST_CROW_MESSAGES_URL", "VERA_TEST_CROW_OLLAMA_URL", "VERA_TEST_CROW_ROUTER_URL"];
    const envNames = [...names, "VERA_TEST_CROW_AUTH_KEY", "OPENROUTER_API_KEY"];
    const previous = new Map(envNames.map((name) => [name, process.env[name]]));
    const config: VeraConfig = {
        schema_version: 1, provider: "gull", model: "gull-model", approval_mode: "ask",
        disabled_providers: configuredProviders(undefined).filter((provider) => provider.id !== "openrouter" && provider.id !== "ollama").map((provider) => provider.id),
        provider_endpoints: { ollama: `{env:${names[2]}}`, openrouter: `{env:${names[3]}}` },
        providers: {
            crowschat: { protocol: "openai-chat", base_url: `{env:${names[0]}}`, credential: "api_key", api_key_env: "VERA_TEST_CROW_AUTH_KEY" },
            crowsmessages: { protocol: "anthropic-messages", base_url: `{env:${names[1]}}`, credential: "api_key", api_key_env: "VERA_TEST_CROW_AUTH_KEY" },
            gull: { protocol: "openai-chat", base_url: "https://gull.example/v1", credential: "none" },
        },
    };
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.VERA_TEST_CROW_AUTH_KEY;
    try {
        for (const state of ["missing", "empty", "invalid"] as const) {
            for (const name of names) {
                if (state === "missing") delete process.env[name];
                else process.env[name] = state === "empty" ? "" : "crow-invalid-secret-value";
            }
            const calls: string[] = [];
            const logs: Record<string, unknown>[] = [];
            const listings = await refreshProviderCatalogListings(config, {
                cacheDir: join(home, state),
                authStorage: { getCredential: () => undefined, setCredential: () => {}, deleteCredential: () => {} },
                log: (entry) => { logs.push(entry); },
                fetch: (async (input: string | URL | Request) => {
                    const url = new URL(input instanceof Request ? input.url : String(input));
                    calls.push(url.hostname);
                    if (url.hostname !== "gull.example") throw new Error("Unexpected request");
                    return Response.json({ data: [{ id: "gull-model" }] });
                }) as unknown as typeof fetch,
            });
            for (const provider of ["crowschat", "crowsmessages", "ollama", "openrouter"]) {
                expect(listings.find((row) => row.provider === provider)).toMatchObject({ attempted: true, outcome: { provider } });
                expect(listings.find((row) => row.provider === provider)?.outcome.failure).toBeDefined();
            }
            expect(listings.find((row) => row.provider === "gull")?.outcome.models).toBe(1);
            expect(calls).toEqual(["gull.example"]);
            const text = JSON.stringify(logs);
            for (const name of names) expect(text).toContain(name);
            expect(text).not.toContain("crow-invalid-secret-value");
        }
        for (const name of names) process.env[name] = "https://reef.example/v1?token=crow-valid-secret";
        const calls: string[] = [];
        const listings = await refreshProviderCatalogListings({
            ...config,
            disabled_providers: [...config.disabled_providers!, "ollama", "crowsmessages"],
        }, {
            cacheDir: join(home, "no-key"),
            authStorage: { getCredential: () => undefined, setCredential: () => {}, deleteCredential: () => {} },
            fetch: (async (input: string | URL | Request) => {
                calls.push(new URL(input instanceof Request ? input.url : String(input)).hostname);
                return Response.json({ data: [{ id: "gull-model" }] });
            }) as unknown as typeof fetch,
        });
        for (const provider of ["crowschat", "openrouter"]) {
            expect(listings.find((row) => row.provider === provider)).toMatchObject({
                attempted: false, outcome: { provider, failure: "missing_credential" },
            });
        }
        expect(calls).toEqual(["gull.example"]);
    } finally {
        for (const name of envNames) {
            const value = previous.get(name);
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core an unreadable catalog identity key fails discovery without leaking or throwing", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-crow-key-"));
    const cacheDir = join(home, "cache");
    const name = "VERA_TEST_CROW_BAD_IDENTITY_KEY";
    const previous = process.env[name];
    const secret = "https://crow.example/v1?token=buried-treasure";
    const logs: Record<string, unknown>[] = [];
    try {
        mkdirSync(cacheDir);
        writeFileSync(join(cacheDir, ".endpoint-identity-key"), "invalid");
        process.env[name] = secret;
        const config: VeraConfig = {
            schema_version: 1, provider: "openrouter", model: "parrot", approval_mode: "ask",
            disabled_providers: configuredProviders(undefined).filter((provider) => provider.id !== "openrouter").map((provider) => provider.id),
            provider_endpoints: { openrouter: `{env:${name}}` },
            providers: { crows: { protocol: "anthropic-messages", base_url: `{env:${name}}`, credential: "none" } },
        };
        let calls = 0;
        const listings = await refreshProviderCatalogListings(config, {
            cacheDir,
            authStorage: { getCredential: () => undefined, setCredential: () => {}, deleteCredential: () => {} },
            log: (entry) => { logs.push(entry); },
            fetch: (async () => { calls += 1; return Response.json({ data: [] }); }) as unknown as typeof fetch,
        });
        expect(calls).toBe(0);
        expect(listings.find((row) => row.provider === "openrouter")).toMatchObject({ attempted: true, outcome: { failure: "unavailable" } });
        expect(listings.find((row) => row.provider === "crows")).toMatchObject({ attempted: true, outcome: { failure: "persistence_failed" } });
        expect(JSON.stringify(logs)).not.toContain(secret);
        expect(JSON.stringify(logs)).not.toContain("buried-treasure");
    } finally {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
        rmSync(home, { recursive: true, force: true });
    }
});
