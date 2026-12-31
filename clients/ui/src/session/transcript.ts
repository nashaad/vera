import { mergeModelSettingsReply } from "../models/settings.ts";
import { stopCauseText } from "../../../shared/stop-cause-text.ts";
import { toolFailed } from "../../../shared/tool-exit.ts";
import type { AgentRunStatus, Block, NoticeBlock, NoticeTone, Presentation, SessionWatch, ToolCall, ToolState } from "./model.ts";
import { MAX_FOLDER_REFUSALS, MAX_HISTORY_BLOCKS, MAX_IMAGE_REPLIES, MAX_WITHDRAWAL_EVENTS } from "./model.ts";
import { foldLive, keyFor, retryAfter } from "./live.ts";
import { EMPTY_TURN_TEXT, compactionNotice, failureText, failureTitle, substitutionText } from "./notices.ts";
import { addRequest, closeRequest } from "./requests.ts";
import { toolTitle } from "./toolTitle.ts";
import type { LiveMessage, PageInfo, SessionMessage, ToolResultEntry, WireEntry } from "./wire.ts";

// Where the last tool result landed, so the presentation stored after it can join the same call.
interface Paired {
    block: number;
    call: number;
}

// Stored history has no call ids, so a result pairs with the earliest unpaired call of the same tool.
export function entriesToBlocks(entries: readonly WireEntry[], prefix = "h"): Block[] {
    const blocks: Block[] = [];
    const paired: { last?: Paired } = {};
    entries.forEach((entry, index) => addEntry(blocks, entry, entryKey(entry, index, prefix), paired));
    return blocks.map(finishHistoryCall);
}

// Entries without an id are keyed by position, with a prefix per page so pages never collide.
function entryKey(entry: WireEntry, index: number, prefix: string): string {
    return "id" in entry && entry.id !== undefined ? entry.id : `${prefix}${index}`;
}

function timed(entry: WireEntry): { at?: number } {
    return "recordedAt" in entry && entry.recordedAt !== undefined ? { at: entry.recordedAt } : {};
}

function addEntry(blocks: Block[], entry: WireEntry, key: string, paired: { last?: Paired }): void {
    switch (entry.kind) {
        case "user":
            blocks.push({ kind: "user", key, text: entry.text, ...(entry.attachments === undefined ? {} : { attachments: entry.attachments }), ...(entry.forwardedFrom === undefined ? {} : { forwardedFrom: entry.forwardedFrom }), ...(entry.brief === undefined ? {} : { brief: entry.brief }), ...(entry.id === undefined ? {} : { entryId: entry.id }), ...timed(entry) });
            return;
        case "assistant":
            if (entry.text.trim().length > 0) blocks.push({ kind: "text", key, text: entry.text, ...(entry.id === undefined ? {} : { entryId: entry.id }), ...timed(entry) });
            return;
        case "reasoning":
            if (entry.text.trim().length > 0) {
                blocks.push({ kind: "thought", key, text: entry.text, live: false, ...(entry.id === undefined ? {} : { entryId: entry.id }), ...timed(entry) });
            }
            return;
        case "tool":
            joinOrStartGroup(blocks, key, { ...toolCall(entry.tool, entry.args), ...(entry.id === undefined ? {} : { entryId: entry.id }) }, timed(entry));
            return;
        case "tool_result":
            paired.last = pairResult(blocks, entry);
            return;
        case "presentation":
            if (paired.last !== undefined) attachPresentation(blocks, paired.last, entry.presentation);
            paired.last = undefined;
            return;
        case "error": {
            const failure = entry.modelFailure;
            const text = stopCauseText(entry.stopCause) ?? (failure === undefined
                ? entry.detail ?? (entry.outcome === "aborted" ? "Stopped." : "The turn failed.")
                : failureText(failure, entry.detail));
            const tone: NoticeTone = entry.outcome === "aborted" && failure === undefined ? "info" : "error";
            blocks.push({
                kind: "notice",
                key,
                tone,
                text,
                ...(failure === undefined ? {} : { title: failureTitle(failure) }),
                ...(failure?.resetsAt === undefined ? {} : { resetsAt: failure.resetsAt }),
                ...timed(entry),
            });
            return;
        }
        case "empty":
            blocks.push({ kind: "notice", key, tone: "info", text: EMPTY_TURN_TEXT, ...timed(entry) });
            return;
        case "model_substitution":
            blocks.push({
                kind: "substitution",
                key,
                text: substitutionText(entry.substitution),
                scope: entry.substitution.scope,
                source: "turn",
                ...timed(entry),
            });
            return;
        case "delivery": {
            const { delivery } = entry;
            blocks.push({
                kind: "delivery",
                key,
                deliveryId: delivery.deliveryId,
                sourceAgentId: delivery.sourceAgentId,
                deliveryKind: delivery.deliveryKind,
                text: delivery.content,
                fromExtension: delivery.fromExtension,
                fromProjectThread: delivery.fromProjectThread,
                ...(delivery.messageAll === undefined ? {} : { messageAll: delivery.messageAll }),
                ...timed(entry),
            });
            return;
        }
        case "harness":
            blocks.push({
                kind: "notice",
                key,
                tone: harnessTone(entry.tone),
                text: stopCauseText(entry.stopCause) ?? entry.text,
                ...timed(entry),
            });
            return;
        case "other":
            return;
    }
}

