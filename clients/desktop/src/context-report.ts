import { HOST_CAPABILITY_AGENT_CONTEXT_REPORT } from "../../../src/host/capabilities.ts";
import { parseContextReportRequest } from "../../../src/host/context-report.ts";
import { CATEGORY_ORDER, CONTEXT_PAGE_MAX_LIST_LENGTH, CONTEXT_SUMMARY_MAX_GROUPS } from "../../../src/core-extensions/context/context-data.ts";
import { TOOL_OFF_REASONS } from "../../../src/tools/availability.ts";
import type { ContextReportResult } from "../../ui/src/protocol/context-report.ts";
import type { Exchange } from "./message-sessions.ts";

export async function requestContextReport(exchange: Exchange, agentId: unknown, input: unknown): Promise<ContextReportResult> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, kind: "invalid" };
    const request = parseContextReportRequest({ ...input, type: "get_context_report", agent_id: agentId });
    if (request === undefined) return { ok: false, kind: "invalid" };
    try {
        const identity = await exchange({ type: "host_identity" });
        if (typeof identity !== "object" || identity === null || Array.isArray(identity)) return { ok: false, kind: "unavailable" };
        const host = identity as Record<string, unknown>;
        if (host.type !== "host_identity" || !Array.isArray(host.capabilities)) return { ok: false, kind: "unsupported" };
        if (!host.capabilities.includes(HOST_CAPABILITY_AGENT_CONTEXT_REPORT)) return { ok: false, kind: "unsupported" };
        const response = await exchange(request);
        if (typeof response !== "object" || response === null || Array.isArray(response)) return { ok: false, kind: "unavailable" };
        const result = response as Record<string, unknown>;
        if (result.type === "context_report_failed" && (result.reason === "stale" || result.reason === "unavailable")) return { ok: false, kind: result.reason };
        if (result.type !== "context_report" || result.part !== request.part || typeof result.snapshot !== "string" || result.snapshot.length > 128
            || Buffer.byteLength(JSON.stringify(result), "utf8") > 32768) return { ok: false, kind: "unavailable" };
        if (request.part === "summary") {
            if (typeof result.projection_available !== "boolean" || !Array.isArray(result.categories) || result.categories.length > CATEGORY_ORDER.length
                || !result.categories.every(validCategory) || !validInventory(result.inventory)) return { ok: false, kind: "unavailable" };
        } else {
            if (result.snapshot !== request.snapshot || !Array.isArray(result.items) || result.items.length > 40
                || !result.items.every(validItem)) return { ok: false, kind: "unavailable" };
            if (result.next !== undefined) {
                const next = result.next as Record<string, unknown> | null;
                if (next === null || typeof next !== "object" || !Number.isSafeInteger(next.component) || (next.component as number) < 0
                    || !Number.isSafeInteger(next.part) || (next.part as number) < 0) return { ok: false, kind: "unavailable" };
            }
        }
        return { ok: true, ...result } as ContextReportResult;
    } catch {
        return { ok: false, kind: "unavailable" };
    }
}

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonnegative(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function validCategory(value: unknown): boolean {
    return record(value) && typeof value.label === "string" && (CATEGORY_ORDER as readonly string[]).includes(value.label)
        && nonnegative(value.tokens) && Number.isSafeInteger(value.count) && (value.count as number) >= 0;
}

function validInventory(value: unknown): boolean {
    if (value === undefined) return true;
    if (!record(value)) return false;
    for (const key of ["extension_tools", "custom_agents", "tools", "tool_groups_omitted"]) {
        if (value[key] !== undefined && !wholeNumber(value[key])) return false;
    }
    return value.tool_groups === undefined || (Array.isArray(value.tool_groups)
        && value.tool_groups.length <= CONTEXT_SUMMARY_MAX_GROUPS && value.tool_groups.every(validToolGroup));
}

function wholeNumber(value: unknown): boolean {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

function boundedText(value: unknown): boolean {
    return typeof value === "string" && value.length <= 512;
}

function agentNames(value: unknown): boolean {
    return Array.isArray(value) && value.length <= CONTEXT_PAGE_MAX_LIST_LENGTH && value.every(boundedText);
}

function validToolGroup(value: unknown): boolean {
    return record(value) && boundedText(value.key) && boundedText(value.name)
        && (value.kind === "core" || value.kind === "extension" || value.kind === "mcp")
        && wholeNumber(value.start) && wholeNumber(value.always) && wholeNumber(value.estimatedTokens)
        && (value.onDemand === undefined || wholeNumber(value.onDemand))
        && Array.isArray(value.off) && value.off.length <= TOOL_OFF_REASONS.length && value.off.every(validOffTools);
}

function validOffTools(value: unknown): boolean {
    return record(value) && (TOOL_OFF_REASONS as readonly unknown[]).includes(value.reason)
        && wholeNumber(value.count) && (value.agents === undefined || agentNames(value.agents));
}

function validItem(value: unknown): boolean {
    if (!record(value) || typeof value.name !== "string" || value.name.length > 512 || !nonnegative(value.estimatedTokens)) return false;
    for (const key of ["scope", "path", "kind", "id", "owner", "source", "description", "group", "groupName", "groupKind", "state", "reason"]) {
        if (value[key] !== undefined && (typeof value[key] !== "string" || (value[key] as string).length > 512)) return false;
    }
    if (value.agents !== undefined && !agentNames(value.agents)) return false;
    for (const key of ["bytes", "count"]) {
        if (value[key] !== undefined && !nonnegative(value[key])) return false;
    }
    for (const key of ["imported", "truncated"]) {
        if (value[key] !== undefined && typeof value[key] !== "boolean") return false;
    }
    return true;
}
