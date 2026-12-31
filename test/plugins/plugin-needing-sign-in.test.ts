import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runPluginInstallTask } from "../../clients/desktop/src/plugin-install/run-task.ts";
import { pluginsNeedingSignIn } from "../../clients/desktop/src/plugin-install/sign-in-needed.ts";
import { storedSignIn } from "../../clients/desktop/src/mcp-login/stored-sign-in.ts";
import { mcpTokenStoreDirectory, TokenStore, type StoredToken } from "../../extensions/mcp/tokens.ts";
import { AGENT_PLUGIN_SCHEMA } from "../../src/plugins/naming.ts";

const NOW = 1_800_000_000_000;
const originalHome = process.env.VERA_HOME;
let roots: string[] = [];

afterEach(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
    roots = [];
    if (originalHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = originalHome;
});

function scratch(): string {
    const root = mkdtempSync(join(tmpdir(), "vera-sign-in-"));
    roots.push(root);
    return root;
}

function useHome(): string {
    const home = join(scratch(), "home");
    mkdirSync(join(home, "machine"), { recursive: true });
    process.env.VERA_HOME = home;
    return home;
}

function installGull(): void {
    const source = join(import.meta.dir, "..", "fixtures", "gull-plugin");
    expect(runPluginInstallTask({ kind: "install", source }).ok).toBe(true);
}

function installPlain(): void {
    const source = scratch();
    mkdirSync(join(source, "skills"), { recursive: true });
    writeFileSync(join(source, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "plain", version: "1.0.0" }));
    expect(runPluginInstallTask({ kind: "install", source }).ok).toBe(true);
}

function tokens(home: string): TokenStore {
    return new TokenStore(mcpTokenStoreDirectory(home));
}

function token(extra: Partial<StoredToken> = {}): StoredToken {
    return {
        accessToken: "secret-access",
        tokenEndpoint: "https://gull.example.test/oauth/token",
        clientId: "gull-client",
        resource: "https://mcp.gull.example.test/mcp",
        serverUrl: "https://mcp.gull.example.test/mcp",
        ...extra,
    };
}

test("a plugin whose OAuth server has a fresh stored sign-in is not listed", () => {
    const home = useHome();
    installGull();
    tokens(home).write("gull", token({ expiresAt: NOW + 60_000 }));

    expect(pluginsNeedingSignIn(NOW)).toEqual([]);
});

test("a plugin whose OAuth server was never signed in is listed", () => {
    useHome();
    installGull();

    expect(pluginsNeedingSignIn(NOW)).toEqual(["gull"]);
});

test("an expired token with no refresh token is listed", () => {
    const home = useHome();
    installGull();
    tokens(home).write("gull", token({ expiresAt: NOW - 1 }));

    expect(pluginsNeedingSignIn(NOW)).toEqual(["gull"]);
});

test("an expired token with a refresh token is not listed, since it renews on use", () => {
    const home = useHome();
    installGull();
    tokens(home).write("gull", token({ expiresAt: NOW - 1, refreshToken: "refresh-me" }));

    expect(pluginsNeedingSignIn(NOW)).toEqual([]);
});

test("a disabled plugin is not listed even when it has no sign-in", () => {
    useHome();
    installGull();
    expect(runPluginInstallTask({ kind: "enable", name: "gull", enabled: false }).ok).toBe(true);

    expect(pluginsNeedingSignIn(NOW)).toEqual([]);
});

test("a plugin with no OAuth server is not listed", () => {
    useHome();
    installPlain();

    expect(pluginsNeedingSignIn(NOW)).toEqual([]);
});

test("the sign-in list makes no network request", () => {
    useHome();
    installGull();
    const fetchSpy = spyOn(globalThis, "fetch");

    try {
        expect(pluginsNeedingSignIn(NOW)).toEqual(["gull"]);
        expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
        fetchSpy.mockRestore();
    }
});

test("the sign-in task answers the names with no token contents", () => {
    const home = useHome();
    installGull();
    tokens(home).write("gull", token({ expiresAt: NOW + 60_000 }));

    const reply = runPluginInstallTask({ kind: "needs-sign-in" });

    expect(reply).toEqual({ ok: true, names: pluginsNeedingSignIn() });
    expect(JSON.stringify(reply)).not.toContain("secret-access");
});

test("stored sign-in judgement: missing, empty, no server and fresh tokens", () => {
    expect(storedSignIn(undefined, NOW)).toEqual({ signedIn: false, expired: false });
    expect(storedSignIn(token({ accessToken: "" }), NOW)).toEqual({ signedIn: false, expired: false });
    expect(storedSignIn(token({ serverUrl: undefined }), NOW)).toEqual({ signedIn: false, expired: false });
    expect(storedSignIn(token({ expiresAt: NOW + 1 }), NOW)).toMatchObject({ signedIn: true, renewing: false });
    expect(storedSignIn(token({ expiresAt: NOW - 1 }), NOW)).toEqual({ signedIn: false, expired: true });
    expect(storedSignIn(token({ expiresAt: NOW - 1, refreshToken: "r" }), NOW)).toMatchObject({ signedIn: true, renewing: true });
});
