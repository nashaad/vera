import { expect } from "bun:test";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startResidentHost } from "../../src/host/runtime.ts";
import { defaultHostLogPath } from "../../src/host/host-log.ts";
import { readModelSettingsThroughHost, refreshCatalogThroughHost } from "../../src/host/model-settings-client.ts";
import { providerCatalogCacheDir, readSavedProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { readCatalogRefreshRecord } from "../../src/model/catalog-refresh-store.ts";
import type { AuthStorage } from "../../src/providers/auth-storage.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("startup and manual catalog attempts persist and reach host settings", async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "vc-attempt-")));
    const previousHome = process.env.VERA_HOME;
    const originalFetch = globalThis.fetch;
    process.env.VERA_HOME = home;
    const calls: string[] = [];
    let failCrow = false;
    const fetchCatalog = (async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        calls.push(url.href);
        if (url.hostname === "crow.example") {
            return failCrow ? new Response("unavailable", { status: 503 }) : Response.json({ data: [{ id: "crow-saved" }] });
        }
        if (url.hostname === "gull.example") return new Response("unavailable", { status: 503 });
        throw new Error(`Unexpected request: ${url.href}`);
    }) as typeof fetch;
    globalThis.fetch = fetchCatalog;
    const authStorage: AuthStorage = {
        getCredential: () => undefined,
        setCredential: () => {},
        deleteCredential: () => {},
    };
    const start = () => startResidentHost({
        home,
        socketPath: join(home, "host.sock"),
        processWorker: false,
        authStorage,
        catalogFetch: fetchCatalog,
        config: {
            schema_version: 1,
            provider: "crow",
            model: "crow-saved",
            approval_mode: "ask",
            curated_models_url: "",
            disabled_providers: ["ollama", "openrouter", "openai-codex", "anthropic"],
            providers: {
                crow: { protocol: "openai-chat", base_url: "https://crow.example/v1", credential: "none" },
                gull: { protocol: "openai-chat", base_url: "https://gull.example/v1", credential: "none" },
            },
        },
    });
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        host = await start();
        const socket = join(home, "host.sock");
        const cacheDir = providerCatalogCacheDir(home);
        const startup = await readModelSettingsThroughHost(socket);
        const crow = startup?.providerCatalogs?.find((row) => row.id === "crow");
        const gull = startup?.providerCatalogs?.find((row) => row.id === "gull");
        expect(crow?.lastAttempt).toMatchObject({ outcome: "success", hasSavedList: true });
        expect(gull?.lastAttempt).toMatchObject({ outcome: "failure", hasSavedList: false });
        expect(calls).toContain("https://crow.example/v1/models");
        expect(calls).toContain("https://gull.example/v1/models");
        const success = readCatalogRefreshRecord("crow", { cacheDir });
        expect(success?.lastSuccessAt).toBe(crow?.lastAttempt?.at);
        expect(readSavedProviderCatalogSnapshot("crow", { cacheDir })?.models.map((row) => row.id)).toEqual(["crow-saved"]);

        failCrow = true;
        const callsBeforeRefresh = calls.filter((url) => url === "https://crow.example/v1/models").length;
        await refreshCatalogThroughHost(socket, "crow");
        expect(calls.filter((url) => url === "https://crow.example/v1/models")).toHaveLength(callsBeforeRefresh + 1);
        const after = await readModelSettingsThroughHost(socket);
        const failure = after?.providerCatalogs?.find((row) => row.id === "crow")?.lastAttempt;
        expect(failure).toMatchObject({ outcome: "failure", hasSavedList: true });
        expect(after?.providerCatalogs?.find((row) => row.id === "gull")?.lastAttempt).toEqual(gull?.lastAttempt);
        expect(after?.availableModels?.some((row) => row.provider === "crow" && row.model === "crow-saved")).toBe(true);
        await host.close();
        host = undefined;
        expect(readCatalogRefreshRecord("crow", { cacheDir })).toMatchObject({
            ...failure, lastSuccessAt: success?.lastSuccessAt,
        });
        expect(readSavedProviderCatalogSnapshot("crow", { cacheDir })?.models.map((row) => row.id)).toEqual(["crow-saved"]);
        const persisted = JSON.parse(await readFile(join(cacheDir, "catalog-refresh", "crow.json"), "utf8"));
        expect(persisted).toMatchObject({ ...failure, lastSuccessAt: success?.lastSuccessAt });

        host = await start();
        const reopened = await readModelSettingsThroughHost(socket);
        expect(reopened?.providerCatalogs?.find((row) => row.id === "crow")?.lastAttempt).toEqual(failure);
        expect(reopened?.availableModels?.some((row) => row.provider === "crow" && row.model === "crow-saved")).toBe(true);
        expect(calls.filter((url) => url === "https://crow.example/v1/models")).toHaveLength(callsBeforeRefresh + 1);
    } finally {
        await host?.close();
        globalThis.fetch = originalFetch;
        if (previousHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousHome;
        await rm(home, { recursive: true, force: true });
    }
}, 15_000);

