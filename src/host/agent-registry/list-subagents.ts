import type { ListSubagentsEffect } from "../../tools/types.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { isDirectAsyncChild } from "./child-ownership.ts";
import { asyncChildStatus, entryIsLive } from "./support.ts";

export const SUBAGENT_LIST_LIMIT = 40;

export interface SubagentListRow {
    readonly id: string;
    readonly name?: string;
    readonly live: boolean;
    readonly status: "idle" | "working" | "waiting" | "finished" | "failed" | "interrupted" | "unavailable";
    readonly resident?: boolean;
}

export interface SubagentListPage {
    readonly children: readonly SubagentListRow[];
    readonly nextCursor: string | null;
    readonly total: number;
}

export function subagentListLimit(effect: ListSubagentsEffect): number | undefined {
    if (effect.limit !== undefined && (!Number.isSafeInteger(effect.limit) || effect.limit < 1)) return undefined;
    if (effect.cursor !== undefined && (typeof effect.cursor !== "string" || effect.cursor.length === 0 || effect.cursor.length > 1024)) return undefined;
    return Math.min(effect.limit ?? SUBAGENT_LIST_LIMIT, SUBAGENT_LIST_LIMIT);
}

export function addSubagentRow(rows: SubagentListRow[], row: SubagentListRow, capacity: number): void {
    const existing = rows.findIndex((candidate) => candidate.id === row.id);
    if (existing !== -1) {
        if (row.resident && !rows[existing]!.resident) rows[existing] = row;
        return;
    }
    const index = rows.findIndex((candidate) => candidate.id > row.id);
    if (index === -1) {
        if (rows.length < capacity) rows.push(row);
    } else {
        rows.splice(index, 0, row);
        if (rows.length > capacity) rows.pop();
    }
}

export function subagentPage(rows: SubagentListRow[], limit: number, total: number, more = false): SubagentListPage {
    const hasMore = more || rows.length > limit;
    const children = rows.slice(0, limit);
    return { children, nextCursor: hasMore && children.length > 0 ? children[children.length - 1]!.id : null, total };
}

export async function localListSubagents(reg: AgentRegistry, parentId: string, effect: ListSubagentsEffect): Promise<SubagentListPage> {
    const limit = subagentListLimit(effect);
    if (limit === undefined) throw new Error("Invalid subagent listing cursor or limit");
    const stored = await reg.storedPeers?.list() ?? [];
    const rows: SubagentListRow[] = [];
    let total = 0;
    for (const [id, entry] of reg.agents) {
        if (!isDirectAsyncChild(parentId, entry.kind, entry.parentId)) continue;
        total += 1;
        if (effect.cursor !== undefined && id <= effect.cursor) continue;
        const status = asyncChildStatus(entry);
        const waiting = status !== "failed" && status !== "unavailable" && reg.childQuestions?.get(parentId, id) !== undefined;
        addSubagentRow(rows, { id, ...(entry.identity?.name === undefined ? {} : { name: entry.identity.name }), live: entryIsLive(entry), status: waiting ? "waiting" : status, resident: true }, limit + 1);
    }
    for (const summary of stored) {
        if (reg.agents.has(summary.id) || !isDirectAsyncChild(parentId, summary.kind, summary.parent_id)) continue;
        total += 1;
        if (effect.cursor !== undefined && summary.id <= effect.cursor) continue;
        addSubagentRow(rows, { id: summary.id, ...(summary.name === undefined ? {} : { name: summary.name }), live: false, status: "unavailable" }, limit + 1);
    }
    return subagentPage(rows, limit, total);
}
