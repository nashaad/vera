import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    discoverAuthorization,
    freshAccessToken,
    loginServer,
    openInBrowser,
    renewAccessToken,
    TokenStore,
} from "../../extensions/mcp/oauth.ts";
import { startOAuthFixture } from "./fixtures/mcp-oauth-http-server.ts";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";
import { executeToolHandler } from "../../src/tools/execute.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";

const EXTENSION_DIRECTORY = fileURLToPath(
    new URL("../../extensions/mcp", import.meta.url),
);

const cleanups: (() => void)[] = [];
afterEach(() => {
    while (cleanups.length > 0) {
        cleanups.pop()!();
    }
});

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "mcp-oauth-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

/** Stands in for the browser: follows the authorize redirect to the loopback. */
const headlessBrowser = async (url: string) => {
    await fetch(url);
};

test("Windows OAuth opener preserves the URL and handles launch failures", () => {
    const url = 'https://example.test/authorize?a=1&b=^%"';
    const calls: (readonly string[])[] = [];
    openInBrowser(url, "win32", (argv) => calls.push(argv));
    expect(calls).toEqual([["rundll32", "url.dll,FileProtocolHandler", url]]);
    expect(() => openInBrowser(url, "win32", () => {
        throw new Error("opener unavailable");
    })).not.toThrow();
});

test("discoverAuthorization walks the 401 metadata chain", async () => {
    const fixture = await startOAuthFixture();
    cleanups.push(fixture.close);
    const endpoints = await discoverAuthorization(fixture.url);
    const origin = new URL(fixture.url).origin;
    expect(endpoints).toEqual({
        authorizationEndpoint: `${origin}/authorize`,
        tokenEndpoint: `${origin}/token`,
        registrationEndpoint: `${origin}/register`,
        resource: fixture.url,
    });
});

test("loginServer registers, authorizes with PKCE, and stores the token", async () => {
    const fixture = await startOAuthFixture();
    cleanups.push(fixture.close);
    const store = new TokenStore(tempDir());
    const token = await loginServer({
        serverName: "fx",
        serverUrl: fixture.url,
        store,
        openUrl: headlessBrowser,
        timeoutMs: 5_000,
    });
    expect(fixture.issued.accessTokens).toEqual([token.accessToken]);
    expect(store.read("fx")?.accessToken).toBe(token.accessToken);
    expect(token.refreshToken).toBeDefined();
});

test("freshAccessToken refreshes an expired token silently", async () => {
    const fixture = await startOAuthFixture();
    cleanups.push(fixture.close);
    const store = new TokenStore(tempDir());
    const token = await loginServer({
        serverName: "fx",
        serverUrl: fixture.url,
        store,
        openUrl: headlessBrowser,
        timeoutMs: 5_000,
    });
    store.write("fx", { ...token, expiresAt: Date.now() - 1_000 });
    const refreshed = await freshAccessToken(store, "fx", fixture.url);
    expect(refreshed).toBeDefined();
    expect(refreshed).not.toBe(token.accessToken);
    expect(fixture.issued.refreshGrants).toBe(1);
    expect(store.read("fx")?.accessToken).toBe(refreshed!);

    expect(await freshAccessToken(store, "absent", fixture.url)).toBeUndefined();
});

test("loginServer records the server URL and revoke URL with the token", async () => {
    const fixture = await startOAuthFixture();
    cleanups.push(fixture.close);
    const store = new TokenStore(tempDir());
    const revokeUrl = new URL("/revoke", fixture.url).href;
    await loginServer({
        serverName: "fx",
        serverUrl: fixture.url,
        store,
        openUrl: headlessBrowser,
        timeoutMs: 5_000,
        revokeUrl,
    });
    expect(store.read("fx")?.serverUrl).toBe(fixture.url);
    expect(store.read("fx")?.revokeUrl).toBe(revokeUrl);
});

test("loginServer refuses a revoke URL on another origin", async () => {
    const fixture = await startOAuthFixture();
    cleanups.push(fixture.close);
    const store = new TokenStore(tempDir());
    await expect(loginServer({
        serverName: "fx",
        serverUrl: fixture.url,
        store,
        openUrl: headlessBrowser,
        timeoutMs: 5_000,
        revokeUrl: "https://example.test/revoke",
    })).rejects.toThrow(/revokeUrl/);
});

test("renewAccessToken exchanges the refresh token even when the access token looks valid", async () => {
    const fixture = await startOAuthFixture();
    cleanups.push(fixture.close);
    const store = new TokenStore(tempDir());
    const token = await loginServer({
        serverName: "fx",
        serverUrl: fixture.url,
        store,
        openUrl: headlessBrowser,
        timeoutMs: 5_000,
    });
    const renewed = await renewAccessToken(store, "fx", fixture.url);
    expect(renewed).toBeDefined();
    expect(renewed).not.toBe(token.accessToken);
    expect(fixture.issued.refreshGrants).toBe(1);
    expect(store.read("fx")?.accessToken).toBe(renewed!);
});

