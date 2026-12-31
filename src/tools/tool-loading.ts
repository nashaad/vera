import type { RegisteredTool } from "./types.ts";
import type { ToolLoadingValue } from "../config/tool-loading.ts";

/**
 * The setting as a session reads it: keys are group keys or tool names. Plain
 * records, so the policy survives a JSON round trip to a worker; read them with
 * entryOf, which ignores inherited names such as "constructor".
 */
export interface ToolLoadingEntries {
    readonly groups: Readonly<Record<string, ToolLoadingValue>>;
    readonly tools: Readonly<Record<string, ToolLoadingValue>>;
}

export const NO_TOOL_LOADING: ToolLoadingEntries = { groups: {}, tools: {} };

function entryOf(entries: Readonly<Record<string, ToolLoadingValue>>, key: string): ToolLoadingValue | undefined {
    return Object.hasOwn(entries, key) ? entries[key] : undefined;
}

/** Which kind of inventory group a tool sits in. */
export type ToolGroupKind = "core" | "extension" | "mcp";

/**
 * The key the setting uses for an inventory group. MCP servers get an `mcp:`
 * prefix so a server named like a core group or an extension id never shares
 * its entry. The Settings page uses this too.
 */
export function toolLoadingKey(kind: ToolGroupKind, group: string): string {
    return kind === "mcp" ? `mcp:${group}` : group;
}

/**
 * The setting key of the group a tool is listed under, or undefined when the
 * tool is neither built in nor registered by an extension.
 */
export function toolLoadingGroup(tool: RegisteredTool): string | undefined {
    if (tool.group !== undefined) return toolLoadingKey("core", tool.group);
    if (tool.extensionId === undefined) return undefined;
    const server = tool.extensionId === "vera.mcp" ? mcpServerOf(tool) : undefined;
    if (server !== undefined) return toolLoadingKey("mcp", server);
    return toolLoadingKey("extension", tool.extensionId);
}

// The resource reader serves every server, so it stays with the extension.
export function mcpServerOf(tool: RegisteredTool): string | undefined {
    if (tool.definition.name === "mcp_resource") return undefined;
    const operation = tool.permissionOperation;
    if (operation === undefined || !operation.startsWith("mcp.")) return undefined;
    return stripWriteSuffix(operation.slice("mcp.".length));
}

// Write tools ask for `mcp.<server>.write`; the group is the server either way.
// Server names never contain a dot, so one trailing suffix is the whole suffix.
const WRITE_SUFFIX = ".write";

function stripWriteSuffix(name: string): string {
    return name.endsWith(WRITE_SUFFIX) ? name.slice(0, -WRITE_SUFFIX.length) : name;
}

/**
 * The entry that names this tool, or undefined when none does. A tool's own
 * entry wins over its group's. A group's "always" only keeps each tool's
 * default, so it never switches on a tool that ships off.
 */
export function explicitToolLoading(
    tool: RegisteredTool,
    group: string | undefined,
    entries: ToolLoadingEntries,
): ToolLoadingValue | undefined {
    const own = entryOf(entries.tools, tool.definition.name);
    if (own !== undefined) return own;
    if (group !== undefined && entryOf(entries.groups, group) === "off") return "off";
    return undefined;
}

/** True when the setting keeps the tool from being offered, ignoring deny rules. */
export function turnedOffByLoading(
    tool: RegisteredTool,
    group: string | undefined,
    entries: ToolLoadingEntries,
): boolean {
    const explicit = explicitToolLoading(tool, group, entries);
    if (explicit !== undefined) return explicit === "off";
    return tool.enabledByDefault === false;
}
