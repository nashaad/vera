import { createHash, randomUUID } from "node:crypto";
import {
    CATEGORY_ORDER, INVENTORY_PARTS, pageContext, summarizeContext, summarizeInventory,
    type ContextCategorySummary, type ContextInventory, type ContextInventoryPart, type ContextInventorySummary,
    type ContextPageCursor, type ContextPageItem, type ContextPagePart,
} from "../core-extensions/context/context-data.ts";
import type { ContextMeasurement } from "../engine/context-measurement.ts";

export interface ContextReportSource {
    readonly measurement: ContextMeasurement;
    readonly sequence: number;
    readonly inventory?: () => ContextInventory | undefined | Promise<ContextInventory | undefined>;
}

const processToken = randomUUID();

export type ContextReportRequest =
    | { readonly type: "get_context_report"; readonly agent_id: string; readonly part: "summary" }
    | { readonly type: "get_context_report"; readonly agent_id: string; readonly part: ContextPagePart; readonly snapshot: string; readonly cursor?: ContextPageCursor };

export type ContextReportResponse =
    | { readonly type: "context_report"; readonly part: "summary"; readonly snapshot: string; readonly projection_available: boolean; readonly categories: readonly ContextCategorySummary[]; readonly inventory?: ContextInventorySummary }
    | { readonly type: "context_report"; readonly part: ContextPagePart; readonly snapshot: string; readonly items: readonly ContextPageItem[]; readonly next?: ContextPageCursor }
    | { readonly type: "context_report_failed"; readonly reason: "stale" | "unavailable" };

export function parseContextReportRequest(value: Record<string, unknown>): ContextReportRequest | undefined {
    if (value.type !== "get_context_report" || typeof value.agent_id !== "string"
        || value.agent_id.length === 0 || value.agent_id.length > 256 || value.agent_id.includes("\0")) return undefined;
    if (value.part === "summary") {
        return value.snapshot === undefined && value.cursor === undefined
            ? { type: value.type, agent_id: value.agent_id, part: value.part } : undefined;
    }
    if (typeof value.part !== "string" || !([...CATEGORY_ORDER, ...INVENTORY_PARTS, "instruction-files", "large-reads"] as readonly string[]).includes(value.part)
        || typeof value.snapshot !== "string" || value.snapshot.length === 0 || value.snapshot.length > 128) return undefined;
    let cursor: ContextPageCursor | undefined;
    if (value.cursor !== undefined) {
        if (typeof value.cursor !== "object" || value.cursor === null || Array.isArray(value.cursor)) return undefined;
        const candidate = value.cursor as Record<string, unknown>;
        if (!Number.isSafeInteger(candidate.component) || (candidate.component as number) < 0
            || !Number.isSafeInteger(candidate.part) || (candidate.part as number) < 0) return undefined;
        cursor = { component: candidate.component as number, part: candidate.part as number };
    }
    return { type: value.type, agent_id: value.agent_id, part: value.part as ContextPagePart, snapshot: value.snapshot, ...(cursor === undefined ? {} : { cursor }) };
}

function inventoryList(inventory: ContextInventory | undefined, part: ContextInventoryPart): readonly unknown[] | undefined {
    if (part === "tool-inventory") return inventory?.tools;
    return part === "extension-tool-inventory" ? inventory?.extensionTools : inventory?.customAgents;
}

export async function contextReport(request: ContextReportRequest, source: ContextReportSource | undefined): Promise<ContextReportResponse> {
    if (source === undefined) return { type: "context_report_failed", reason: "unavailable" };
    const id = createHash("sha256").update(request.agent_id).digest("hex").slice(0, 16);
    const snapshot = `${processToken}:${id}:${source.sequence}`;
    if (request.part === "summary") {
        let inventory: ContextInventory | undefined;
        try {
            inventory = await source.inventory?.();
        } catch {
            inventory = undefined;
        }
        return {
            type: "context_report", part: "summary", snapshot,
            projection_available: source.measurement.projection !== undefined,
            categories: summarizeContext(source.measurement),
            ...(inventory === undefined ? {} : { inventory: summarizeInventory(inventory) }),
        };
    }
    if (snapshot !== request.snapshot) return { type: "context_report_failed", reason: "stale" };
    let inventory: ContextInventory | undefined;
    if ((INVENTORY_PARTS as readonly string[]).includes(request.part)) {
        try {
            inventory = await source.inventory?.();
        } catch {
            inventory = undefined;
        }
        if (inventoryList(inventory, request.part as ContextInventoryPart) === undefined) {
            return { type: "context_report_failed", reason: "unavailable" };
        }
    }
    const result: ContextReportResponse = { type: "context_report", part: request.part, snapshot, ...pageContext(source.measurement, request.part, request.cursor, inventory) };
    return Buffer.byteLength(JSON.stringify(result), "utf8") <= 32768 ? result : { type: "context_report_failed", reason: "unavailable" };
}
