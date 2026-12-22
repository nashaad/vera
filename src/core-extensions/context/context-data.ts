import type { ContextMeasurement, ContextProjectionComponent } from "../../engine/context-measurement.ts";
import type { ToolOffReason } from "../../tools/availability.ts";

export const CONTEXT_PAGE_MAX_ITEMS = 40;
export const CONTEXT_PAGE_MAX_WIRE_BYTES = 32 * 1024;
export const CONTEXT_PAGE_WIRE_RESERVE_BYTES = 2 * 1024;
export const CONTEXT_PAGE_MAX_BYTES = CONTEXT_PAGE_MAX_WIRE_BYTES - CONTEXT_PAGE_WIRE_RESERVE_BYTES;
export const CONTEXT_PAGE_MAX_STRING_LENGTH = 512;
export const CONTEXT_PAGE_MAX_LIST_LENGTH = 8;
export const CONTEXT_SUMMARY_MAX_GROUPS = 100;
export const CONTEXT_SUMMARY_GROUPS_MAX_BYTES = 16 * 1024;

export const CATEGORY_ORDER = [
    "Instructions", "Skills", "System tools", "Messages", "System prompt", "Extension tools", "Custom agents",
] as const;

export const INVENTORY_PARTS = ["extension-tool-inventory", "custom-agent-inventory", "tool-inventory"] as const;

export type ContextCategory = typeof CATEGORY_ORDER[number];
export type ContextInventoryPart = typeof INVENTORY_PARTS[number];
export type ContextPagePart = ContextCategory | ContextInventoryPart | "instruction-files" | "large-reads";

export interface ContextInventoryItem {
    readonly name: string;
    readonly description?: string;
    readonly owner?: string;
}

export type ContextToolGroupKind = "core" | "extension" | "mcp";
export type ContextToolState = "always" | "on_demand" | "off";

/** One tool of the session, offered or not. A group is its kind and key together. */
export interface ContextToolItem {
    readonly name: string;
    readonly estimatedTokens: number;
    readonly group: string;
    readonly groupName: string;
    readonly groupKind: ContextToolGroupKind;
    readonly state: ContextToolState;
    readonly reason?: ToolOffReason;
    /** The agents that decided the reason, when agents did. */
    readonly agents?: readonly string[];
}

export interface ContextToolGroupOff {
    readonly reason: ToolOffReason;
    readonly count: number;
    /** The agents that decided the reason, when agents did. */
    readonly agents?: readonly string[];
}

/** A group's totals, so a client can list groups without reading their tools. */
export interface ContextToolGroup {
    readonly key: string;
    readonly name: string;
    readonly kind: ContextToolGroupKind;
    /** Where the group's first tool sits in the `tool-inventory` list. */
    readonly start: number;
    /** Tools offered on every request, and their size. */
    readonly always: number;
    readonly estimatedTokens: number;
    /** Tools listed only after the session loads their group. Absent when none. */
    readonly onDemand?: number;
    readonly off: readonly ContextToolGroupOff[];
}

export interface ContextInventory {
    readonly tools?: readonly ContextToolItem[];
    readonly extensionTools?: readonly ContextInventoryItem[];
    readonly customAgents?: readonly ContextInventoryItem[];
}

export interface ContextInventorySummary {
    readonly extension_tools?: number;
    readonly custom_agents?: number;
    readonly tools?: number;
    readonly tool_groups?: readonly ContextToolGroup[];
    readonly tool_groups_omitted?: number;
}

export interface ContextCategorySummary {
    readonly label: ContextCategory;
    readonly tokens: number;
    readonly count: number;
}

export interface ContextPageCursor {
    readonly component: number;
    readonly part: number;
}

export interface ContextPageItem {
    readonly name: string;
    readonly description?: string;
    readonly estimatedTokens: number;
    readonly scope?: string;
    readonly path?: string;
    readonly bytes?: number;
    readonly imported?: boolean;
    readonly kind?: ContextProjectionComponent["kind"];
    readonly id?: string;
    readonly owner?: string;
    readonly source?: string;
    readonly count?: number;
    readonly truncated?: boolean;
    readonly group?: string;
    readonly groupName?: string;
    readonly groupKind?: ContextToolGroupKind;
    readonly state?: ContextToolState;
    readonly reason?: ToolOffReason;
    readonly agents?: readonly string[];
}

export interface ContextDataPage {
    readonly items: readonly ContextPageItem[];
    readonly next?: ContextPageCursor;
}

export const INSTRUCTION_IDS = new Set([
    "core.user-instructions", "core.user-rules", "core.project-rules",
    "core.project-instructions", "core.memory", "core.agent-instructions",
]);

