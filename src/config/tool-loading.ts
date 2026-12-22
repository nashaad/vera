import type { ToolLoadingPatch } from "../host/tool-settings.ts";

/**
 * Every value the `tool_loading` setting accepts. `on_demand` joins this list
 * when on-demand loading lands; until then a save naming it is refused.
 */
export const TOOL_LOADING_VALUES = ["always", "off"] as const;

export type ToolLoadingValue = typeof TOOL_LOADING_VALUES[number];

export function isToolLoadingValue(value: unknown): value is ToolLoadingValue {
    return (TOOL_LOADING_VALUES as readonly unknown[]).includes(value);
}

/** The two config keys that say which tools load. */
export interface ToolLoadingSettings {
    readonly enabled_tools?: readonly string[];
    readonly tool_loading?: {
        readonly groups?: Readonly<Record<string, ToolLoadingValue>>;
        readonly tools?: Readonly<Record<string, ToolLoadingValue>>;
    };
}

export function isToolLoadingPatch(value: unknown): value is ToolLoadingPatch {
    if (!isObject(value)) return false;
    return Object.entries(value).every(([field, entries]) =>
        (field === "groups" || field === "tools")
        && isObject(entries)
        && Object.entries(entries).every(([name, setting]) =>
            name.trim().length > 0 && (setting === null || isToolLoadingValue(setting))));
}

/**
 * The settings after a patch, entry by entry. Both keys are always present, so
 * spreading the result over a config also removes a key that became empty.
 */
export function patchToolLoading(current: ToolLoadingSettings, patch: ToolLoadingPatch): ToolLoadingSettings {
    const groups = patchEntries(current.tool_loading?.groups, patch.groups);
    const tools = patchEntries(current.tool_loading?.tools, patch.tools);
    const toolLoading = {
        ...(groups === undefined ? {} : { groups }),
        ...(tools === undefined ? {} : { tools }),
    };
    return {
        enabled_tools: withoutResetTools(current.enabled_tools, patch.tools ?? {}),
        tool_loading: groups === undefined && tools === undefined ? undefined : toolLoading,
    };
}

// Built through a Map and fromEntries, so a name like "__proto__" stays an ordinary entry.
function patchEntries(
    current: Readonly<Record<string, ToolLoadingValue>> | undefined,
    patch: Readonly<Record<string, ToolLoadingValue | null>> | undefined,
): Record<string, ToolLoadingValue> | undefined {
    const entries = new Map(Object.entries(current ?? {}));
    for (const [name, setting] of Object.entries(patch ?? {})) {
        if (setting === null) entries.delete(name);
        else entries.set(name, setting);
    }
    return entries.size === 0 ? undefined : Object.fromEntries(entries);
}

// `enabled_tools` reads as an "always" entry, so resetting a tool has to take its name out too.
function withoutResetTools(
    enabled: readonly string[] | undefined,
    tools: Readonly<Record<string, ToolLoadingValue | null>>,
): readonly string[] | undefined {
    if (enabled === undefined) return undefined;
    const kept = enabled.filter((name) => !(Object.hasOwn(tools, name) && tools[name] === null));
    if (kept.length === enabled.length) return enabled;
    return kept.length === 0 ? undefined : kept;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
