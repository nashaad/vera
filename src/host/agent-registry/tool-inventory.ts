import type { AgentDefinition } from "../../agents/definition.ts";
import { sameToolGroup, type ContextToolItem, type ContextToolState } from "../../core-extensions/context/context-data.ts";
import { estimateToolTokens } from "../../engine/context-measurement.ts";
import type { ModelTool } from "../../model/types.ts";
import { toolOffReason, type ToolOfferConditions, type ToolOffReason } from "../../tools/availability.ts";
import { offerableTools } from "../../tools/execute.ts";
import type { OnDemandTools } from "../../tools/on-demand.ts";
import { mcpServerOf } from "../../tools/tool-loading.ts";
import { withSubagentCatalog } from "../../tools/subagent-catalog.ts";
import type { CoreToolGroup, RegisteredTool } from "../../tools/types.ts";

export interface ToolInventoryInput {
    readonly extensionTools: readonly RegisteredTool[];
    /** Listed in the subagent tool's schema, so they count toward its size. */
    readonly agents: readonly AgentDefinition[];
    readonly conditions: ToolOfferConditions;
    /** The session's on-demand tools. */
    readonly onDemand?: OnDemandTools;
}

type ToolGroup = Pick<ContextToolItem, "group" | "groupName" | "groupKind">;

const CORE_GROUP_NAMES: Readonly<Record<CoreToolGroup, string>> = {
    files_shell: "Files and shell",
    web: "Web",
    subagents: "Subagents",
    peers: "Peers",
    models: "Models",
    ask_user: "Ask user",
};

/**
 * Every tool of a session with its group, state and size. A group's tools are
 * together: the largest offered groups first, groups that are fully off last.
 */
export function toolInventory(input: ToolInventoryInput): readonly ContextToolItem[] {
    const tools = offerableTools(input.extensionTools);
    const schemas = withSubagentCatalog(tools.map((tool) => tool.definition), input.agents);
    const items = tools.map((tool, index) => toolItem(tool, schemas[index]!, input));
    return inGroupOrder(items);
}

function toolItem(tool: RegisteredTool, schema: ModelTool, input: ToolInventoryInput): ContextToolItem {
    const reason = toolOffReason(tool, input.conditions);
    const agents = reason === undefined ? undefined : decidingAgents(tool, reason, input.conditions);
    return {
        name: tool.definition.name,
        estimatedTokens: estimateToolTokens(schema),
        ...toolGroup(tool),
        state: toolState(tool.definition.name, reason, input),
        ...(reason === undefined ? {} : { reason }),
        ...(agents === undefined ? {} : { agents }),
    };
}

function toolState(name: string, reason: ToolOffReason | undefined, input: ToolInventoryInput): ContextToolState {
    if (reason !== undefined) return "off";
    // An agent that names a tool gets it in full.
    const onDemand = input.onDemand?.has(name) === true && input.conditions.agentTools?.includes(name) !== true;
    return onDemand ? "on_demand" : "always";
}

function decidingAgents(
    tool: RegisteredTool,
    reason: ToolOffReason,
    conditions: ToolOfferConditions,
): readonly string[] | undefined {
    if (reason === "agent_restriction") return tool.agents;
    if (reason === "not_in_agent_list" && conditions.agentName !== undefined) return [conditions.agentName];
    return undefined;
}

function toolGroup(tool: RegisteredTool): ToolGroup {
    if (tool.group !== undefined) {
        return { group: tool.group, groupName: CORE_GROUP_NAMES[tool.group], groupKind: "core" };
    }
    const name = tool.definition.name;
    const extension = tool.extensionId ?? name;
    const server = extension === "vera.mcp" ? mcpServerOf(tool) : undefined;
    if (server !== undefined) return { group: server, groupName: server, groupKind: "mcp" };
    return { group: extension, groupName: extensionName(extension), groupKind: "extension" };
}

const EXTENSION_NAMES: Readonly<Record<string, string>> = {
    "vera.builtin-browser": "Browser",
    "vera.mcp": "MCP",
};

// Manifests carry no display name, so the rest are read off the id: "vera.view-image" is "View image".
function extensionName(id: string): string {
    const known = EXTENSION_NAMES[id];
    if (known !== undefined) return known;
    const words = id.slice(id.indexOf(".") + 1).replaceAll("-", " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
}

function inGroupOrder(items: readonly ContextToolItem[]): readonly ContextToolItem[] {
    const groups = new Map<string, ContextToolItem[]>();
    for (const item of items) {
        const id = `${item.groupKind}:${item.group}`;
        const group = groups.get(id);
        if (group === undefined) groups.set(id, [item]);
        else group.push(item);
    }
    return [...groups.values()]
        .map((tools) => ({ tools, offered: offeredTokens(tools) }))
        .sort((left, right) => right.offered - left.offered || byName(left.tools[0]!, right.tools[0]!))
        .flatMap((group) => group.tools);
}

// Below zero for a group with nothing offered, so it sorts after every offered one.
function offeredTokens(tools: readonly ContextToolItem[]): number {
    const offered = tools.filter((tool) => tool.state === "always");
    if (offered.length === 0) return -1;
    return offered.reduce((total, tool) => total + tool.estimatedTokens, 0);
}

function byName(left: ContextToolItem, right: ContextToolItem): number {
    if (sameToolGroup(left, right)) return 0;
    return left.groupName.localeCompare(right.groupName) || left.group.localeCompare(right.group);
}
