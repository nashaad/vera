import { expect, test } from "bun:test";

import { McpServerClient } from "../../extensions/mcp/client.ts";
import { startHttpTransport } from "../../extensions/mcp/rpc.ts";
import { startUnauthorizedFixture } from "./fixtures/mcp-401-http-server.ts";

test("an http transport refreshes once on 401 and retries the request", async () => {
    const fixture = await startUnauthorizedFixture({ valid: () => "fresh" });
    try {
        let headers = { authorization: "Bearer stale" };
        const transport = startHttpTransport(fixture.url, () => headers, async () => {
            headers = { authorization: "Bearer fresh" };
            return true;
        });
        await transport.request("initialize", {});
        expect(fixture.requests.map((entry) => entry.authorization)).toEqual([
            "Bearer stale",
            "Bearer fresh",
        ]);
        await transport.close();
    } finally {
        fixture.close();
    }
});

test("a 401 without a refresher stays a failure", async () => {
    const fixture = await startUnauthorizedFixture({ valid: () => "fresh" });
    try {
        const transport = startHttpTransport(fixture.url, {
            authorization: "Bearer stale",
        });
        await expect(transport.request("initialize", {})).rejects.toThrow("HTTP 401");
        expect(fixture.requests).toHaveLength(1);
        await transport.close();
    } finally {
        fixture.close();
    }
});

test("a client refreshes its headers and keeps working", async () => {
    const fixture = await startUnauthorizedFixture({ valid: () => "fresh" });
    try {
        let refreshes = 0;
        const client = new McpServerClient({
            kind: "http",
            name: "fixture",
            url: fixture.url,
            headers: { authorization: "Bearer stale" },
        }, {
            refreshHeaders: async () => {
                refreshes += 1;
                return { authorization: "Bearer fresh" };
            },
        });
        await client.connect();
        expect(client.tools.map((tool) => tool.name)).toEqual(["echo"]);
        const result = await client.callTool(
            "echo",
            {},
            new AbortController().signal,
        );
        expect(result.text).toBe("ok");
        expect(refreshes).toBe(1);
        await client.close();
    } finally {
        fixture.close();
    }
});

test("a client with no fresh credential reports the 401", async () => {
    const fixture = await startUnauthorizedFixture({ valid: () => "fresh" });
    try {
        const client = new McpServerClient({
            kind: "http",
            name: "fixture",
            url: fixture.url,
            headers: { authorization: "Bearer stale" },
        }, {
            refreshHeaders: async () => undefined,
        });
        await expect(client.connect()).rejects.toThrow("HTTP 401");
        await client.close();
    } finally {
        fixture.close();
    }
});