export interface ContextCategoryComponent {
    readonly kind: ContextProjectionComponent["kind"];
    readonly id: string;
    readonly owner?: string;
    readonly estimatedTokens: number;
}

export function categoryLabel(component: ContextCategoryComponent): ContextCategory {
    if (component.kind === "message") return "Messages";
    if (INSTRUCTION_IDS.has(component.id)) return "Instructions";
    if (component.kind === "tool_schema") {
        return component.owner === "core" || component.owner === "engine"
            ? "System tools" : "Extension tools";
    }
    if (component.id === "core.subagents") return "System prompt";
    if (component.id === "host.skills") return "Skills";
    return "System prompt";
}

export function groupContext<T extends ContextCategoryComponent>(
    components: readonly T[],
    includeComponents: boolean,
): readonly (ContextCategorySummary & { readonly components: T[] })[] {
    const grouped = new Map<ContextCategory, { tokens: number; count: number; components: T[] }>();
    for (const component of components) {
        const label = categoryLabel(component);
        const current = grouped.get(label) ?? { tokens: 0, count: 0, components: [] };
        current.tokens += component.estimatedTokens;
        current.count += 1;
        if (includeComponents) current.components.push(component);
        grouped.set(label, current);
    }
    return CATEGORY_ORDER.flatMap((label) => {
        const value = grouped.get(label);
        return value === undefined ? [] : [{ label, ...value }];
    });
}

export function summarizeContext(measurement: ContextMeasurement): readonly ContextCategorySummary[] {
    return groupContext(measurement.projection?.components ?? [], false)
        .map(({ label, tokens, count }) => ({ label, tokens, count }));
}

export function summarizeInventory(inventory: ContextInventory | undefined): ContextInventorySummary | undefined {
    if (inventory?.extensionTools === undefined && inventory?.customAgents === undefined && inventory?.tools === undefined) {
        return undefined;
    }
    return {
        ...(inventory.extensionTools === undefined ? {} : { extension_tools: inventory.extensionTools.length }),
        ...(inventory.customAgents === undefined ? {} : { custom_agents: inventory.customAgents.length }),
        ...(inventory.tools === undefined ? {} : { tools: inventory.tools.length, ...summarizeToolGroups(inventory.tools) }),
    };
}

function boundedString(value: string): string {
    const prefix = value.slice(0, CONTEXT_PAGE_MAX_STRING_LENGTH);
    return prefix.length > 0 && /[\uD800-\uDBFF]/.test(prefix[prefix.length - 1]!)
        ? prefix.slice(0, -1) : prefix;
}

function boundedItem(item: ContextPageItem): ContextPageItem {
    let truncated = false;
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(item)) {
        if (typeof value === "string") {
            const bounded = boundedString(value);
            truncated ||= bounded.length !== value.length;
            result[key] = bounded;
        } else if (Array.isArray(value)) {
            result[key] = value.slice(0, CONTEXT_PAGE_MAX_LIST_LENGTH).map(boundedString);
            truncated ||= value.length > CONTEXT_PAGE_MAX_LIST_LENGTH;
        } else {
            result[key] = value;
        }
    }
    if (truncated) result.truncated = true;
    return result as unknown as ContextPageItem;
}

export function pageContext(
    measurement: ContextMeasurement,
    part: ContextPagePart,
    cursor?: ContextPageCursor,
    inventory?: ContextInventory,
): ContextDataPage {
    if (part === "extension-tool-inventory") return pageInventory(inventory?.extensionTools?.map(listedItem), cursor);
    if (part === "custom-agent-inventory") return pageInventory(inventory?.customAgents?.map(listedItem), cursor);
    if (part === "tool-inventory") return pageInventory(inventory?.tools, cursor);
    const components = measurement.projection?.components ?? [];
    let componentIndex = cursor?.component ?? 0;
    let partIndex = cursor?.part ?? 0;
    if (!Number.isSafeInteger(componentIndex) || componentIndex < 0
        || !Number.isSafeInteger(partIndex) || partIndex < 0) {
        throw new RangeError("Invalid context page cursor");
    }
    const items: ContextPageItem[] = [];
    while (componentIndex < components.length) {
        const component = components[componentIndex]!;
        const matches = part === "instruction-files"
            ? categoryLabel(component) === "Instructions"
            : part === "large-reads"
                ? component.kind === "message" && component.estimatedTokens >= 4096
                : categoryLabel(component) === part;
        if (!matches) {
            componentIndex += 1;
            partIndex = 0;
            continue;
        }
        const parts = part === "instruction-files" ? component.parts : undefined;
        const partCount = part === "instruction-files" ? (parts?.length ?? 0) : 1;
        if (partIndex >= partCount) {
            componentIndex += 1;
            partIndex = 0;
            continue;
        }
        const detail = parts?.[partIndex];
        const item = boundedItem(detail === undefined
            ? {
                name: component.displayName, estimatedTokens: component.estimatedTokens,
                kind: component.kind, id: component.id, owner: component.owner,
                source: component.source, count: component.count,
            }
            : {
                name: detail.displayName, estimatedTokens: detail.estimatedTokens,
                scope: detail.scope, id: detail.id,
                ...(/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(detail.id) ? { path: detail.id } : {}),
                bytes: detail.bytes, imported: detail.imported === true,
            });
        const next = { component: componentIndex, part: partIndex };
        if (items.length >= CONTEXT_PAGE_MAX_ITEMS || Buffer.byteLength(JSON.stringify({ items: [...items, item], next }), "utf8") > CONTEXT_PAGE_MAX_BYTES) {
            return { items, next };
        }
        items.push(item);
        partIndex += 1;
        if (partIndex >= partCount) {
            componentIndex += 1;
            partIndex = 0;
        }
    }
    return { items };
}

