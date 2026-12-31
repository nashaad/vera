import { isAbsolute } from "node:path";

import type {
    PluginInstallPreview,
    PluginInstallPreviewMcpServer,
    PluginInstallPreviewSignIn,
    PluginInstallResult,
} from "../../../ui/src/protocol/plugin-install.ts";

export const PLUGIN_INSTALL_TASK_SERVICE = "Vera Plugin Install";
export const PLUGIN_INSTALL_TASK_FILE = "plugin-install.cjs";

export type PluginInstallPreviewDto = PluginInstallPreview;

export interface PluginRecordDto {
    readonly name: string;
    readonly version?: string;
    readonly description?: string;
    readonly enabled: boolean;
    readonly installed_path?: string;
    readonly from_catalog: boolean;
    readonly sign_in_servers: readonly string[];
}

export interface PluginActionDto {
    readonly enabled?: boolean;
    /** Set only when a removal could not confirm revoking a sign-in. */
    readonly warning?: string;
}

export type PluginInstallTask =
    | { readonly kind: "preview"; readonly source: string }
    | { readonly kind: "install"; readonly source: string; readonly catalog?: string }
    | { readonly kind: "state"; readonly name: string }
    | { readonly kind: "enable"; readonly name: string; readonly enabled: boolean }
    | { readonly kind: "remove"; readonly name: string }
    | { readonly kind: "needs-sign-in" };

export type PluginInstallResultDto = PluginInstallResult;

export type PluginInstallTaskReply =
    | {
        readonly ok: true;
        readonly preview?: PluginInstallPreviewDto;
        readonly result?: PluginInstallResultDto;
        readonly state?: PluginRecordDto | null;
        readonly action?: PluginActionDto;
        readonly names?: readonly string[];
    }
    | { readonly ok: false; readonly reason: string };

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function string(value: unknown, maxLength = 512): value is string {
    return typeof value === "string" && value.length <= maxLength;
}

function strings(value: unknown, maxItems = 2_000, maxLength = 512): value is string[] {
    return Array.isArray(value) && value.length <= maxItems && value.every((item) => string(item, maxLength));
}

function stringOrNull(value: unknown): value is string | null {
    return value === null || string(value);
}

function parsePreview(value: unknown): PluginInstallPreviewDto | undefined {
    const fields = record(value);
    if (fields === undefined || !string(fields.name, 256) || !string(fields.source_path, 8_192)
        || (fields.version !== undefined && !string(fields.version, 256))
        || (fields.description !== undefined && !string(fields.description, 8_192))
        || !stringOrNull(fields.host_extension_id) || !stringOrNull(fields.desktop_extension_id)
        || typeof fields.mcp_enabled !== "boolean" || typeof fields.needs_host_restart !== "boolean"
        || typeof fields.needs_desktop_restart !== "boolean" || !strings(fields.skills, 2_000, 256) || !strings(fields.agents, 2_000, 256)
        || !strings(fields.ignored, 2_000, 512) || !strings(fields.warnings, 2_000, 8_192)) return undefined;
    let replaces: PluginInstallPreviewDto["replaces"];
    if (fields.replaces === null) replaces = null;
    else {
        const replaced = record(fields.replaces);
        if (replaced === undefined || !string(replaced.name, 256) || !string(replaced.source_path, 8_192)) return undefined;
        replaces = { name: replaced.name, source_path: replaced.source_path };
    }
    const mcp = record(fields.mcp);
    if (mcp === undefined || !strings(mcp.notes, 2_000, 8_192)
        || !Array.isArray(mcp.servers) || mcp.servers.length > 2_000
        || !Array.isArray(mcp.skipped) || mcp.skipped.length > 2_000) return undefined;
    const servers: PluginInstallPreviewMcpServer[] = [];
    for (const item of mcp.servers) {
        const server = parsePreviewServer(item);
        if (server === undefined) return undefined;
        servers.push(server);
    }
    const skipped: { name: string; reason: string }[] = [];
    for (const item of mcp.skipped) {
        const entry = record(item);
        if (entry === undefined || !string(entry.name, 256) || !string(entry.reason, 8_192)) return undefined;
        skipped.push({ name: entry.name, reason: entry.reason });
    }
    return {
        name: fields.name,
        ...(fields.version === undefined ? {} : { version: fields.version }),
        ...(fields.description === undefined ? {} : { description: fields.description }),
        source_path: fields.source_path,
        replaces,
        skills: fields.skills,
        agents: fields.agents,
        mcp: { servers, skipped, notes: mcp.notes },
        mcp_enabled: fields.mcp_enabled,
        host_extension_id: fields.host_extension_id,
        desktop_extension_id: fields.desktop_extension_id,
        needs_host_restart: fields.needs_host_restart,
        needs_desktop_restart: fields.needs_desktop_restart,
        ignored: fields.ignored,
        warnings: fields.warnings,
    };
}

