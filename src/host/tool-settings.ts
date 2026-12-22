import type { ToolLoadingValue } from "../config/tool-loading.ts";
import type { ToolOffReason } from "../tools/availability.ts";

/** One tool as Settings lists it, for a new interactive session. */
export interface ToolSettingsTool {
    readonly name: string;
    readonly estimatedTokens: number;
    readonly state: "always" | "on_demand" | "off";
    /** Present when the state is "off". */
    readonly reason?: ToolOffReason;
    /** The tool's own entry in the config. Absent when it follows its group. */
    readonly setting?: ToolLoadingValue;
}

export interface ToolSettingsGroup {
    /** The name `tool_loading.groups` uses, such as "web", "vera.arc" or "mcp:linear". */
    readonly key: string;
    readonly name: string;
    readonly kind: "core" | "extension" | "mcp";
    /** False for a configured MCP server that has offered no tools. */
    readonly connected: boolean;
    /** Whether the group and its tools can be set to "on_demand". */
    readonly canBeOnDemand: boolean;
    /** The group's own entry in the config. */
    readonly setting?: ToolLoadingValue;
    readonly tools: readonly ToolSettingsTool[];
}

/** A `tool_loading` entry that names no group or tool in this home. */
export interface UnknownToolSetting {
    readonly kind: "group" | "tool";
    readonly name: string;
    readonly setting: ToolLoadingValue;
}

export interface ToolSettings {
    readonly groups: readonly ToolSettingsGroup[];
    readonly unknown: readonly UnknownToolSetting[];
    /** The size of load_tools and call_tool together. Absent when no tool is on demand. */
    readonly loaderTokens?: number;
    /** How many tools the size limit left out. */
    readonly toolsOmitted: number;
}

/** Entries to change. `null` removes an entry; names left out keep theirs. */
export interface ToolLoadingPatch {
    readonly groups?: Readonly<Record<string, ToolLoadingValue | null>>;
    readonly tools?: Readonly<Record<string, ToolLoadingValue | null>>;
}