// Calls start as running so a result can find them; whatever no result claims is done.
function toolCall(tool: string, args: Readonly<Record<string, unknown>>): ToolCall {
    return { tool, title: toolTitle(tool, args), args, state: "running" };
}

function joinOrStartGroup(
    blocks: Block[],
    key: string,
    call: ToolCall,
    timing: { at?: number },
): void {
    const tail = blocks.at(-1);
    if (tail?.kind === "tools") {
        blocks[blocks.length - 1] = { ...tail, calls: [...tail.calls, call] };
        return;
    }
    blocks.push({ kind: "tools", key, calls: [call], active: false, ...timing });
}

function pairResult(blocks: Block[], entry: ToolResultEntry): Paired | undefined {
    const tail = blocks.at(-1);
    if (tail?.kind !== "tools") return undefined;
    const index = tail.calls.findIndex((call) => call.tool === entry.tool && call.state === "running");
    if (index === -1) return undefined;
    const withheld = entry.withheld === true || entry.classifierOutcome?.kind === "denied";
    const state: ToolState = withheld ? "withheld" : toolFailed({ exitCode: entry.exitCode, isError: entry.isError, withheld }) ? "failed" : "done";
    const calls = tail.calls.map((call, position): ToolCall =>
        position === index ? {
            ...call, state, output: entry.output, isError: entry.isError,
            ...(entry.exitCode === undefined ? {} : { exitCode: entry.exitCode }),
            ...(entry.classifierOutcome === undefined ? {} : { classifierOutcome: entry.classifierOutcome }),
        } : call);
    blocks[blocks.length - 1] = { ...tail, calls };
    return { block: blocks.length - 1, call: index };
}

function attachPresentation(blocks: Block[], at: Paired, presentation: Presentation): void {
    const block = blocks[at.block];
    if (block?.kind !== "tools") return;
    const calls = block.calls.map((call, position): ToolCall => (position === at.call ? { ...call, presentation } : call));
    blocks[at.block] = { ...block, calls };
}

function finishHistoryCall(block: Block): Block {
    if (block.kind !== "tools") return block;
    const calls = block.calls.map((call) => (call.state === "running" ? { ...call, state: "done" as const } : call));
    return { ...block, calls };
}

function harnessTone(tone: string): NoticeTone {
    return tone === "error" ? "error" : "info";
}

export function initialWatch(agentId: string): SessionWatch {
    return {
        agentId,
        phase: "attaching",
        loaded: false,
        history: [],
        live: [],
        status: "idle",
        hasOlder: false,
        loadingOlder: false,
        capabilities: [],
        queue: [],
        withdrawals: [],
        withdrawalNotices: [],
        images: [],
        requests: [],
    };
}

const TURN_MESSAGE_SAVE_FAILED_KEY = "turn-message-save-failed";

function saveFailure(live: readonly Block[]): NoticeBlock | undefined {
    const tail = live.at(-1);
    return tail?.kind === "notice" && tail.key === TURN_MESSAGE_SAVE_FAILED_KEY ? tail : undefined;
}