function parsePreviewServer(value: unknown): PluginInstallPreviewMcpServer | undefined {
    const server = record(value);
    if (server === undefined || !string(server.name, 256) || (server.transport !== "stdio" && server.transport !== "http")
        || (server.auth !== null && server.auth !== "oauth")) return undefined;
    const url = server.url;
    if (url !== undefined && !string(url, 8_192)) return undefined;
    const signIn = server.sign_in === undefined ? undefined : parseSignIn(server.sign_in);
    if (server.sign_in !== undefined && signIn === undefined) return undefined;
    return {
        name: server.name,
        transport: server.transport,
        auth: server.auth,
        ...(typeof url === "string" ? { url } : {}),
        ...(signIn === undefined ? {} : { sign_in: signIn }),
    };
}

function parseSignIn(value: unknown): PluginInstallPreviewSignIn | undefined {
    const fields = record(value);
    if (fields === undefined || !strings(fields.hosts, 16, 253) || !strings(fields.scopes, 256, 256)) return undefined;
    return { hosts: fields.hosts, scopes: fields.scopes };
}

function parseResult(value: unknown): PluginInstallResultDto | undefined {
    const fields = record(value);
    const preview = fields === undefined ? undefined : parsePreview(fields.preview);
    return preview === undefined ? undefined : { preview };
}

export function parsePluginInstallTask(value: unknown): PluginInstallTask | undefined {
    const fields = record(value);
    if (fields === undefined) return undefined;
    if (fields.kind === "preview") {
        if (typeof fields.source !== "string" || !isAbsolute(fields.source) || fields.source.length > 8_192) return undefined;
        return { kind: "preview", source: fields.source };
    }
    if (fields.kind === "install") {
        if (typeof fields.source !== "string" || !isAbsolute(fields.source) || fields.source.length > 8_192) return undefined;
        if (fields.catalog === undefined) return { kind: "install", source: fields.source };
        return string(fields.catalog, 256) && fields.catalog.length > 0
            ? { kind: "install", source: fields.source, catalog: fields.catalog }
            : undefined;
    }
    if (fields.kind === "needs-sign-in") return { kind: "needs-sign-in" };
    if (typeof fields.name !== "string" || fields.name.length === 0 || fields.name.length > 256) return undefined;
    if (fields.kind === "state") return { kind: "state", name: fields.name };
    if (fields.kind === "remove") return { kind: fields.kind, name: fields.name };
    if (fields.kind === "enable" && typeof fields.enabled === "boolean") {
        return { kind: "enable", name: fields.name, enabled: fields.enabled };
    }
    return undefined;
}

export function parsePluginInstallTaskReply(value: unknown): PluginInstallTaskReply | undefined {
    const fields = record(value);
    if (fields === undefined) return undefined;
    if (fields.ok === false) {
        return typeof fields.reason === "string" && fields.reason.length > 0 && fields.reason.length <= 8_192
            ? { ok: false, reason: fields.reason }
            : undefined;
    }
    if (fields.ok !== true) return undefined;
    const preview = fields.preview === undefined ? undefined : parsePreview(fields.preview);
    if (fields.preview !== undefined && preview === undefined) return undefined;
    const result = fields.result === undefined ? undefined : parseResult(fields.result);
    if (fields.result !== undefined && result === undefined) return undefined;
    let state: PluginRecordDto | null | undefined;
    if (fields.state === null) state = null;
    else if (fields.state !== undefined) {
        const entry = record(fields.state);
        if (entry === undefined || !string(entry.name, 256) || typeof entry.enabled !== "boolean"
            || (entry.version !== undefined && !string(entry.version, 256))
            || (entry.description !== undefined && !string(entry.description, 8_192))
            || (entry.installed_path !== undefined && !string(entry.installed_path, 8_192))
            || typeof entry.from_catalog !== "boolean" || !strings(entry.sign_in_servers, 2_000, 256)) return undefined;
        state = {
            name: entry.name,
            ...(entry.version === undefined ? {} : { version: entry.version }),
            ...(entry.description === undefined ? {} : { description: entry.description }),
            enabled: entry.enabled,
            ...(entry.installed_path === undefined ? {} : { installed_path: entry.installed_path }),
            from_catalog: entry.from_catalog,
            sign_in_servers: entry.sign_in_servers,
        };
    }
    let action: PluginActionDto | undefined;
    if (fields.action !== undefined) {
        const entry = record(fields.action);
        if (entry === undefined
            || (entry.enabled !== undefined && typeof entry.enabled !== "boolean")
            || (entry.warning !== undefined && !string(entry.warning, 8_192))) return undefined;
        action = {
            ...(entry.enabled === undefined ? {} : { enabled: entry.enabled }),
            ...(entry.warning === undefined ? {} : { warning: entry.warning }),
        };
    }
    let names: string[] | undefined;
    if (fields.names !== undefined) {
        if (!strings(fields.names, 2_000, 256)) return undefined;
        names = fields.names;
    }
    if (preview === undefined && state === undefined && action === undefined && names === undefined) return undefined;
    return {
        ok: true,
        ...(preview === undefined ? {} : { preview }),
        ...(result === undefined ? {} : { result }),
        ...(state === undefined ? {} : { state }),
        ...(action === undefined ? {} : { action }),
        ...(names === undefined ? {} : { names }),
    };
}
