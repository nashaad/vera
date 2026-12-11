export const MCP_LOGIN_TASK_SERVICE = "Vera MCP Login";
export const MCP_LOGIN_TASK_FILE = "mcp-login.cjs";

export type McpLoginTask = { readonly kind: "login"; readonly server: string };

export type McpLoginTaskReply =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: string };

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

export function parseMcpLoginTask(value: unknown): McpLoginTask | undefined {
    const fields = record(value);
    if (fields === undefined || fields.kind !== "login" || typeof fields.server !== "string") return undefined;
    if (fields.server.length === 0 || fields.server.length > 256) return undefined;
    return { kind: "login", server: fields.server };
}

export function parseMcpLoginTaskReply(value: unknown): McpLoginTaskReply | undefined {
    const fields = record(value);
    if (fields === undefined) return undefined;
    if (fields.ok === true) return { ok: true };
    if (fields.ok === false && typeof fields.reason === "string" && fields.reason.length > 0 && fields.reason.length <= 8_192) {
        return { ok: false, reason: fields.reason };
    }
    return undefined;
}
