import { loadAgentCatalog } from "../../agents/catalog.ts";
import type { AgentDefinition } from "../../agents/definition.ts";
import type { ContextToolItem } from "../../core-extensions/context/context-data.ts";
import { estimateToolTokens } from "../../engine/context-measurement.ts";
import { BUILT_IN_PERMISSION_MODE_NAMES } from "../../engine/permissions.ts";
import { unavailableTools } from "../../tools/availability.ts";
import { offerableTools } from "../../tools/execute.ts";
import { canBeOnDemandGroup, onDemandTools, onDemandTurn, type OnDemandTools } from "../../tools/on-demand.ts";
import type { RegisteredTool } from "../../tools/types.ts";
import type { ToolLoadingValue } from "../../config/tool-loading.ts";
import { NO_TOOL_LOADING, toolLoadingKey, type ToolLoadingEntries } from "../../tools/tool-loading.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import type { ToolSettings, ToolSettingsGroup, ToolSettingsTool, UnknownToolSetting } from "../tool-settings.ts";
import { toolInventory } from "./tool-inventory.ts";

export const TOOL_SETTINGS_MAX_TOOLS = 5_000;

/** The agents the subagent tool's schema lists for a session in `repoRoot`, or in a chat. */
export async function subagentDefinitions(
    reg: AgentRegistry,
    repoRoot: string | undefined,
): Promise<readonly AgentDefinition[]> {
    const catalog = await loadAgentCatalog({
        ...(repoRoot === undefined ? {} : { repoRoot }),
        permissionModes: [
            ...BUILT_IN_PERMISSION_MODE_NAMES,
            ...Object.keys(reg.options.permissionModes ?? {}),
        ],
        interactive: false,
        registered: reg.options.registeredAgents,
    });
    return catalog.agents.map((item) => item.definition)
        .filter((definition) => definition.nudges === undefined && definition.hidden !== true);
}

// The tools of a new interactive top-level session with no agent selected. No session is started.
export async function readToolSettings(reg: AgentRegistry): Promise<ToolSettings> {
    const policy = reg.options.readConfiguredTurnPolicy?.();
    const permissionRules = policy?.permissionRules ?? reg.options.permissionRules;
    const toolLoading = policy?.toolLoading;
    const extensionTools = reg.options.extensionTools ?? [];
    const offered = offerableTools(extensionTools);
    const onDemand = onDemandTools(offered, toolLoading);
    const inventory = toolInventory({
        extensionTools,
        // A broken agent file leaves only the subagent tool's size short.
        agents: await subagentDefinitions(reg, undefined).catch(() => []),
        onDemand,
        conditions: {
            enabledEffects: new Set(reg.toolEffectsFor("interactive")),
            userCanAnswer: true,
            invocation: "top_level",
            agentName: undefined,
            agentTools: undefined,
            unavailable: unavailableTools(offered, toolLoading, permissionRules),
            ...(permissionRules === undefined ? {} : { permissionRules }),
            ...(toolLoading === undefined ? {} : { toolLoading }),
        },
    });
    const settings = groupToolSettings(inventory, reg.options.readMcpServerNames?.() ?? [], toolLoading ?? NO_TOOL_LOADING);
    const loaderTokens = loaderTokensFor(offered, inventory, onDemand);
    return loaderTokens === undefined ? settings : { ...settings, loaderTokens };
}

/**
 * The size of the loader tools a new session would send, or undefined when no
 * offered tool is on demand. A tool that is off is left out of the turn.
 */
function loaderTokensFor(
    offered: readonly RegisteredTool[],
    inventory: readonly ContextToolItem[],
    onDemand: OnDemandTools,
): number | undefined {
    const states = new Map(inventory.map((item) => [item.name, item.state]));
    const listed = offered
        .map((tool) => tool.definition)
        .filter((definition) => states.get(definition.name) !== "off");
    const turn = onDemandTurn(listed, onDemand, undefined);
    if (turn === undefined) return undefined;
    return turn.loaders.reduce((total, loader) => total + estimateToolTokens(loader.definition), 0);
}

interface GroupInProgress extends ToolSettingsGroup {
    readonly tools: ToolSettingsTool[];
}

/** `inventory` is already in group order. MCP servers without tools are added last. */
export function groupToolSettings(
    inventory: readonly ContextToolItem[],
    mcpServers: readonly string[],
    loading: ToolLoadingEntries,
): ToolSettings {
    const listed = inventory.slice(0, TOOL_SETTINGS_MAX_TOOLS);
    const groups = new Map<string, GroupInProgress>();
    for (const item of listed) {
        const key = toolLoadingKey(item.groupKind, item.group);
        let group = groups.get(key);
        if (group === undefined) {
            group = settingsGroup(key, item.groupName, item.groupKind, true, loading);
            groups.set(key, group);
        }
        group.tools.push(settingsTool(item, key, loading));
    }

    const allKeys = new Set(inventory.map((item) => toolLoadingKey(item.groupKind, item.group)));
    const unconnected = [...mcpServers]
        .sort((left, right) => left.localeCompare(right))
        .filter((name) => !allKeys.has(toolLoadingKey("mcp", name)))
        .map((name) => settingsGroup(toolLoadingKey("mcp", name), name, "mcp", false, loading));
    for (const group of unconnected) allKeys.add(group.key);

    return {
        groups: [...groups.values(), ...unconnected],
        unknown: unknownSettings(loading, allKeys, new Set(inventory.map((item) => item.name))),
        toolsOmitted: inventory.length - listed.length,
    };
}

function settingsGroup(
    key: string,
    name: string,
    kind: ToolSettingsGroup["kind"],
    connected: boolean,
    loading: ToolLoadingEntries,
): GroupInProgress {
    // hasOwn, so a server named "constructor" does not read a setting off the prototype.
    const entry = Object.hasOwn(loading.groups, key) ? loading.groups[key] : undefined;
    const canBeOnDemand = canBeOnDemandGroup(key);
    const setting = shownSetting(entry, canBeOnDemand);
    return { key, name, kind, connected, canBeOnDemand, ...(setting === undefined ? {} : { setting }), tools: [] };
}

// An "on_demand" entry that cannot apply acts as "always", so it is shown that way.
function shownSetting(entry: ToolLoadingValue | undefined, canBeOnDemand: boolean): ToolLoadingValue | undefined {
    return entry === "on_demand" && !canBeOnDemand ? "always" : entry;
}

function settingsTool(item: ContextToolItem, groupKey: string, loading: ToolLoadingEntries): ToolSettingsTool {
    const entry = Object.hasOwn(loading.tools, item.name) ? loading.tools[item.name] : undefined;
    const setting = shownSetting(entry, canBeOnDemandGroup(groupKey));
    return {
        name: item.name,
        estimatedTokens: item.estimatedTokens,
        state: item.state,
        ...(item.reason === undefined ? {} : { reason: item.reason }),
        ...(setting === undefined ? {} : { setting }),
    };
}

function unknownSettings(
    loading: ToolLoadingEntries,
    groupKeys: ReadonlySet<string>,
    toolNames: ReadonlySet<string>,
): readonly UnknownToolSetting[] {
    const groups = Object.entries(loading.groups)
        .filter(([name]) => !groupKeys.has(name))
        .map(([name, setting]) => ({ kind: "group" as const, name, setting }));
    const tools = Object.entries(loading.tools)
        .filter(([name]) => !toolNames.has(name))
        .map(([name, setting]) => ({ kind: "tool" as const, name, setting }));
    return [...groups, ...tools];
}