export function reduceWatch(state: SessionWatch, message: SessionMessage): SessionWatch {
    switch (message.type) {
        case "attach_failed":
            return { ...state, phase: "failed", error: attachFailure(message.reason), failedReason: message.reason };
        case "attached":
            return {
                ...state,
                phase: "attached",
                capabilities: message.capabilities ?? [],
                ...(message.background === undefined ? {} : { background: message.background }),
            };
        case "history": {
            const failure = state.status === "idle" && message.status === "working" ? undefined : saveFailure(state.live);
            // A live checkpoint carries no status; the turn's own updates end it.
            const status = message.status ?? state.status;
            return {
                ...state,
                loaded: true,
                history: entriesToBlocks(message.entries).slice(-MAX_HISTORY_BLOCKS),
                live: failure === undefined ? [] : [failure],
                status,
                loadingOlder: false,
                queue: message.queue ?? [],
                // Open requests outlive a checkpoint; an idle session has none.
                requests: status === "idle" ? [] : state.requests,
                retry: undefined,
                ...cursorOf(message.page),
                ...(message.context === undefined ? {} : { context: message.context }),
                ...(message.usage === undefined ? {} : { usage: message.usage }),
            };
        }
        case "session_overview":
            return {
                ...state,
                overview: {
                    requestId: message.requestId,
                    sources: message.sources,
                    sourceTotal: message.sourceTotal,
                    editedPaths: message.editedPaths,
                    editedPathTotal: message.editedPathTotal,
                    failed: false,
                },
            };
        case "session_overview_failed":
            return {
                ...state,
                overview: {
                    requestId: message.requestId,
                    sources: [],
                    sourceTotal: 0,
                    editedPaths: [],
                    editedPathTotal: 0,
                    failed: true,
                },
            };
        case "history_page":
            return prependPage(state, entriesToBlocks(message.entries, `p${state.olderBefore ?? ""}:`), message.page);
        case "history_page_failed":
            return { ...state, loadingOlder: false };
        case "image_attachment":
        case "image_attachment_read_failed":
            return state;
        case "session_title":
            return { ...state, title: message.title };
        case "session_show":
            return state;
        case "prompt_queue":
            return { ...state, queue: message.queue };
        case "prompt_withdrawn":
            return {
                ...state,
                withdrawals: [...state.withdrawals, {
                    requestId: message.requestId,
                    content: message.content,
                    ...(message.attachmentIds === undefined ? {} : { attachmentIds: message.attachmentIds }),
                    ...(message.forwarded === undefined ? {} : { forwarded: message.forwarded }),
                    ...(message.sourceAgentId === undefined ? {} : { sourceAgentId: message.sourceAgentId }),
                }].slice(-MAX_WITHDRAWAL_EVENTS),
            };
        case "withdrawal_notice":
            return {
                ...state,
                withdrawalNotices: [...state.withdrawalNotices, {
                    requestId: message.requestId,
                    key: message.key,
                    ...(message.text === undefined ? {} : { text: message.text }),
                }].slice(-MAX_WITHDRAWAL_EVENTS),
            };
        case "prompt_admitted":
            return { ...state, admittedPrompt: message.requestId };
        case "image_reply":
            return { ...state, images: [...state.images, message.reply].slice(-MAX_IMAGE_REPLIES) };
        case "prompt_refused": {
            const { type: _type, ...refused } = message;
            return { ...state, refused };
        }
        case "ui_request":
            return { ...state, requests: addRequest(state.requests, message.request) };
        case "ui_request_closed":
            return { ...state, requests: closeRequest(state.requests, message.requestId) };
        case "permissions":
            return { ...state, approval: message.approval };
        case "permissions_rejected":
            return { ...state, approvalRefused: message.requestId };
        case "model_settings":
            return { ...state, models: mergeModelSettingsReply(state.models, message.reply) };
        case "model_settings_rejected":
            return { ...state, modelRefused: message.refusal };
        case "context":
            return { ...state, context: message.context };
        case "folders":
            return { ...state, folders: message.folders, foldersRequestId: message.requestId };
        case "folders_refused": {
            const refusal = { requestId: message.requestId, reason: message.reason };
            return { ...state, folderRefusals: [...(state.folderRefusals ?? []), refusal].slice(-MAX_FOLDER_REFUSALS) };
        }
        case "compaction":
            return withCompaction(state, message.compaction);
        case "timeline_reply":
            return { ...state, timeline: message.reply };
        case "background_agents":
            return { ...state, background: message.background };
        case "host_restarting":
            return state;
        case "turn_message_save_failed": {
            const failure = saveFailure(state.live);
            const live = failure === undefined ? state.live : state.live.slice(0, -1);
            const notice: NoticeBlock = { kind: "notice", key: TURN_MESSAGE_SAVE_FAILED_KEY, tone: "error", text: message.text };
            return { ...state, live: [...live, notice] };
        }
        default: {
            const ended = message.type === "turn_finished" || message.type === "agent_failed";
            const usage = message.type === "turn_finished" ? message.usage : undefined;
            const failure = saveFailure(state.live);
            const previous = failure === undefined ? state.live : state.live.slice(0, -1);
            const next = foldLive(previous, message);
            const startsTurn = message.type === "user_prompt"
                || (message.type === "status" && message.state === "working" && state.status === "idle");
            return {
                ...state,
                live: failure !== undefined && !startsTurn ? [...next, failure] : next,
                status: statusAfter(state.status, message),
                // A finished turn cannot still be waiting on an answer.
                requests: ended ? [] : state.requests,
                retry: retryAfter(state.retry, message),
                ...(usage === undefined ? {} : { usage }),
            };
        }
    }
}