socketTest("@core referenced catalog attempts and saved models survive failures and host restart", async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "vc-crow-env-")));
    const previousHome = process.env.VERA_HOME;
    const name = "VERA_TEST_CROW_CATALOG_ENDPOINT";
    const keylessName = "VERA_TEST_CROW_KEYLESS_ENDPOINT";
    const keyName = "VERA_TEST_CROW_MISSING_AUTH_KEY";
    const previousEndpoint = process.env[name];
    const previousKeylessEndpoint = process.env[keylessName];
    const previousKey = process.env[keyName];
    const originalFetch = globalThis.fetch;
    const secret = "https://captain:treasure@crow.example/v1?token=crow-secret";
    process.env.VERA_HOME = home;
    process.env[name] = secret;
    delete process.env[keylessName];
    delete process.env[keyName];
    let calls = 0;
    let fail = false;
    const fetchCatalog = (async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname !== "crow.example") throw new Error("Unexpected catalog request");
        calls += 1;
        return fail ? new Response("unavailable", { status: 503 }) : Response.json({ data: [{ id: "crow-saved" }] });
    }) as typeof fetch;
    globalThis.fetch = fetchCatalog;
    const authStorage: AuthStorage = { getCredential: () => undefined, setCredential: () => {}, deleteCredential: () => {} };
    const start = () => startResidentHost({
        home, socketPath: join(home, "host.sock"), processWorker: false, authStorage, catalogFetch: fetchCatalog,
        config: {
            schema_version: 1, provider: "crows", model: "parrot", approval_mode: "ask", curated_models_url: "",
            disabled_providers: ["ollama", "openrouter", "openai-codex", "anthropic"],
            providers: {
                crows: { protocol: "openai-chat", base_url: `{env:${name}}`, credential: "none" },
                crowskey: { protocol: "openai-chat", base_url: `{env:${keylessName}}`, credential: "api_key", api_key_env: keyName },
            },
        },
    });
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        host = await start();
        const socket = join(home, "host.sock");
        const cacheDir = providerCatalogCacheDir(home);
        const initial = await readModelSettingsThroughHost(socket);
        expect(readCatalogRefreshRecord("crowskey", { cacheDir })).toMatchObject({ outcome: "failure", hasSavedList: false });
        const callsBeforeKeyless = calls;
        await refreshCatalogThroughHost(socket, "crowskey");
        expect(calls).toBe(callsBeforeKeyless);
        expect(readCatalogRefreshRecord("crowskey", { cacheDir })).toMatchObject({ outcome: "failure", hasSavedList: false });
        expect(initial?.providerCatalogs?.find((row) => row.id === "crows")?.lastAttempt)
            .toMatchObject({ outcome: "success", hasSavedList: true });
        expect(initial?.availableModels?.some((row) => row.provider === "crows" && row.model === "crow-saved")).toBe(true);
        const callsBeforeManual = calls;
        const refreshed = await refreshCatalogThroughHost(socket, "crows");
        expect(refreshed?.availableModels?.some((row) => row.provider === "crows" && row.model === "crow-saved")).toBe(true);
        expect(calls).toBe(callsBeforeManual + 1);
        const success = readCatalogRefreshRecord("crows", { cacheDir });

        fail = true;
        await refreshCatalogThroughHost(socket, "crows");
        const failed = await readModelSettingsThroughHost(socket);
        expect(failed?.providerCatalogs?.find((row) => row.id === "crows")?.lastAttempt)
            .toMatchObject({ outcome: "failure", hasSavedList: true });
        expect(failed?.availableModels?.some((row) => row.provider === "crows" && row.model === "crow-saved")).toBe(true);
        expect(readCatalogRefreshRecord("crows", { cacheDir })?.lastSuccessAt).toBe(success?.lastSuccessAt);

        delete process.env[name];
        const beforeMissing = calls;
        await refreshCatalogThroughHost(socket, "crows");
        const missing = await readModelSettingsThroughHost(socket);
        expect(calls).toBe(beforeMissing);
        expect(missing?.providerCatalogs?.find((row) => row.id === "crows")?.lastAttempt)
            .toMatchObject({ outcome: "failure", hasSavedList: true });
        expect(missing?.availableModels?.some((row) => row.provider === "crows" && row.model === "crow-saved")).toBe(true);
        const missingRecord = readCatalogRefreshRecord("crows", { cacheDir });
        expect(missingRecord?.lastSuccessAt).toBe(success?.lastSuccessAt);
        process.env[name] = secret;
        await host.close();
        host = undefined;

        host = await start();
        const reopened = await readModelSettingsThroughHost(socket);
        expect(reopened?.providerCatalogs?.find((row) => row.id === "crows")?.lastAttempt)
            .toMatchObject({ outcome: "failure", hasSavedList: true });
        expect(reopened?.availableModels?.some((row) => row.provider === "crows" && row.model === "crow-saved")).toBe(true);

        process.env[name] = "https://crow.example/v1?token=other-crow-secret";
        await refreshCatalogThroughHost(socket, "crows");
        const changed = await readModelSettingsThroughHost(socket);
        expect(changed?.availableModels?.some((row) => row.provider === "crows" && row.model === "crow-saved")).toBe(false);
        expect(changed?.providerCatalogs?.find((row) => row.id === "crows")?.lastAttempt)
            .toMatchObject({ outcome: "failure", hasSavedList: false });

        const snapshotText = await readFile(join(cacheDir, "crows.json"), "utf8");
        const recordText = await readFile(join(cacheDir, "catalog-refresh", "crows.json"), "utf8");
        const logText = await readFile(defaultHostLogPath(home), "utf8");
        expect(snapshotText).toContain(`{env:${name}}`);
        expect(logText).toContain(name);
        expect(logText).toContain("providers.crows.base_url");
        expect(logText).toContain(keylessName);
        expect(logText).toContain("providers.crowskey.base_url");
        for (const text of [snapshotText, recordText, logText, JSON.stringify(reopened), JSON.stringify(changed)]) {
            expect(text).not.toContain(secret);
            expect(text).not.toContain("crow-secret");
            expect(text).not.toContain("treasure");
        }
    } finally {
        await host?.close();
        globalThis.fetch = originalFetch;
        if (previousHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousHome;
        if (previousEndpoint === undefined) delete process.env[name];
        else process.env[name] = previousEndpoint;
        if (previousKeylessEndpoint === undefined) delete process.env[keylessName];
        else process.env[keylessName] = previousKeylessEndpoint;
        if (previousKey === undefined) delete process.env[keyName];
        else process.env[keyName] = previousKey;
        await rm(home, { recursive: true, force: true });
    }
}, 15_000);
