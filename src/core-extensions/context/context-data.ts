import type { ContextMeasurement, ContextProjectionComponent } from "../../engine/context-measurement.ts";

export const CONTEXT_PAGE_MAX_ITEMS = 40;
export const CONTEXT_PAGE_MAX_WIRE_BYTES = 32 * 1024;
export const CONTEXT_PAGE_WIRE_RESERVE_BYTES = 2 * 1024;
export const CONTEXT_PAGE_MAX_BYTES = CONTEXT_PAGE_MAX_WIRE_BYTES - CONTEXT_PAGE_WIRE_RESERVE_BYTES;
export const CONTEXT_PAGE_MAX_STRING_LENGTH = 512;

export const CATEGORY_ORDER = [
    "Instructions", "Skills", "System tools", "Messages", "System prompt", "Extension tools", "Custom agents",
] as const;

export const INVENTORY_PARTS = ["extension-tool-inventory", "custom-agent-inventory"] as const;

export type ContextCategory = typeof CATEGORY_ORDER[number];
export type ContextInventoryPart = typeof INVENTORY_PARTS[number];
export type ContextPagePart = ContextCategory | ContextInventoryPart | "instruction-files" | "large-reads";

export interface ContextInventoryItem {
    readonly name: string;
    readonly description?: string;
    readonly owner?: string;
}

export interface ContextInventory {
    readonly extensionTools?: readonly ContextInventoryItem[];
    readonly customAgents?: readonly ContextInventoryItem[];
}

export interface ContextInventorySummary {
    readonly extension_tools?: number;
    readonly custom_agents?: number;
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
    if (inventory?.extensionTools === undefined && inventory?.customAgents === undefined) return undefined;
    return {
        ...(inventory.extensionTools === undefined ? {} : { extension_tools: inventory.extensionTools.length }),
        ...(inventory.customAgents === undefined ? {} : { custom_agents: inventory.customAgents.length }),
    };
}

function boundedString(value: string): string {
    const prefix = value.slice(0, CONTEXT_PAGE_MAX_STRING_LENGTH);
    return prefix.length > 0 && /[\uD800-\uDBFF]/.test(prefix[prefix.length - 1]!)
        ? prefix.slice(0, -1) : prefix;
}

function boundedItem(item: ContextPageItem): ContextPageItem {
    let truncated = false;
    const result: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(item)) {
        if (typeof value === "string") {
            const bounded = boundedString(value);
            truncated ||= bounded.length !== value.length;
            result[key] = bounded;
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
    if (part === "extension-tool-inventory") return pageInventory(inventory?.extensionTools, cursor);
    if (part === "custom-agent-inventory") return pageInventory(inventory?.customAgents, cursor);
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

function pageInventory(
    source: readonly ContextInventoryItem[] | undefined,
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
        const entry = items[current]!;
        const item = boundedItem({
            name: entry.name, estimatedTokens: 0,
            ...(entry.description === undefined ? {} : { description: entry.description }),
            ...(entry.owner === undefined ? {} : { owner: entry.owner }),
        });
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
