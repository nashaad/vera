import { selectedVeraHome } from "../../../../src/profile-paths.ts";
import { findPluginMcpServer } from "../../../../src/plugins/manager.ts";
import { loginServer } from "../../../../extensions/mcp/oauth.ts";
import {
    mcpTokenStoreDirectory,
    TokenStore,
} from "../../../../extensions/mcp/tokens.ts";
import type { McpLoginTask, McpLoginTaskReply } from "./task-protocol.ts";

function reasonOf(error: unknown): string {
    if (!(error instanceof Error)) return "Sign-in failed.";
    const cause = error.cause;
    return cause instanceof Error
        ? `${error.message}: ${cause.message}`
        : error.message;
}

export async function runMcpLoginTask(
    task: McpLoginTask,
    report?: { onCancel(listener: () => void): void },
): Promise<McpLoginTaskReply> {
    const controller = new AbortController();
    report?.onCancel(() => controller.abort());
    try {
        const found = findPluginMcpServer(task.server);
        const server = found?.server;
        if (server === undefined || server.transport !== "http") {
            return { ok: false, reason: `No enabled plugin has an HTTP MCP server named ${task.server}.` };
        }
        const config = server.config;
        if (config.auth !== "oauth") {
            return { ok: false, reason: `${task.server} does not use OAuth.` };
        }
        if (typeof config.url !== "string") {
            return { ok: false, reason: `${task.server} has no URL.` };
        }
        const store = new TokenStore(mcpTokenStoreDirectory(selectedVeraHome()));
        const userScope = Array.isArray(config.userScope)
            && config.userScope.every((scope) => typeof scope === "string")
            ? config.userScope as string[]
            : undefined;
        await loginServer({
            serverName: server.name,
            serverUrl: config.url,
            store,
            timeoutMs: 120_000,
            signal: controller.signal,
            ...(typeof config.clientId === "string" ? { clientId: config.clientId } : {}),
            ...(typeof config.authorizationEndpoint === "string"
                ? { authorizationEndpoint: config.authorizationEndpoint }
                : {}),
            ...(userScope === undefined ? {} : { userScope }),
            ...(typeof config.redirectUri === "string" ? { redirectUri: config.redirectUri } : {}),
            ...(typeof config.revokeUrl === "string" ? { revokeUrl: config.revokeUrl } : {}),
        });
        return { ok: true };
    } catch (error) {
        return { ok: false, reason: reasonOf(error) };
    }
}
