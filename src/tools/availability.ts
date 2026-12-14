import type { PermissionRule } from "../engine/permissions.ts";
import type { RegisteredTool } from "./types.ts";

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
