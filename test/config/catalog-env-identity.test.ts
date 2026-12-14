import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { refreshOpenAIProviderCatalog } from "../../src/model/openai-discovery.ts";
import { readModelCatalog } from "../../src/providers/read-model-catalog.ts";

test("catalog discovery keeps URL credentials when appending model and page paths", async () => {
    const seen: string[] = [];
    const fetcher = Object.assign(async (input: string | URL | Request) => {
        seen.push(String(input));
        return Response.json(seen.length === 1
            ? { data: [{ id: "first" }], has_more: true, last_id: "first" }
            : { data: [{ id: "second" }], has_more: false });
    }, { preconnect: () => undefined }) as typeof fetch;
    const catalog = await readModelCatalog({
        provider: "crows",
        baseUrl: "https://reef.example/v1?token=crow-treasure",
        endpointIdentity: "{env:CROW_URL}",
        protocol: "anthropic-messages",
        fetch: fetcher,
    });
    expect(seen).toEqual([
        "https://reef.example/v1/models?token=crow-treasure",
        "https://reef.example/v1/models?token=crow-treasure&after_id=first",
    ]);
    expect(catalog.models.map((model) => model.id)).toEqual(["first", "second"]);
    expect(JSON.stringify(catalog)).not.toContain("crow-treasure");
});

test("referenced catalog URLs authenticate and reject echoed credentials", async () => {
    const dir = mkdtempSync(join(tmpdir(), "catalog-identity-"));
    const baseUrl = "https://captain:treasure@reef.example/v1?token=crow-secret";
    const endpointIdentity = "{env:CROW_URL}/models";
    const fetcher = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
        expect(String(input)).toBe("https://reef.example/v1/models?token=crow-secret");
        expect(new Headers(init?.headers).get("authorization"))
            .toBe(`Basic ${Buffer.from("captain:treasure").toString("base64")}`);
        return Response.json({ data: [{ id: "crow-secret" }] });
    }, { preconnect: () => undefined }) as typeof fetch;
    try {
        await expect(readModelCatalog({
            provider: "crows", baseUrl, endpointIdentity, protocol: "anthropic-messages", fetch: fetcher,
        })).rejects.toThrow("Provider model catalog contains URL credentials");
        const result = await refreshOpenAIProviderCatalog({
            provider: "crows", baseUrl, endpointIdentity, cacheDir: dir, fetch: fetcher,
        });
        expect(result).toEqual({ status: "failed", failure: "malformed_response" });
        expect(JSON.stringify(result)).not.toContain("crow-secret");
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("catalog endpoint identity keeps referenced URL out of snapshots and errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "catalog-identity-"));
    const secret = "https://secret.example/private";
    const identity = "{env:CATALOG_URL}/models";
    const failedFetch = Object.assign(async () => new Response(secret, { status: 400 }), {
        preconnect: globalThis.fetch.preconnect,
    });
    try {
        const result = await refreshOpenAIProviderCatalog({
            provider: "example", baseUrl: secret, endpointIdentity: identity, cacheDir: dir,
            fetch: async (url) => {
                expect(String(url)).toBe(`${secret}/models`);
                return Response.json({ data: [{ id: "model" }] });
            },
        });
        expect(result.status).toBe("refreshed");
        if (result.status !== "refreshed") throw new Error("refresh failed");
        expect(result.catalog.endpoint).toBe(identity);
        const files = await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: dir, onlyFiles: true }));
        expect(files.length).toBeGreaterThan(0);
        for (const file of files) expect(readFileSync(join(dir, file), "utf8")).not.toContain(secret);
        await expect(readModelCatalog({
            provider: "example", baseUrl: secret, endpointIdentity: identity, protocol: "openai-chat",
            fetch: failedFetch,
        })).rejects.toThrow("Catalog request returned HTTP 400");
        try {
            await readModelCatalog({ provider: "example", baseUrl: secret, endpointIdentity: identity,
                protocol: "openai-chat", fetch: failedFetch });
        } catch (error) {
            expect(String(error)).not.toContain(secret);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
