import { readSessionReversePage } from "../../store/session-reverse-page.ts";
import {
    decodeSubagentHistoryCursor,
    encodeSubagentHistoryCursor,
    encodeSubagentRequestCursor,
    encodeSubagentRequestsCursor,
} from "../../tools/subagent-cursor.ts";
import type { ReadSubagentEffect, ToolOutput } from "../../tools/types.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { asyncChildStatus, type RegisteredAgentEntry, type RegisteredAgentSummary } from "./support.ts";
import { isDirectAsyncChild } from "./child-ownership.ts";

const REQUEST_PAGE_CHARACTERS = 16 * 1024;
const REQUEST_LIST_LIMIT = 40;

function errorOutput(code: string): ToolOutput {
    return { kind: "output", isError: true, output: JSON.stringify({ error: code }) };
}

export async function localReadSubagent(reg: AgentRegistry, parentId: string, effect: ReadSubagentEffect): Promise<ToolOutput> {
    if (effect.limit !== undefined && (!Number.isSafeInteger(effect.limit) || effect.limit < 1)) {
        return errorOutput("invalid_limit");
    }
    if (effect.requestsOffset !== undefined && (effect.cursor !== undefined || effect.requestId !== undefined)) {
        return errorOutput("invalid_request");
    }
    if ((effect.requestsOffset !== undefined && (!Number.isSafeInteger(effect.requestsOffset) || effect.requestsOffset < 0))
        || (effect.requestOffset !== undefined && (!Number.isSafeInteger(effect.requestOffset) || effect.requestOffset < 0))
        || (effect.requestOffset !== undefined && effect.requestId === undefined)) {
        return errorOutput("invalid_offset");
    }
    const child = reg.agents.get(effect.subagentId);
    if (child !== undefined) return readChild(reg, parentId, effect, child);
    if (reg.storedPeers === undefined) return errorOutput("not_found");
    return reg.storedPeers.withTarget(effect.subagentId, async (summary) => {
        const resident = reg.agents.get(effect.subagentId);
        return readChild(reg, parentId, effect, resident, summary);
    });
}

async function readChild(reg: AgentRegistry, parentId: string, effect: ReadSubagentEffect, child?: RegisteredAgentEntry, summary?: RegisteredAgentSummary): Promise<ToolOutput> {
    if (child === undefined && summary === undefined) return errorOutput("not_found");
    const owner = child?.parentId ?? summary?.parent_id;
    const kind = child?.kind ?? summary?.kind;
    if (!isDirectAsyncChild(parentId, kind, owner)) return errorOutput("not_found");
    const agent = child?.agent;
    if (effect.requestId !== undefined) {
        const request = agent?.pendingRequest(effect.requestId);
        if (request === undefined) return errorOutput("gone");
        const text = JSON.stringify(request.type === "tool_approval" ? request.toolCall.input : request);
        const offset = effect.requestOffset ?? 0;
        if (offset > text.length) return errorOutput("invalid_offset");
        const end = Math.min(offset + REQUEST_PAGE_CHARACTERS, text.length);
        return {
            kind: "output", isError: false,
            output: JSON.stringify({
                request_id: effect.requestId,
                type: request.type,
                ...(request.type === "tool_approval" ? {
                    tool: request.toolCall.name,
                    restricted_choices: request.restrictedChoices === true,
                    review_denied: request.review?.decision === "deny",
                } : {}),
                text: text.slice(offset, end),
                total_length: text.length,
                next: encodeSubagentRequestCursor(end < text.length ? end : null),
            }),
        };
    }
    const path = child?.store.path ?? summary!.session_path;
    if (effect.requestsOffset !== undefined) {
        const pending = agent?.pendingRequestPage(effect.requestsOffset, REQUEST_LIST_LIMIT) ?? null;
        const question = reg.childQuestions?.get(parentId, effect.subagentId);
        const childStatus = child === undefined ? null : asyncChildStatus(child, false);
        const status = child === undefined ? null
            : question !== undefined && childStatus !== "failed" && childStatus !== "unavailable" ? "waiting" : childStatus;
        return {
            kind: "output", isError: false,
            output: JSON.stringify({
                status,
                pending_requests: pending === null ? null : {
                    requests: pending.requests.map(({ id, type }) => ({ request_id: id, type })),
                    next: encodeSubagentRequestsCursor(pending.nextOffset),
                },
            }),
        };
    }
    const historyCursor = effect.cursor === undefined ? undefined : decodeSubagentHistoryCursor(effect.cursor);
    if (effect.cursor !== undefined && historyCursor === undefined) return errorOutput("invalid_cursor");
    const page = await readSessionReversePage(path, historyCursor, 64 * 1024, Math.min(effect.limit ?? 40, 40));
    if (page.kind === "restart_from_latest") return errorOutput("restart_from_latest");
    const latestEntry = page.records.find(({ record }) => record.type === "message" || record.type === "turn_start" || record.type === "rewind");
    const latestMessage = latestEntry?.record.message as Record<string, unknown> | undefined;
    const interrupted = effect.cursor === undefined && latestMessage?.role === "assistant" && latestMessage.stopReason === "aborted";
    const question = reg.childQuestions?.get(parentId, effect.subagentId);
    const pendingPage = agent?.pendingRequestPage(0, REQUEST_LIST_LIMIT) ?? null;
    const childStatus = child === undefined ? null : asyncChildStatus(child, interrupted);
    const status = child === undefined ? (interrupted ? "interrupted" : null)
        : question !== undefined && childStatus !== "failed" && childStatus !== "unavailable" ? "waiting" : childStatus;
    const result = {
        status,
        current_tool: agent?.activeTool ?? null,
        pending_requests: pendingPage === null ? null : {
            requests: pendingPage.requests.map(({ id, type }) => ({ request_id: id, type })),
            next: encodeSubagentRequestsCursor(pendingPage.nextOffset),
        },
        question: question === undefined ? null : { request_id: question.requestId, question: question.question },
        history: {
            records: page.records.map(({ record, ...rest }) => {
                const { parentApprovalAnswers: _parentApprovalAnswers, ...visible } = record;
                return { ...rest, record: visible };
            }),
            oversized: page.oversized,
            next: page.next === undefined ? null : encodeSubagentHistoryCursor(page.next),
        },
    };
    return { kind: "output", isError: false, output: JSON.stringify(result) };
}
