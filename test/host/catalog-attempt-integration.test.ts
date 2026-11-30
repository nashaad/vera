import { expect } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startResidentHost } from "../../src/host/runtime.ts";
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
        const { readFile } = await import("node:fs/promises");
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
