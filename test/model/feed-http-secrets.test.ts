import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveFeedUrl } from "../../src/host/config-feed-url.ts";
import { refreshCuratedModels } from "../../src/model/curated-models.ts";
import { loadModelFeed } from "../../src/model/feed-cache.ts";

test("curated references authenticate and refuse echoed URL secrets before caching", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-feed-secret-"));
    try {
        const path = join(dir, "curated-models.json");
        const url = "https://user:pass%40word@example.test/list?token=query-secret";
        const resolved = resolveFeedUrl("{env:FEED}", "curated_models_url", () => {}, { FEED: url })!;
        const fetch = async (address: string, init?: RequestInit) => {
            expect(address).toBe("https://example.test/list?token=query-secret");
            expect(new Headers(init?.headers).get("authorization")).toBe(`Basic ${Buffer.from("user:pass@word").toString("base64")}`);
            return Response.json({ schema_version: 3, updated_at: "now", models: [{ make: "make", model: "model", note: "query-secret" }] });
        };
        const result = await refreshCuratedModels({ url: resolved, path, fetch, protectUrl: true });
        expect(result.source).toBe("none");
        expect(JSON.stringify(result)).not.toContain("query-secret");
        expect(existsSync(path)).toBe(false);
        const safe = await refreshCuratedModels({ url: resolved, path, protectUrl: true, fetch: async () => Response.json({ schema_version: 3, updated_at: "now", models: [] }) });
        expect(safe.source).toBe("fetched");
        expect(readFileSync(path, "utf8")).not.toContain("query-secret");
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("curated userinfo works with the real HTTP fetch", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-feed-http-"));
    const observed: { authorization: string | null } = { authorization: null };
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
        observed.authorization = request.headers.get("authorization");
        return Response.json({ schema_version: 3, updated_at: "now", models: [] });
    } });
    try {
        const result = await refreshCuratedModels({ url: `http://crow:secret@127.0.0.1:${server.port}/list`, path: join(dir, "cache.json") });
        expect(result.source).toBe("fetched");
        expect(observed.authorization).toBe(`Basic ${Buffer.from("crow:secret").toString("base64")}`);
    } finally {
        server.stop();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("model feed rejects an echoed query credential", async () => {
    const url = "https://example.test/feed?token=query-secret";
    const result = await loadModelFeed({ url, protectUrl: true, fetch: async () => Response.json({
        schema_version: 1, generated_at: "now", models: [{
            provider: "p", model: "m", verdict: "added", verified_levels: [],
            verified_at: "now", response_model: "query-secret",
        }],
    }) });
    expect(result.source).toBe("shipped");
    expect(JSON.stringify(result)).not.toContain("query-secret");
});

test("short query values do not reject unrelated feed content", async () => {
    const result = await loadModelFeed({
        url: "https://example.test/feed?version=1", protectUrl: true,
        fetch: async () => Response.json({
            schema_version: 1, generated_at: "2026-11-29", models: [{
                provider: "crows", model: "crow-1.5", verdict: "added", verified_levels: [],
                verified_at: "2026-11-29",
            }],
        }),
    });
    expect(result.source).toBe("fetched");
    expect(result.feed?.models[0]?.model).toBe("crow-1.5");
});

test("literal feed URLs retain their original failure and response behavior", async () => {
    const url = "https://example.test/feed?version=2026-11-29";
    const failure = await loadModelFeed({ url, fetch: async () => { throw new Error("offline"); } });
    expect(failure.refusal).toBe("offline");
    const result = await loadModelFeed({ url, fetch: async () => Response.json({
        schema_version: 1, generated_at: "2026-11-29", models: [],
    }) });
    expect(result.source).toBe("fetched");
});

test("model feed references hide request secrets from errors and use basic authorization", async () => {
    const url = "https://name:password@example.test/feed?key=token-secret";
    const resolved = resolveFeedUrl("{env:FEED}", "model_feed_url", () => {}, { FEED: url })!;
    const observed: { address: string; authorization: string | null } = { address: "", authorization: null };
    const result = await loadModelFeed({ url: resolved, protectUrl: true, fetch: async (input, init) => {
        observed.address = input;
        observed.authorization = new Headers(init?.headers).get("authorization");
        throw new Error(url);
    } });
    expect(observed.address).toBe("https://example.test/feed?key=token-secret");
    expect(observed.authorization).toBe(`Basic ${Buffer.from("name:password").toString("base64")}`);
    expect(result.refusal).toBe("feed fetch failed");
    expect(JSON.stringify(result)).not.toContain("token-secret");
});