// The list arrives with each group's tools together, in the order groups are shown.
function summarizeToolGroups(
    tools: readonly ContextToolItem[],
): Pick<ContextInventorySummary, "tool_groups" | "tool_groups_omitted"> {
    const groups: ContextToolGroup[] = [];
    let bytes = 0;
    let omitted = 0;
    let start = 0;
    while (start < tools.length) {
        let end = start + 1;
        while (end < tools.length && sameToolGroup(tools[start]!, tools[end]!)) end += 1;
        const group = summarizeToolGroup(tools.slice(start, end), start);
        bytes += Buffer.byteLength(JSON.stringify(group), "utf8") + 1;
        const fits = omitted === 0 && groups.length < CONTEXT_SUMMARY_MAX_GROUPS && bytes <= CONTEXT_SUMMARY_GROUPS_MAX_BYTES;
        if (fits) groups.push(group);
        else omitted += 1;
        start = end;
    }
    return { tool_groups: groups, ...(omitted === 0 ? {} : { tool_groups_omitted: omitted }) };
}

export function sameToolGroup(left: ContextToolItem, right: ContextToolItem): boolean {
    return left.groupKind === right.groupKind && left.group === right.group;
}

function summarizeToolGroup(tools: readonly ContextToolItem[], start: number): ContextToolGroup {
    const first = tools[0]!;
    const always = tools.filter((tool) => tool.state === "always");
    const onDemand = tools.filter((tool) => tool.state === "on_demand").length;
    return {
        key: boundedString(first.group),
        name: boundedString(first.groupName),
        kind: first.groupKind,
        start,
        always: always.length,
        estimatedTokens: always.reduce((total, tool) => total + tool.estimatedTokens, 0),
        ...(onDemand === 0 ? {} : { onDemand }),
        off: summarizeOffTools(tools),
    };
}

function summarizeOffTools(tools: readonly ContextToolItem[]): readonly ContextToolGroupOff[] {
    const reasons = new Map<ToolOffReason, { count: number; agents: Set<string> }>();
    for (const tool of tools) {
        if (tool.reason === undefined) continue;
        const total = reasons.get(tool.reason) ?? { count: 0, agents: new Set<string>() };
        total.count += 1;
        for (const agent of tool.agents ?? []) total.agents.add(agent);
        reasons.set(tool.reason, total);
    }
    return [...reasons].map(([reason, { count, agents }]) => ({
        reason,
        count,
        ...(agents.size === 0 ? {} : { agents: [...agents].slice(0, CONTEXT_PAGE_MAX_LIST_LENGTH).map(boundedString) }),
    }));
}

function listedItem(entry: ContextInventoryItem): ContextPageItem {
    return {
        name: entry.name, estimatedTokens: 0,
        ...(entry.description === undefined ? {} : { description: entry.description }),
        ...(entry.owner === undefined ? {} : { owner: entry.owner }),
    };
}

function pageInventory(
    source: readonly ContextPageItem[] | undefined,
    cursor?: ContextPageCursor,
): ContextDataPage {
    const items = source ?? [];
    const index = cursor?.component ?? 0;
    const partIndex = cursor?.part ?? 0;
    if (!Number.isSafeInteger(index) || index < 0 || partIndex !== 0) {
        throw new RangeError("Invalid inventory page cursor");
    }
    const page: ContextPageItem[] = [];
    let current = index;
    while (current < items.length) {
        const item = boundedItem(items[current]!);
        const next = { component: current, part: 0 };
        if (page.length >= CONTEXT_PAGE_MAX_ITEMS
            || Buffer.byteLength(JSON.stringify({ items: [...page, item], next }), "utf8") > CONTEXT_PAGE_MAX_BYTES) {
            return { items: page, next };
        }
        page.push(item);
        current += 1;
    }
    return { items: page };
}
