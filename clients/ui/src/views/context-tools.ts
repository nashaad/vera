import type { ContextPageItem, ContextToolGroup, ContextToolGroupOff } from "../../../../src/core-extensions/context/context-data.ts";
import type { ToolOffReason } from "../../../../src/tools/availability.ts";
import { tokenCount } from "../session/notices.ts";

/** Groups shown by name before the "smaller groups" row. */
export const LARGEST_GROUP_COUNT = 5;

export interface ToolGroupSections {
    /** Sent groups, largest first, up to LARGEST_GROUP_COUNT. */
    readonly largest: readonly ContextToolGroup[];
    /** Sent groups past the largest ones. */
    readonly smaller: readonly ContextToolGroup[];
    /** Groups with no tool sent and at least one loaded on demand. */
    readonly onDemand: readonly ContextToolGroup[];
    /** Groups with no tool sent. */
    readonly off: readonly ContextToolGroup[];
    /** Groups the host did not list, counted under the smaller row. */
    readonly omitted: number;
}

export function splitToolGroups(groups: readonly ContextToolGroup[], omitted = 0): ToolGroupSections {
    const sent = groups.filter((group) => group.always > 0);
    return {
        largest: sent.slice(0, LARGEST_GROUP_COUNT),
        smaller: sent.slice(LARGEST_GROUP_COUNT),
        onDemand: groups.filter((group) => group.always === 0 && (group.onDemand ?? 0) > 0),
        off: groups.filter((group) => group.always === 0 && (group.onDemand ?? 0) === 0),
        omitted,
    };
}

export function toolsSent(groups: readonly ContextToolGroup[]): number {
    return groups.reduce((total, group) => total + group.always, 0);
}

export function tokensSent(groups: readonly ContextToolGroup[]): number {
    return groups.reduce((total, group) => total + group.estimatedTokens, 0);
}

export function toolCountLabel(count: number): string {
    return count === 1 ? "1 tool" : `${count} tools`;
}

export function smallerGroupsLabel(sections: ToolGroupSections): string {
    const count = sections.smaller.length + sections.omitted;
    return `${count} smaller ${count === 1 ? "group" : "groups"}`;
}

export function alwaysSentLine(groups: readonly ContextToolGroup[]): string {
    return `${toolCountLabel(toolsSent(groups))}, about ${tokenCount(tokensSent(groups))} tokens`;
}

function agentsPhrase(agents: readonly string[]): string {
    if (agents.length === 1) return agents[0]!;
    return `${agents.slice(0, -1).join(", ")} and ${agents[agents.length - 1]}`;
}

/** The wording for one reason, shown next to a tool or a fully off group. */
export function reasonLabel(reason: ToolOffReason, agents: readonly string[] = []): string {
    switch (reason) {
        case "denied_by_rule": return "Blocked by a permission rule";
        case "turned_off": return "Turned off in settings";
        case "ships_off": return "Off by default";
        case "effect_not_enabled": return "Not available in this session";
        case "no_responder": return "Nobody can answer in this session";
        case "top_level_only": return "Only in main sessions";
        case "agent_restriction": return agents.length === 1
            ? `Only for the ${agents[0]} agent`
            : `Only for the ${agentsPhrase(agents)} agents`;
        case "not_in_agent_list": return `Not allowed for ${agents[0] ?? "this agent"}`;
        case "missing_required_tool": return "Needs a tool this agent does not have";
    }
}

/** The reasons a partly off group's row may name, as its note words them. */
const ROW_REASONS: Partial<Record<ToolOffReason, string>> = {
    denied_by_rule: "blocked by a permission rule",
    turned_off: "turned off in settings",
    ships_off: "off by default",
};

/** The off entry with the largest count, from those the given set allows. */
function largestOff(group: ContextToolGroup, allowed: (reason: ToolOffReason) => boolean): ContextToolGroupOff | undefined {
    let best: ContextToolGroupOff | undefined;
    for (const entry of group.off) {
        if (!allowed(entry.reason)) continue;
        if (best === undefined || entry.count > best.count) best = entry;
    }
    return best;
}

/** The muted line on a row whose group has some tools sent and some on demand. */
export function partlyOnDemandNote(group: ContextToolGroup): string | undefined {
    return group.onDemand === undefined ? undefined : `${group.onDemand} on demand`;
}

/**
 * The muted line on a partly off group's row. Only the reasons a row may name
 * qualify; the others show next to each tool once the group is opened.
 */
export function partlyOffNote(group: ContextToolGroup): string | undefined {
    const entry = largestOff(group, (reason) => ROW_REASONS[reason] !== undefined);
    if (entry === undefined) return undefined;
    const verb = entry.count === 1 ? "is" : "are";
    const tools = entry.count === 1 ? "tool" : "tools";
    return `${entry.count} other ${group.name} ${tools} ${verb} ${ROW_REASONS[entry.reason]}`;
}

/** The note a closed smaller-groups row shows: from the group with the most partly-off tools, first on a tie. */
export function smallerGroupsNote(groups: readonly ContextToolGroup[]): string | undefined {
    let best: ContextToolGroup | undefined;
    let bestCount = 0;
    for (const group of groups) {
        const entry = largestOff(group, (reason) => ROW_REASONS[reason] !== undefined);
        if (entry !== undefined && entry.count > bestCount) {
            best = group;
            bestCount = entry.count;
        }
    }
    return best === undefined ? undefined : partlyOffNote(best);
}

/** The reason a fully off group shows, from the reason with the largest count. */
export function offGroupReason(group: ContextToolGroup): ContextToolGroupOff | undefined {
    return largestOff(group, () => true);
}

export function offGroupsHaveAgentReason(groups: readonly ContextToolGroup[]): boolean {
    return groups.some((group) => group.off.some((entry) => entry.reason === "not_in_agent_list"));
}

/** The agent that limits the session's tools, from the reason it decided. */
export function limitingAgent(groups: readonly ContextToolGroup[]): string | undefined {
    for (const group of groups) {
        for (const entry of group.off) {
            if (entry.reason === "not_in_agent_list" && entry.agents?.[0] !== undefined) return entry.agents[0];
        }
    }
    return undefined;
}

export function offGroupsLabel(count: number): string {
    return `${count} ${count === 1 ? "group" : "groups"}`;
}

export interface GroupItemsRead {
    /** The leading items that belong to the group. */
    readonly tools: readonly ContextPageItem[];
    /** Whether a later item belongs to another group, so the group is complete on this page. */
    readonly ended: boolean;
    /** Whether the first item belongs to the group; false means the position was stale. */
    readonly matched: boolean;
}

/** Reads the group's tools from one page of the tool inventory, in list order. */
export function readGroupItems(items: readonly ContextPageItem[], key: string, kind: string): GroupItemsRead {
    const belongs = (item: ContextPageItem): boolean => item.group === key && item.groupKind === kind;
    const tools: ContextPageItem[] = [];
    for (const item of items) {
        if (!belongs(item)) break;
        tools.push(item);
    }
    return { tools, ended: tools.length < items.length, matched: tools.length > 0 };
}
