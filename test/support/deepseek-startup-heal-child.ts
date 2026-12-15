import { join } from "node:path";

import { loadVeraConfig } from "../../src/config.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { DEFAULT_CURATED_URL } from "../../src/model/curated-models.ts";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";

const home = process.env.VERA_HOME;
if (home === undefined) throw new Error("VERA_HOME is required");
const listingMode = process.env.VERA_TEST_DEEPSEEK_LISTING ?? "ok";
const DEEPSEEK_MODELS_URL = "https://api.deepseek.com/models";

const unexpectedRequests: string[] = [];
const blockedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const url = new URL(request.url);
    if (url.href === DEEPSEEK_MODELS_URL && request.method === "GET"
        && request.headers.get("authorization") === "Bearer fake-key") {
        if (listingMode === "unavailable") return new Response(null, { status: 503 });
        return Response.json({
            object: "list",
            data: [{ id: "deepseek-v4-pro" }, { id: "deepseek-flash" }],
        });
    }
    if (url.href === DEFAULT_CURATED_URL
        || (url.origin === "https://datasets-server.huggingface.co" && url.pathname === "/rows")) {
        return new Response(null, { status: 503 });
    }
    unexpectedRequests.push(`${request.method} ${url.origin}${url.pathname}`);
    throw new Error("Unexpected network request");
}) as unknown as typeof fetch;
globalThis.fetch = blockedFetch;

const host = await startResidentHost({
    home,
    config: loadVeraConfig({ path: join(home, "config.json") }),
    authStorage: createAuthStorage({ path: join(home, "machine", "auth.json") }),
    catalogFetch: blockedFetch,
    webRoot: home,
});
await host.close();
if (unexpectedRequests.length !== 0) {
    throw new Error(`Startup made unexpected requests:\n${unexpectedRequests.join("\n")}`);
}
