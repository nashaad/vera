import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadVeraConfig } from "../../src/config.ts";
import { readProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import { discoverProvider, saveProvider } from "../../src/providers/save-provider.ts";

test("provider save persists the endpoint, key and discovered catalog", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-save-provider-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = root;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
            if (request.headers.get("authorization") !== "Bearer fake-key") return new Response(null, { status: 401 });
            return Response.json({ data: [{ id: "test-model" }] });
        },
    });
    try {
        const baseUrl = `http://127.0.0.1:${server.port}/v1`;
        const result = await saveProvider({
            id: "gateway",
            declaration: { protocol: "openai-chat", credential: "api_key", base_url: baseUrl },
            apiKey: "fake-key",
        }, createAuthStorage());
        expect(result).toEqual({ label: "gateway", modelCount: 1 });
        expect(loadVeraConfig().providers?.gateway?.base_url).toBe(baseUrl);
        expect(createAuthStorage().getCredential("gateway")).toEqual({ type: "api_key", key: "fake-key" });
        expect(readProviderCatalogSnapshot("gateway").models.map((model) => model.id)).toEqual(["test-model"]);
    } finally {
        server.stop(true);
        if (previousHome === undefined) delete process.env.VERA_HOME; else process.env.VERA_HOME = previousHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test("a failed catalog read leaves provider stores untouched", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-save-provider-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = root;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 401 }) });
    try {
        const auth = createAuthStorage();
        await expect(saveProvider({
            id: "gateway",
            declaration: { protocol: "openai-chat", credential: "api_key", base_url: `http://127.0.0.1:${server.port}/v1` },
            apiKey: "fake-key",
        }, auth)).rejects.toThrow("HTTP 401");
        expect(auth.getCredential("gateway")).toBeUndefined();
        expect(readProviderCatalogSnapshot("gateway").models).toEqual([]);
    } finally {
        server.stop(true);
        if (previousHome === undefined) delete process.env.VERA_HOME; else process.env.VERA_HOME = previousHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a setup draft lists the curated starter models before Check and use", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-save-provider-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = root;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => Response.json({ data: [{ id: "deepseek-v4.1-flash" }, { id: "acme-plain" }] }),
    });
    try {
        const discovered = await discoverProvider({
            id: "gateway",
            declaration: { protocol: "openai-chat", credential: "api_key", base_url: `http://127.0.0.1:${server.port}/v1` },
            apiKey: "fake-key",
        }, createAuthStorage(), undefined);
        const rows = new Map(discovered.catalog.models.map((model) => [model.id, model]));
        expect(discovered.modelCount).toBe(2);
        expect(rows.get("deepseek-v4.1-flash")?.recommended).toBe(true);
        expect(rows.get("acme-plain")?.recommended).toBeUndefined();
    } finally {
        server.stop(true);
        if (previousHome === undefined) delete process.env.VERA_HOME; else process.env.VERA_HOME = previousHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test("a directory provider saves its label, models.dev source and environment variable", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-save-provider-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = root;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
            if (request.headers.get("authorization") !== "Bearer fake-key") return new Response(null, { status: 401 });
            return Response.json({ data: [{ id: "moon-model" }] });
        },
    });
    try {
        const baseUrl = `http://127.0.0.1:${server.port}/v1`;
        const result = await saveProvider({
            id: "moonshotai",
            declaration: {
                protocol: "openai-chat",
                credential: "api_key",
                base_url: baseUrl,
                label: "Moonshot AI",
                model_source: "moonshotai",
                api_key_env: "MOONSHOT_API_KEY",
            },
            apiKey: "fake-key",
        }, createAuthStorage());
        expect(result).toEqual({ label: "Moonshot AI", modelCount: 1 });
        expect(loadVeraConfig().providers?.moonshotai).toMatchObject({
            label: "Moonshot AI",
            model_source: "moonshotai",
            api_key_env: "MOONSHOT_API_KEY",
            base_url: baseUrl,
        });
    } finally {
        server.stop(true);
        if (previousHome === undefined) delete process.env.VERA_HOME; else process.env.VERA_HOME = previousHome;
        rmSync(root, { recursive: true, force: true });
    }
});