test("a token stored for another server URL is not used", async () => {
    const fixture = await startOAuthFixture();
    cleanups.push(fixture.close);
    const veraHome = tempDir();
    const previous = process.env.VERA_HOME;
    process.env.VERA_HOME = veraHome;
    cleanups.push(() => {
        if (previous === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previous;
    });
    const store = new TokenStore(join(veraHome, "machine", "extension-data", "vera.mcp"));
    store.write("fx", {
        accessToken: "token-for-another-endpoint",
        tokenEndpoint: `${fixture.url}/token`,
        clientId: "client",
        resource: fixture.url,
        serverUrl: "https://other.example.test/mcp",
    });

    const registry = await startExtensionRegistry({
        extensions: [{
            path: EXTENSION_DIRECTORY,
            enabled: true,
            config: { servers: { fx: { url: fixture.url, auth: "oauth" } } },
        }],
        onFailure: (failure) => {
            throw new Error(failure.message);
        },
    });
    try {
        expect(registry.tools()).toEqual([]);
    } finally {
        await registry.close();
    }
});

test("registry skips a logged-out oauth server but offers /mcp-login, then loads it after login", async () => {
    const fixture = await startOAuthFixture();
    cleanups.push(fixture.close);
    const veraHome = tempDir();
    const previous = process.env.VERA_HOME;
    process.env.VERA_HOME = veraHome;
    cleanups.push(() => {
        if (previous === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previous;
    });
    const extensions = [{
        path: EXTENSION_DIRECTORY,
        enabled: true,
        config: { servers: { fx: { url: fixture.url, auth: "oauth" } } },
    }];

    const loggedOut = await startExtensionRegistry({
        extensions,
        onFailure: (failure) => {
            throw new Error(failure.message);
        },
    });
    try {
        expect(loggedOut.tools()).toEqual([]);
        expect(loggedOut.commands().map((command) => command.name))
            .toEqual(["mcp-login"]);
        const usage = await loggedOut.invokeCommand(
            "mcp-login",
            "nope",
            process.cwd(),
        );
        expect((usage.body as { text: string }).text).toContain("fx");
    } finally {
        await loggedOut.close();
    }

    const store = new TokenStore(join(veraHome, "machine", "extension-data", "vera.mcp"));
    await loginServer({
        serverName: "fx",
        serverUrl: fixture.url,
        store,
        openUrl: headlessBrowser,
        timeoutMs: 5_000,
    });
    const tokensFile = join(veraHome, "machine", "extension-data", "vera.mcp", "tokens.json");
    expect(readFileSync(tokensFile, "utf8")).toContain("accessToken");

    const loggedIn = await startExtensionRegistry({
        extensions,
        onFailure: (failure) => {
            throw new Error(failure.message);
        },
    });
    try {
        const tools = loggedIn.tools();
        expect(tools.map((tool) => tool.definition.name))
            .toEqual(["mcp_fx_echo", "mcp_resource"]);
        await expect(executeToolHandler(
            {
                type: "tool_call",
                id: "call-1",
                name: "mcp_fx_echo",
                input: { text: "bearer works" },
            },
            new ToolRuntime(process.cwd()),
            new AbortController().signal,
            tools,
        )).resolves.toMatchObject({
            kind: "output",
            output: "echo: bearer works",
        });
    } finally {
        await loggedIn.close();
    }
});

const storedToken = {
    accessToken: "access-1",
    refreshToken: "refresh-1",
    expiresAt: Date.now() + 60_000,
    tokenEndpoint: "https://example.test/token",
    clientId: "client-1",
    resource: "https://example.test/mcp",
};

test("TokenStore writes privately in one step and keeps other servers", () => {
    const directory = tempDir();
    const store = new TokenStore(directory);
    store.write("one", storedToken);
    store.write("two", { ...storedToken, accessToken: "access-2" });

    expect(store.read("one")?.accessToken).toBe("access-1");
    expect(store.read("two")?.accessToken).toBe("access-2");
    expect(readdirSync(directory).filter((name) => name.endsWith(".tmp")))
        .toEqual([]);
    expect(readdirSync(directory).filter((name) => name.endsWith(".lock")))
        .toEqual([]);
    if (process.platform !== "win32") {
        expect(statSync(join(directory, "tokens.json")).mode & 0o777).toBe(0o600);
        expect(statSync(directory).mode & 0o777).toBe(0o700);
    }

    expect(store.delete("one")).toBe(true);
    expect(store.read("one")).toBeUndefined();
    expect(store.read("two")?.accessToken).toBe("access-2");
    expect(store.delete("one")).toBe(false);
});

test("TokenStore quarantines a corrupt file and reads its last valid copy", () => {
    const directory = tempDir();
    const store = new TokenStore(directory);
    store.write("one", storedToken);
    writeFileSync(join(directory, "tokens.json"), "{not json", "utf8");

    expect(store.read("one")?.accessToken).toBe("access-1");
    const quarantined = readdirSync(directory)
        .filter((name) => name.includes(".corrupt-"));
    expect(quarantined).toHaveLength(1);
    expect(readFileSync(join(directory, quarantined[0]!), "utf8"))
        .toBe("{not json");
});

test("TokenStore does not resurrect a deleted primary from its backup", () => {
    const directory = tempDir();
    const store = new TokenStore(directory);
    store.write("one", storedToken);
    rmSync(join(directory, "tokens.json"), { force: true });
    expect(store.read("one")).toBeUndefined();
});