// A finished compaction leaves a notice in the transcript; the next checkpoint replaces it.
function withCompaction(state: SessionWatch, compaction: SessionWatch["compaction"] & object): SessionWatch {
    const notice = compactionNotice(compaction);
    if (notice === undefined) return { ...state, compaction };
    const failure = saveFailure(state.live);
    const live = failure === undefined ? state.live : state.live.slice(0, -1);
    const block: Block = { kind: "notice", key: keyFor(live), tone: notice.tone, text: notice.text };
    return { ...state, compaction, live: failure === undefined ? [...live, block] : [...live, block, failure] };
}

// A page that pushes history past the cap keeps only its newest blocks; at the cap no older page is asked for.
function prependPage(state: SessionWatch, pageBlocks: Block[], page: PageInfo): SessionWatch {
    const combined = [...pageBlocks, ...state.history];
    const overflow = combined.length - MAX_HISTORY_BLOCKS;
    const cursor = cursorOf(page);
    return {
        ...state,
        history: overflow > 0 ? combined.slice(overflow) : combined,
        loadingOlder: false,
        ...cursor,
        hasOlder: overflow > 0 || cursor.hasOlder,
    };
}

function cursorOf(page: PageInfo | undefined): { hasOlder: boolean; olderBefore?: string } {
    const olderBefore = page?.olderBefore;
    return {
        hasOlder: page?.hasMore === true && olderBefore !== undefined,
        olderBefore,
    };
}

function statusAfter(status: AgentRunStatus, message: LiveMessage): AgentRunStatus {
    switch (message.type) {
        case "status":
            return message.state;
        case "user_prompt":
            return "working";
        case "turn_finished":
        case "agent_failed":
            return "idle";
        default:
            return status;
    }
}

function attachFailure(reason: string): string {
    switch (reason) {
        case "not_found":
            return "This session no longer exists.";
        case "unavailable":
            return "This session is unavailable right now.";
        case "history_paging_required":
            return "This session's history could not be sent in pages.";
        default:
            return "This session could not be opened.";
    }
}

export function canLoadOlder(state: SessionWatch): boolean {
    return state.hasOlder && !state.loadingOlder && state.olderBefore !== undefined
        && state.history.length < MAX_HISTORY_BLOCKS;
}

export function beginOlder(state: SessionWatch): SessionWatch {
    if (!canLoadOlder(state)) return state;
    return { ...state, loadingOlder: true };
}

export function watchOpening(watch: SessionWatch): boolean {
    return !watch.loaded && (watch.phase === "attaching" || watch.phase === "attached");
}

export function watchClosed(state: SessionWatch, reason: string): SessionWatch {
    if (state.phase === "failed") return state;
    return { ...state, phase: "closed", error: reason };
}
