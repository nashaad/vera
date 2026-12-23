import { afterEach, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    freshAccessToken,
    renewAccessToken,
    TokenStore,
    type StoredToken,
} from "../../extensions/mcp/oauth.ts";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";
import { extensionStorage } from "../../src/extensions/storage.ts";
import { temporaryDirectory } from "./fixtures/mcp-token-directory.ts";

const SERVER_URL = "https://plugin.test/mcp";

const servers: { stop(force: boolean): void }[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) server.stop(true);
});

/** Spends each refresh token once, as a rotating provider does. */
function rotatingTokenServer() {
    const spent: string[] = [];
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    let arrived = (): void => {};
    const firstRequest = new Promise<void>((resolve) => {
        arrived = resolve;
    });
    const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch(request) {
            spent.push(new URLSearchParams(await request.text()).get("refresh_token")!);
            arrived();
            await held;
            return Response.json({
                access_token: `access-${spent.length + 1}`,
                refresh_token: `refresh-${spent.length + 1}`,
                expires_in: 3600,
            });
        },
    });
    servers.push(server);
    return { url: `${server.url}token`, spent, release, firstRequest };
}

function expiredToken(tokenEndpoint: string): StoredToken {
    return {
        accessToken: "access-1",
        refreshToken: "refresh-1",
        expiresAt: Date.now() - 1_000,
        tokenEndpoint,
        clientId: "client",
        resource: SERVER_URL,
        serverUrl: SERVER_URL,
    };
}

test("signing out during a refresh leaves no token behind", async () => {
    const provider = rotatingTokenServer();
    const directory = temporaryDirectory();
    const store = new TokenStore(directory);
    store.write("fx", expiredToken(provider.url));

    const refreshing = freshAccessToken(store, "fx", SERVER_URL);
    await provider.firstRequest;
    new TokenStore(directory).delete("fx");
    provider.release();

    expect(await refreshing).toBeUndefined();
    expect(store.read("fx")).toBeUndefined();
});

test("two refreshes at once spend the refresh token once", async () => {
    const provider = rotatingTokenServer();
    const directory = temporaryDirectory();
    new TokenStore(directory).write("fx", expiredToken(provider.url));

    const both = Promise.all([
        freshAccessToken(new TokenStore(directory), "fx", SERVER_URL),
        renewAccessToken(new TokenStore(directory), "fx", SERVER_URL),
    ]);
    await provider.firstRequest;
    await Bun.sleep(100);
    provider.release();

    expect(await both).toEqual(["access-2", "access-2"]);
    expect(provider.spent).toEqual(["refresh-1"]);
});

test("a refresh does not overwrite a sign-in made meanwhile", async () => {
    const provider = rotatingTokenServer();
    const store = new TokenStore(temporaryDirectory());
    store.write("fx", expiredToken(provider.url));

    const refreshing = freshAccessToken(store, "fx", SERVER_URL);
    await provider.firstRequest;
    store.write("fx", {
        ...expiredToken(provider.url),
        accessToken: "signed-in-again",
        refreshToken: "another",
        expiresAt: Date.now() + 3_600_000,
    });
    provider.release();

    expect(await refreshing).toBe("signed-in-again");
    expect(store.read("fx")?.refreshToken).toBe("another");
});

for (const [name, serverUrl] of [
    ["another server's", "https://other.test/mcp"],
    ["an unrecorded server's", undefined],
] as const) {
    test(`${name} token is neither sent nor refreshed`, async () => {
        const provider = rotatingTokenServer();
        provider.release();
        const store = new TokenStore(temporaryDirectory());
        const { serverUrl: _, ...token } = expiredToken(provider.url);
        store.write("fx", { ...token, ...(serverUrl === undefined ? {} : { serverUrl }) });

        expect(await renewAccessToken(store, "fx", SERVER_URL)).toBeUndefined();
        store.write("fx", { ...store.read("fx")!, expiresAt: Date.now() + 3_600_000 });
        expect(await freshAccessToken(store, "fx", SERVER_URL)).toBeUndefined();
        expect(provider.spent).toEqual([]);
    });
}

test("a token that records no server asks the person to sign in again", async () => {
    const home = temporaryDirectory();
    const machine = join(home, "machine");
    const storage = extensionStorage("vera.mcp", { profile: home, machine });
    const { serverUrl: _, ...token } = expiredToken("https://plugin.test/token");
    new TokenStore(storage.machine).write("fx", { ...token, expiresAt: Date.now() + 3_600_000 });
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const registry = await startExtensionRegistry({
        extensions: [{
            path: fileURLToPath(new URL("../../extensions/mcp", import.meta.url)),
            enabled: true,
            config: { servers: { fx: { url: SERVER_URL, auth: "oauth" } } },
        }],
        storageRoots: { profile: home, machine },
        onFailure: (failure) => {
            throw new Error(failure.message);
        },
    });
    try {
        expect(registry.tools()).toEqual([]);
        expect(errors.mock.calls.join("\n")).toContain("sign in again");
    } finally {
        await registry.close();
        errors.mockRestore();
    }
});
