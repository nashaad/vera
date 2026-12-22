import type { PermissionRule } from "../engine/permissions.ts";
import { toolOpenToAgent } from "./agent-scope.ts";
import type { ToolRuntime } from "./runtime.ts";
import { explicitToolLoading, NO_TOOL_LOADING, toolLoadingGroup, turnedOffByLoading, type ToolLoadingEntries } from "./tool-loading.ts";
import type { RegisteredTool, ToolEffect } from "./types.ts";

export const TOOL_OFF_REASONS = [
    "denied_by_rule",
    "turned_off",
    "ships_off",
    "effect_not_enabled",
    "no_responder",
    "top_level_only",
    "agent_restriction",
    "not_in_agent_list",
    "missing_required_tool",
] as const;

export type ToolOffReason = typeof TOOL_OFF_REASONS[number];

/** Everything about a session that decides which tools the model is offered. */
export interface ToolOfferConditions {
    readonly enabledEffects: ReadonlySet<ToolEffect["type"]>;
    readonly userCanAnswer: boolean;
    readonly invocation: ToolRuntime["invocation"];
    readonly agentName: string | undefined;
    /** The selected agent's tool list; undefined when it does not limit tools. */
    readonly agentTools: readonly string[] | undefined;
    /** The session's result from `unavailableTools`. */
    readonly unavailable: ReadonlySet<string> | undefined;
    /** Tells a denied tool apart from one that ships off. */
    readonly permissionRules?: readonly PermissionRule[];
    /** The Home config's `tool_loading` entries (and `enabled_tools`), when any. */
    readonly toolLoading?: ToolLoadingEntries;
}

/** Why the model is not offered this tool, or undefined when it is. */
export function toolOffReason(
    tool: RegisteredTool,
    conditions: ToolOfferConditions,
): ToolOffReason | undefined {
    const reason = sessionOffReason(tool, conditions);
    if (reason !== undefined && reason !== "missing_required_tool") return reason;
    if (!inAgentToolList(tool.definition.name, conditions.agentTools)) return "not_in_agent_list";
    return reason;
}

/**
 * Everything but the agent's own tool list, which the engine applies to the
 * whole turn. Here the list only decides whether required tools are present.
 */
export function sessionOffReason(
    tool: RegisteredTool,
    conditions: ToolOfferConditions,
): ToolOffReason | undefined {
    if (conditions.unavailable?.has(tool.definition.name) === true) {
        return unavailableReason(tool, conditions);
    }
    if (tool.effectType !== undefined && !conditions.enabledEffects.has(tool.effectType)) {
        return "effect_not_enabled";
    }
    if (tool.requiresUserInteraction === true && !conditions.userCanAnswer) return "no_responder";
    if (tool.invocation === "top_level" && conditions.invocation !== "top_level") return "top_level_only";
    if (!toolOpenToAgent(tool, conditions.agentName)) return "agent_restriction";
    if (!toolRequirementsMet(tool, conditions.agentTools)) return "missing_required_tool";
    return undefined;
}

export function inAgentToolList(name: string, agentTools: readonly string[] | undefined): boolean {
    return agentTools === undefined || agentTools.includes(name);
}

// A deny rule wins over the setting, and the setting over shipping off.
function unavailableReason(tool: RegisteredTool, conditions: ToolOfferConditions): ToolOffReason {
    if (deniedByRule(tool, conditions.permissionRules)) return "denied_by_rule";
    const group = toolLoadingGroup(tool);
    const loading = conditions.toolLoading ?? NO_TOOL_LOADING;
    if (explicitToolLoading(tool, group, loading) === "off") return "turned_off";
    if (tool.enabledByDefault === false) return "ships_off";
    return "denied_by_rule";
}

function deniedByRule(tool: RegisteredTool, permissionRules: readonly PermissionRule[] | undefined): boolean {
    return (permissionRules ?? []).some((rule) => wholeToolDenial(rule) === tool.definition.name);
}

export function toolRequirementsMet(tool: RegisteredTool, agentTools?: readonly string[]): boolean {
    if (tool.requiresTools === undefined || agentTools === undefined) return true;
    return tool.requiresTools.some((name) => agentTools.includes(name));
}

/** An agent that lists `bash` also gets `process`, which manages what bash starts. */
export function agentToolList(
    agent: { readonly tools?: readonly string[] } | undefined,
): readonly string[] | undefined {
    if (agent?.tools === undefined) return undefined;
    if (!agent.tools.includes("bash") || agent.tools.includes("process")) return agent.tools;
    return [...agent.tools, "process"];
}

/**
 * Tools a session never offers: those the tool_loading setting turns off (or
 * that ship off and nothing switches on), and those a whole-tool deny rule
 * removes. `sessionTools` is every tool the session could offer, built-in and
 * extension alike. Read once when the session starts, because the offered
 * list is part of the stable prompt prefix.
 */
export function unavailableTools(
    sessionTools: readonly RegisteredTool[],
    toolLoading: ToolLoadingEntries | undefined,
    permissionRules: readonly PermissionRule[] | undefined,
): ReadonlySet<string> {
    const entries = toolLoading ?? NO_TOOL_LOADING;
    const unavailable = new Set<string>();
    for (const tool of sessionTools) {
        if (turnedOffByLoading(tool, toolLoadingGroup(tool), entries)) {
            unavailable.add(tool.definition.name);
        }
    }
    for (const rule of permissionRules ?? []) {
        const name = wholeToolDenial(rule);
        if (name !== undefined) unavailable.add(name);
    }
    return unavailable;
}

/**
 * The union of inherited unavailable sets. A child inherits the parent's set
 * and adds whatever the current config makes unavailable when it starts.
 */
export function mergeUnavailableTools(
    ...sets: ReadonlyArray<ReadonlySet<string> | undefined>
): ReadonlySet<string> | undefined {
    let merged: Set<string> | undefined;
    for (const set of sets) {
        if (set === undefined) continue;
        merged ??= new Set<string>();
        for (const name of set) merged.add(name);
    }
    return merged;
}

/**
 * The tool a rule denies outright, or undefined. A predicate with any field
 * besides `tool` decides a call, not the tool, so it leaves the offer alone.
 */
export function wholeToolDenial(rule: PermissionRule): string | undefined {
    if (rule.then !== "deny") return undefined;
    const keys = Object.keys(rule.when);
    if (keys.length !== 1 || keys[0] !== "tool") return undefined;
    const tool = rule.when.tool;
    return typeof tool === "string" && tool.length > 0 ? tool : undefined;
}
