import { expect, test } from "bun:test";
import { providerEndpointError, readModelCatalog } from "../../src/providers/read-model-catalog.ts";

test("endpoint failures name the cause and accept HTTP and HTTPS", () => {
    expect(providerEndpointError("nonsense")).toBe("Not a valid URL");
    expect(providerEndpointError("ftp://host/v1")).toContain("not HTTP or HTTPS");
    expect(providerEndpointError("http://server.lan/v1")).toBeUndefined();
    expect(providerEndpointError("https://api.example/v1")).toBeUndefined();
});

test("a catalog read discovers names without inventing verification or membership", async () => {
    const catalog = await readModelCatalog({ provider: "custom", baseUrl: "https://example/v1/", protocol: "openai-chat", apiKey: "key",
        fetch: (async (url, init) => {
            expect(url).toBe("https://example/v1/models");
            expect(init?.headers).toEqual({ Authorization: "Bearer key" });
            return Response.json({ data: [{ id: "model-a", name: "Model A" }] });
        }) as typeof fetch });
    expect(catalog.models).toEqual([{ id: "model-a", label: "Model A", levels: [] }]);
    expect(catalog.fetched_at).toBeDefined();
});

test("Anthropic catalogs paginate and use their own credential headers", async () => {
    let calls = 0;
    const catalog = await readModelCatalog({ provider: "anthropic", baseUrl: "https://example/v1", protocol: "anthropic-messages", apiKey: "key",
        fetch: (async (url, init) => {
            expect(init?.headers).toEqual({ "x-api-key": "key", "anthropic-version": "2023-06-01" });
            calls++;
            if (calls === 1) return Response.json({ data: [{ id: "a", display_name: "A" }], has_more: true, last_id: "a" });
            expect(String(url)).toEndWith("?after_id=a");
            return Response.json({ data: [{ id: "b" }] });
        }) as typeof fetch });
    expect(catalog.models.map((row) => row.id)).toEqual(["a", "b"]);
});

test("Anthropic effort support becomes the model's levels in ladder order", async () => {
    const catalog = await readModelCatalog({ provider: "anthropic", baseUrl: "https://example/v1", protocol: "anthropic-messages", apiKey: "key",
        fetch: (async () => Response.json({ data: [
            { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", capabilities: { effort: {
                supported: true, max: { supported: true }, xhigh: { supported: true }, high: { supported: true },
                medium: { supported: true }, low: { supported: true } } } },
            { id: "claude-haiku-4-5", display_name: "Claude Haiku 4.5", capabilities: { effort: { supported: false } } },
            { id: "no-caps", display_name: "No caps" },
        ] })) as unknown as typeof fetch });
    expect(catalog.models).toEqual([
        { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", levels_known: true, levels: [
            { id: "low", label: "Low" }, { id: "medium", label: "Medium" }, { id: "high", label: "High" },
            { id: "xhigh", label: "Extra high" }, { id: "max", label: "Max" },
        ] },
        { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", levels_known: true, levels: [] },
        { id: "no-caps", label: "No caps", levels: [] },
    ]);
});

test("network and malformed responses fail without a catalog", async () => {
    const options = { provider: "x", baseUrl: "https://example", protocol: "openai-chat" };
    await expect(readModelCatalog({ ...options, fetch: (async () => { throw new Error("offline"); }) as unknown as typeof fetch })).rejects.toThrow("No response from that host");
    await expect(readModelCatalog({ ...options, fetch: (async () => Response.json({ invalid: true })) as unknown as typeof fetch })).rejects.toThrow("invalid model catalog");
});

test("a rejected catalog carries the provider's own reason", async () => {
    const options = { provider: "anthropic", baseUrl: "https://example/v1", protocol: "anthropic-messages", apiKey: "key" };
    const failure = (async () => new Response(
        JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "anthropic-version: header is required" } }),
        { status: 400, headers: { "content-type": "application/json" } },
    )) as unknown as typeof fetch;
    await expect(readModelCatalog({ ...options, fetch: failure }))
        .rejects.toThrow("Catalog request returned HTTP 400: anthropic-version: header is required");
});

test("a rejected catalog redacts keys and skips an error page's markup", async () => {
    const options = { provider: "anthropic", baseUrl: "https://example/v1", protocol: "anthropic-messages", apiKey: "sk-ant-usr-1234567890" };
    const leaked = (async () => new Response(
        JSON.stringify({ error: { message: "bad key sk-ant-usr-1234567890" } }),
        { status: 401 },
    )) as unknown as typeof fetch;
    await expect(readModelCatalog({ ...options, fetch: leaked }))
        .rejects.toThrow("[REDACTED_API_KEY]");

    const page = (async () => new Response("<html>\n<title>400 Bad Request</title>\n</html>", { status: 400 })) as unknown as typeof fetch;
    await expect(readModelCatalog({ ...options, fetch: page }))
        .rejects.toThrow("Catalog request returned HTTP 400");
});
