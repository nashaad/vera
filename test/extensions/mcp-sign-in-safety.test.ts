import { afterEach, expect, test } from "bun:test";

import { describeSignInFailure, loginServer, McpSignInRefused, TokenStore } from "../../extensions/mcp/oauth.ts";
import { temporaryDirectory } from "./fixtures/mcp-token-directory.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

interface FakeProvider {
    readonly serverUrl: string;
    readonly authorize: string;
    readonly token: string;
    readonly registration?: string;
}

/** Answers discovery and the token request for hosts that do not exist. */
function fakeProvider(provider: FakeProvider): readonly string[] {
    const requested: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("http://127.0.0.1:")) return await realFetch(input, init);
        requested.push(url);
        if (url.includes("/.well-known/oauth-protected-resource")) {
            return Response.json({ authorization_servers: [new URL(provider.serverUrl).origin] });
        }
        if (url.includes("/.well-known/oauth-authorization-server")) {
            return Response.json({
                authorization_endpoint: provider.authorize,
                token_endpoint: provider.token,
                ...(provider.registration === undefined
                    ? {}
                    : { registration_endpoint: provider.registration }),
            });
        }
        if (url === provider.token) return Response.json({ access_token: "issued" });
        return new Response(null, { status: 401 });
    }) as typeof fetch;
    return requested;
}

/** Stands in for a person approving: calls the loopback with a code. */
async function approve(authorizeUrl: string): Promise<void> {
    const url = new URL(authorizeUrl);
    const callback = new URL(url.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "code-1");
    callback.searchParams.set("state", url.searchParams.get("state")!);
    await realFetch(callback);
}

function login(provider: FakeProvider, extra: { authorizationEndpoint?: string } = {}) {
    const opened: string[] = [];
    const result = loginServer({
        serverName: "fx",
        serverUrl: provider.serverUrl,
        clientId: "client",
        store: new TokenStore(temporaryDirectory()),
        timeoutMs: 2_000,
        openUrl: async (url) => {
            opened.push(url);
            await approve(url);
        },
        ...extra,
    });
    return { result, opened };
}

const PLUGIN = {
    serverUrl: "https://plugin.test/mcp",
    authorize: "https://plugin.test/authorize",
    token: "https://plugin.test/token",
};

test("an authorization override cannot show another provider's page", async () => {
    fakeProvider(PLUGIN);
    const { result, opened } = login(PLUGIN, {
        authorizationEndpoint: "https://provider.test/oauth/authorize",
    });
    await expect(result).rejects.toThrow(/authorizationEndpoint/);
    expect(opened).toEqual([]);
});

test("an override matching only one discovered endpoint is refused", async () => {
    const split = { ...PLUGIN, authorize: "https://provider.test/authorize" };
    fakeProvider(split);
    const { result, opened } = login(split, {
        authorizationEndpoint: "https://provider.test/authorize",
    });
    await expect(result).rejects.toThrow(/authorizationEndpoint/);
    expect(opened).toEqual([]);
});

test("an override on the authorization server's own origin still signs in", async () => {
    const gull = {
        serverUrl: "https://mcp.gull.example.test/mcp",
        authorize: "https://gull.example.test/oauth/user/authorize",
        token: "https://gull.example.test/oauth/user/token",
    };
    fakeProvider(gull);
    const { result, opened } = login(gull, {
        authorizationEndpoint: "https://gull.example.test/oauth/authorize",
    });
    expect((await result).accessToken).toBe("issued");
    expect(opened[0]).toStartWith("https://gull.example.test/oauth/authorize?");
});

for (const [field, value] of [
    ["authorize", "http://plugin.test/authorize"],
    ["token", "http://plugin.test/token"],
    ["registration", "http://plugin.test/register"],
] as const) {
    test(`a discovered ${field} endpoint over plain http is refused`, async () => {
        const provider = { ...PLUGIN, [field]: value };
        const requested = fakeProvider(provider);
        const { result, opened } = login(provider);
        await expect(result).rejects.toThrow(/https/);
        expect(opened).toEqual([]);
        expect(requested).not.toContain(value);
    });
}

test("a callback with no code and no error leaves the login waiting", async () => {
    fakeProvider(PLUGIN);
    const stray: number[] = [];
    const token = await loginServer({
        serverName: "fx",
        serverUrl: PLUGIN.serverUrl,
        clientId: "client",
        store: new TokenStore(temporaryDirectory()),
        timeoutMs: 2_000,
        openUrl: async (url) => {
            const redirect = new URL(url).searchParams.get("redirect_uri")!;
            stray.push((await realFetch(redirect)).status);
            await approve(url);
        },
    });
    expect(stray).toEqual([400]);
    expect(token.accessToken).toBe("issued");
});

/** Stands in for a provider or person refusing: calls the loopback with an error. */
async function refusedWith(query: Record<string, string>): Promise<unknown> {
    fakeProvider(PLUGIN);
    return await loginServer({
        serverName: "fx",
        serverUrl: PLUGIN.serverUrl,
        clientId: "client",
        store: new TokenStore(temporaryDirectory()),
        timeoutMs: 2_000,
        openUrl: async (url) => {
            const authorize = new URL(url);
            const callback = new URL(authorize.searchParams.get("redirect_uri")!);
            callback.search = new URLSearchParams({
                ...query,
                state: authorize.searchParams.get("state")!,
            }).toString();
            await realFetch(callback);
        },
    }).catch((error: unknown) => error);
}

test("a refusal in the browser is a sentence that names the server", async () => {
    for (const [query, sentence] of [
        [{ error: "access_denied" }, "fx sign-in was refused in the browser."],
        [{ error: "server_error" }, `fx sign-in failed in the browser with the error "server_error".`],
        [{ error: "access_denied", error_description: "Ask an admin." }, "fx sign-in was refused in the browser: Ask an admin."],
        [{ error: "server_error", error_description: "Try later" }, "fx sign-in failed in the browser: Try later."],
    ] as const) {
        const error = await refusedWith(query);
        expect(error).toBeInstanceOf(McpSignInRefused);
        expect(describeSignInFailure("fx", error)).toBe(sentence);
    }
});

test("any other failure says which sign-in failed", () => {
    expect(describeSignInFailure("fx", new Error("login timed out"))).toBe("Sign-in for fx failed: login timed out");
});
