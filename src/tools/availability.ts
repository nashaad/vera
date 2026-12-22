import type { PermissionRule } from "../engine/permissions.ts";
import { toolOpenToAgent } from "./agent-scope.ts";
import type { ToolRuntime } from "./runtime.ts";
import type { RegisteredTool, ToolEffect } from "./types.ts";

export const TOOL_OFF_REASONS = [
    "denied_by_rule",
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
        return unavailableReason(tool, conditions.permissionRules);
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

// Only a deny rule or shipping off puts a tool in the unavailable set.
function unavailableReason(
    tool: RegisteredTool,
    permissionRules: readonly PermissionRule[] | undefined,
): ToolOffReason {
    const denied = (permissionRules ?? []).some((rule) => wholeToolDenial(rule) === tool.definition.name);
    if (!denied && tool.enabledByDefault === false) return "ships_off";
    return "denied_by_rule";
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
 * Tools a session never offers: those that ship off and the user has not
 * enabled, and those a whole-tool deny rule removes. Read once when the
 * session starts, because the offered list is part of the stable prompt prefix.
 */
export function unavailableTools(
    extensionTools: readonly RegisteredTool[],
    enabledTools: readonly string[] | undefined,
    permissionRules: readonly PermissionRule[] | undefined,
): ReadonlySet<string> {
    const enabled = new Set(enabledTools ?? []);
    const unavailable = new Set<string>();
    for (const tool of extensionTools) {
        const name = tool.definition.name;
        if (tool.enabledByDefault === false && !enabled.has(name)) {
            unavailable.add(name);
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
