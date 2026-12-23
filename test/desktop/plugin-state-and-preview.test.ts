import { expect, test } from "bun:test";

import { previewMcpServer } from "../../clients/desktop/src/plugin-install/mcp-preview.ts";
import { pluginRecordState } from "../../clients/desktop/src/plugin-install/state-record.ts";
import { parsePluginInstallTask, parsePluginInstallTaskReply } from "../../clients/desktop/src/plugin-install/task-protocol.ts";
import type { PluginInstallPreview } from "../../clients/ui/src/protocol/plugin-install.ts";

test("an OAuth HTTP server previews its URL, sign-in hosts and scopes, never its headers", () => {
    const preview = previewMcpServer({
        plugin: "gull",
        name: "gull",
        transport: "http",
        config: {
            url: "https://mcp.gull.example.test/mcp",
            headers: { Authorization: "Bearer secret-value" },
            auth: "oauth",
            authorizationEndpoint: "https://gull.example.test/oauth/v2/authorize",
            revokeUrl: "https://gull.example.test/api/auth.revoke",
            userScope: ["search:read chat:write", "search:read", "users:read"],
        },
    });
    expect(preview).toEqual({
        name: "gull",
        transport: "http",
        auth: "oauth",
        url: "https://mcp.gull.example.test/mcp",
        sign_in: {
            hosts: ["gull.example.test"],
            scopes: ["search:read", "chat:write", "users:read"],
        },
    });
    expect(JSON.stringify(preview)).not.toContain("secret-value");
});

test("a stdio server previews without a URL or sign-in", () => {
    const preview = previewMcpServer({
        plugin: "notes",
        name: "notes",
        transport: "stdio",
        config: { command: "notes-mcp", env: { TOKEN: "secret-value" } },
    });
    expect(preview).toEqual({ name: "notes", transport: "stdio", auth: null });
});

test("a state reply keeps installed_path and from_catalog and refuses a missing from_catalog", () => {
    const reply = { ok: true as const, state: { name: "gull", enabled: true, installed_path: "/home/plugins/gull", sign_in_servers: ["gull"], from_catalog: true } };
    expect(parsePluginInstallTaskReply(structuredClone(reply))).toEqual(reply);
    expect(parsePluginInstallTaskReply({ ok: true, state: { name: "gull", enabled: true } })).toBeUndefined();
});

test("a plugin whose install recorded its catalog id, matching its name, reports from_catalog", () => {
    const state = pluginRecordState({
        path: "/home/plugins/gull",
        record: { name: "gull", enabled: true, source: { path: "/Applications/Vera 1/plugins/gull", catalog: "gull" } },
    }, []);
    expect(state).toEqual({
        name: "gull",
        enabled: true,
        installed_path: "/home/plugins/gull",
        sign_in_servers: [],
        from_catalog: true,
    });
});

test("a folder install of the same name does not report from_catalog", () => {
    const state = pluginRecordState({
        path: "/home/plugins/gull",
        record: { name: "gull", enabled: true, source: { path: "/Users/me/Downloads/gull" } },
    }, []);
    expect(state.from_catalog).toBe(false);
});

test("a catalog id that differs from the plugin name does not report from_catalog", () => {
    const state = pluginRecordState({
        path: "/home/plugins/notes",
        record: { name: "notes", enabled: true, source: { path: "/plugins/notes", catalog: "gull" } },
    }, []);
    expect(state.from_catalog).toBe(false);
});

test("a preview reply keeps each server's URL and sign-in and refuses a malformed sign-in", () => {
    const preview: PluginInstallPreview = {
        name: "gull",
        source_path: "/plugins/gull",
        replaces: null,
        skills: [],
        agents: [],
        mcp: {
            servers: [{
                name: "gull",
                transport: "http",
                auth: "oauth",
                url: "https://mcp.gull.example.test/mcp",
                sign_in: { hosts: ["gull.example.test"], scopes: ["users:read"] },
            }],
            skipped: [],
            notes: [],
        },
        mcp_enabled: true,
        host_extension_id: null,
        desktop_extension_id: null,
        needs_host_restart: false,
        needs_desktop_restart: false,
        ignored: [],
        warnings: [],
    };
    expect(parsePluginInstallTaskReply({ ok: true, preview })).toEqual({ ok: true, preview });
    const badHosts: unknown = "gull.example.test";
    const malformed = {
        ...preview,
        mcp: { ...preview.mcp, servers: [{ ...preview.mcp.servers[0], sign_in: { hosts: badHosts, scopes: [] } }] },
    };
    expect(parsePluginInstallTaskReply({ ok: true, preview: malformed })).toBeUndefined();
});

test("an install task carries a catalog id only when one is given and refuses an empty one", () => {
    const folder = "/plugins/gull";
    expect(parsePluginInstallTask(structuredClone({ kind: "install", source: folder, catalog: "gull" }))).toEqual({ kind: "install", source: folder, catalog: "gull" });
    expect(parsePluginInstallTask({ kind: "install", source: folder })).toEqual({ kind: "install", source: folder });
    expect(parsePluginInstallTask({ kind: "install", source: folder, catalog: "" })).toBeUndefined();
});
