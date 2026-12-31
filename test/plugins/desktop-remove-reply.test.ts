import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parsePluginInstallTaskReply } from "../../clients/desktop/src/plugin-install/task-protocol.ts";
import { runPluginInstallTask, runPluginTask } from "../../clients/desktop/src/plugin-install/run-task.ts";
import { TokenStore } from "../../extensions/mcp/tokens.ts";
import { installPlugin } from "../../src/plugins/manager.ts";
import { AGENT_MCP_SCHEMA, AGENT_PLUGIN_SCHEMA } from "../../src/plugins/naming.ts";

let roots: string[] = [];
const originalHome = process.env.VERA_HOME;

afterEach(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
    roots = [];
    if (originalHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = originalHome;
});

function revokeServer(status: number) {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null, { status }) });
    return { url: `${server.url}revoke`, stop: () => server.stop(true) };
}

/** Installs a plugin with one OAuth-style server and, when `signedIn`, a stored token for it. */
function installedPlugin(signedIn: boolean, revokeUrl: string): string {
    const root = mkdtempSync(join(tmpdir(), "vera-plugin-remove-reply-"));
    roots.push(root);
    const home = join(root, "home");
    const veraHome = join(home, ".vera");
    mkdirSync(join(veraHome, "machine"), { recursive: true });
    const source = join(root, "source");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "revocable-plugin", version: "1.0.0" }));
    writeFileSync(join(source, "mcp.json"), JSON.stringify({
        $schema: AGENT_MCP_SCHEMA,
        mcpServers: { revocable: { type: "http", url: "https://example.test/mcp" } },
    }));
    installPlugin(source, { home });
    if (signedIn) {
        new TokenStore(join(veraHome, "machine", "extension-data", "vera.mcp")).write("revocable", {
            accessToken: "abc",
            tokenEndpoint: "https://example.test/token",
            clientId: "client",
            resource: "https://example.test/mcp",
            serverUrl: "https://example.test/mcp",
            revokeUrl,
        });
    }
    process.env.VERA_HOME = veraHome;
    return "revocable-plugin";
}

test("a remove whose revocation is unconfirmed returns the warning and no restart text", async () => {
    const server = revokeServer(500);
    try {
        const name = installedPlugin(true, server.url);
        const reply = await runPluginTask({ kind: "remove", name });
        expect(reply.ok).toBe(true);
        expect(reply.ok && reply.action?.warning).toContain("did not confirm revoking it");
        expect(reply.ok && reply.action?.warning).not.toContain("Restart the host");
        expect(parsePluginInstallTaskReply(structuredClone(reply))).toEqual(reply);
    } finally {
        server.stop();
    }
});

test("a clean remove returns an empty action with no warning", async () => {
    const server = revokeServer(200);
    try {
        const name = installedPlugin(false, server.url);
        const reply = await runPluginTask({ kind: "remove", name });
        expect(reply).toEqual({ ok: true, action: {} });
        expect(parsePluginInstallTaskReply(structuredClone(reply))).toEqual(reply);
    } finally {
        server.stop();
    }
});

test("an enable reply carries only the new enabled state", () => {
    const name = installedPlugin(false, "http://127.0.0.1:9/revoke");
    const reply = runPluginInstallTask({ kind: "enable", name, enabled: false });
    expect(reply).toEqual({ ok: true, action: { enabled: false } });
});

test("a reply action refuses a warning longer than the limit", () => {
    const long = "x".repeat(8_193);
    expect(parsePluginInstallTaskReply({ ok: true, action: { warning: long } })).toBeUndefined();
    expect(parsePluginInstallTaskReply({ ok: true, action: {} })).toEqual({ ok: true, action: {} });
});
