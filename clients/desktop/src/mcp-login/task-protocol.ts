export const MCP_LOGIN_TASK_SERVICE = "Vera MCP Login";
export const MCP_LOGIN_TASK_FILE = "mcp-login.cjs";

/** How long the browser sign-in waits for the person. */
export const MCP_LOGIN_TIMEOUT_MS = 120_000;
/** Longer than the sign-in wait, so the task can report its own timeout. */
export const MCP_LOGIN_TASK_DEADLINE_MS = MCP_LOGIN_TIMEOUT_MS + 30_000;

export type McpLoginTask =
    | { readonly kind: "login"; readonly server: string }
    | { readonly kind: "sign-out"; readonly server: string };

export type McpLoginTaskReply =
    | { readonly ok: true; readonly revoked?: boolean }
    | { readonly ok: false; readonly reason: string };

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

export function parseMcpLoginTask(value: unknown): McpLoginTask | undefined {
    const fields = record(value);
    if (fields === undefined || typeof fields.server !== "string") return undefined;
    if (fields.kind !== "login" && fields.kind !== "sign-out") return undefined;
    if (fields.server.length === 0 || fields.server.length > 256) return undefined;
    return { kind: fields.kind, server: fields.server };
}

export function parseMcpLoginTaskReply(value: unknown): McpLoginTaskReply | undefined {
    const fields = record(value);
    if (fields === undefined) return undefined;
    if (fields.ok === true) {
        if (fields.revoked === undefined) return { ok: true };
        return typeof fields.revoked === "boolean" ? { ok: true, revoked: fields.revoked } : undefined;
    }
    if (fields.ok === false && typeof fields.reason === "string" && fields.reason.length > 0 && fields.reason.length <= 8_192) {
        return { ok: false, reason: fields.reason };
    }
    return undefined;
}
