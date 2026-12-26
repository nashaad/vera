import type { PluginMcpServer } from "../../../../src/plugins/mcp.ts";
import type { PluginInstallPreviewMcpServer } from "../../../ui/src/protocol/plugin-install.ts";

/** What the install sheet shows for one server. Header and environment values never leave the package. */
export function previewMcpServer({ name, transport, config }: PluginMcpServer): PluginInstallPreviewMcpServer {
    const oauth = config.auth === "oauth";
    return {
        name,
        transport,
        auth: oauth ? "oauth" : null,
        ...(typeof config.url === "string" ? { url: config.url } : {}),
        ...(oauth ? { sign_in: signInPreview(config) } : {}),
    };
}

function signInPreview(config: Readonly<Record<string, unknown>>): { hosts: string[]; scopes: string[] } {
    const endpoints = [config.authorizationEndpoint, config.revokeUrl]
        .filter((value): value is string => typeof value === "string");
    return {
        hosts: unique(endpoints.map(hostOf).filter((host) => host !== undefined)),
        scopes: unique(scopesOf(config.userScope)),
    };
}

function hostOf(url: string): string | undefined {
    try {
        return new URL(url).hostname;
    } catch {
        return undefined;
    }
}

function scopesOf(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((scope): scope is string => typeof scope === "string")
        .flatMap((scope) => scope.split(/\s+/))
        .filter((scope) => scope.length > 0);
}

function unique(values: readonly string[]): string[] {
    return [...new Set(values)];
}
