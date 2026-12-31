import { isClassifierOutcome, isStopCause, type ClassifierOutcome, type StopCause } from "../../../../src/model/types.ts";
import type {
    AgentRunStatus,
    BackgroundAgents,
    CompactionState,
    ContextState,
    ForwardedPrompt,
    ImageReply,
    Presentation,
    QueuedPrompt,
    RetryState,
    SentImage,
    ThreadBrief,
    TimelineReply,
    UsageRow,
} from "./model.ts";
import { parseModelRefusal, parseModelSettingsReply, type ModelRefusal, type ModelSettingsReply } from "../models/settings.ts";
import { parsePermissions, type ApprovalState } from "./permissions.ts";
import { parseUiRequest, type OpenRequest } from "./requests.ts";
import {
    parseBackground,
    parseCompaction,
    parseContext,
    parseDelivery,
    parseModelFailure,
    parsePresentation,
    parseRetry,
    parseSubstitution,
    parseTimelineReply,
    parseUsage,
    type Delivery,
    type ModelFailure,
    type Substitution,
} from "./wireTools.ts";

// Wire shapes the session view reads. Fields the view never uses are left out.
// An entry the view does not show parses as "other", so entry indexes stay put.

export interface PageInfo {
    readonly hasMore: boolean;
    readonly olderBefore?: string;
}

interface EntryBase {
    readonly id?: string;
    readonly recordedAt?: number;
}

export interface UserEntry extends EntryBase {
    readonly kind: "user";
    readonly text: string;
    readonly attachments?: readonly SentImage[];
    readonly forwardedFrom?: string;
    readonly brief?: ThreadBrief;
}

export interface AssistantEntry extends EntryBase {
    readonly kind: "assistant";
    readonly text: string;
}

export interface ReasoningEntry extends EntryBase {
    readonly kind: "reasoning";
    readonly text: string;
}

export interface ToolEntry extends EntryBase {
    readonly kind: "tool";
    readonly tool: string;
    readonly args: Readonly<Record<string, unknown>>;
}

export interface ToolResultEntry extends EntryBase {
    readonly kind: "tool_result";
    readonly tool: string;
    readonly output: string;
    readonly isError: boolean;
    readonly exitCode?: number;
    readonly withheld?: boolean;
    readonly classifierOutcome?: ClassifierOutcome;
}

export interface ErrorEntry extends EntryBase {
    readonly kind: "error";
    readonly outcome?: "error" | "aborted";
    readonly detail?: string;
    readonly stopCause?: StopCause;
    readonly modelFailure?: ModelFailure;
}

// A turn that ended with no text, no tool call and no reasoning.
export interface EmptyEntry extends EntryBase {
    readonly kind: "empty";
}

export interface PresentationEntry extends EntryBase {
    readonly kind: "presentation";
    readonly presentation: Presentation;
}

export interface SubstitutionEntry extends EntryBase {
    readonly kind: "model_substitution";
    readonly substitution: Substitution;
}

export interface DeliveryEntry extends EntryBase {
    readonly kind: "delivery";
    readonly delivery: Delivery;
}

export interface HarnessEntry extends EntryBase {
    readonly kind: "harness";
    readonly text: string;
    readonly tone: string;
    readonly stopCause?: StopCause;
}

export interface OtherEntry {
    readonly kind: "other";
}

export type WireEntry =
    | UserEntry
    | AssistantEntry
    | ReasoningEntry
    | ToolEntry
    | ToolResultEntry
    | ErrorEntry
    | EmptyEntry
    | PresentationEntry
    | SubstitutionEntry
    | DeliveryEntry
    | HarnessEntry
    | OtherEntry;

export interface AttachedMessage {
    readonly type: "attached";
    readonly background?: BackgroundAgents;
    readonly capabilities?: readonly string[];
}

export interface AttachFailedMessage {
    readonly type: "attach_failed";
    readonly reason: string;
}

export interface HistoryMessage {
    readonly type: "history";
    readonly entries: readonly WireEntry[];
    readonly status?: AgentRunStatus;
    readonly page?: PageInfo;
    readonly queue?: readonly QueuedPrompt[];
    readonly context?: ContextState;
    readonly usage?: readonly UsageRow[];
}

export interface SessionOverviewMessage {
    readonly type: "session_overview";
    readonly requestId: string;
    readonly sources: readonly SentImage[];
    readonly sourceTotal: number;
    readonly editedPaths: readonly string[];
    readonly editedPathTotal: number;
}

export interface SessionOverviewFailedMessage {
    readonly type: "session_overview_failed";
    readonly requestId: string;
    readonly reason: string;
}

export interface HistoryPageMessage {
    readonly type: "history_page";
    readonly requestId: string;
    readonly entries: readonly WireEntry[];
    readonly page: PageInfo;
}

export interface HistoryPageFailedMessage {
    readonly type: "history_page_failed";
    readonly requestId: string;
    readonly reason: string;
}

export interface ImageAttachmentMessage {
    readonly type: "image_attachment";
    readonly requestId: string;
    readonly attachmentId: string;
    readonly mediaType: string;
    readonly dataBase64: string;
}

export interface ImageAttachmentReadFailedMessage {
    readonly type: "image_attachment_read_failed";
    readonly requestId: string;
    readonly reason: string;
}

export interface SessionTitleMessage {
    readonly type: "session_title";
    readonly title?: string;
}

// One-shot: the host asks the window to open a screen. `target` is an id from the show target list.
export interface SessionShowMessage {
    readonly type: "session_show";
    readonly target: string;
}

export interface UserPromptMessage {
    readonly type: "user_prompt";
    readonly content: string;
    readonly attachments?: readonly SentImage[];
    readonly forwarded_from?: string;
    readonly brief?: ThreadBrief;
}

export interface AssistantDeltaMessage {
    readonly type: "assistant_delta";
    readonly text: string;
}

export interface AssistantThinkingMessage {
    readonly type: "assistant_thinking";
    readonly text: string;
}

// Sent in place of `assistant_thinking` when the window asked the host not to send reasoning text.
export interface AssistantThinkingProgressMessage {
    readonly type: "assistant_thinking_progress";
    // Reasoning characters since the previous progress message.
    readonly characters: number;
}

export interface ToolStartedMessage {
    readonly type: "tool_started";
    readonly tool: string;
    readonly args: Readonly<Record<string, unknown>>;
}

export interface ToolFinishedMessage {
    readonly type: "tool_finished";
    readonly tool: string;
    readonly output?: string;
    readonly isError: boolean;
    readonly exitCode?: number;
}

export interface TurnFinishedMessage {
    readonly type: "turn_finished";
    readonly outcome?: "error" | "aborted";
    readonly error?: string;
    readonly stopCause?: StopCause;
    readonly modelFailure?: ModelFailure;
    readonly empty: boolean;
    readonly usage?: readonly UsageRow[];
}

export interface StatusMessage {
    readonly type: "status";
    readonly state: AgentRunStatus;
}

export interface AgentFailedMessage {
    readonly type: "agent_failed";
    readonly detail: string;
}

export interface TurnMessageSaveFailedMessage {
    readonly type: "turn_message_save_failed";
    readonly text: string;
}

// Sent after `tool_finished`; it names the tool but not the call.
export interface ToolPresentationMessage {
    readonly type: "tool_presentation";
    readonly tool: string;
    readonly presentation: Presentation;
}

export interface SubstitutionMessage {
    readonly type: "model_substitution";
    readonly substitution: Substitution;
    readonly source: "turn" | "subagent";
}

export interface DeliveryMessage {
    readonly type: "task_notification";
    readonly delivery: Delivery;
}

// From `model_activity` with phase retrying.
export interface ModelRetryMessage {
    readonly type: "model_retry";
    readonly retry: RetryState;
    // The streamed text so far will be sent again from the start.
    readonly replacesPartial: boolean;
}

export type LiveMessage =
    | UserPromptMessage
    | AssistantDeltaMessage
    | AssistantThinkingMessage
    | AssistantThinkingProgressMessage
    | ToolStartedMessage
    | ToolFinishedMessage
    | ToolPresentationMessage
    | SubstitutionMessage
    | DeliveryMessage
    | ModelRetryMessage
    | TurnFinishedMessage
    | StatusMessage
    | AgentFailedMessage
    | TurnMessageSaveFailedMessage;

export interface ContextMessage {
    readonly type: "context";
    readonly context: ContextState;
}

export interface FoldersMessage {
    readonly type: "folders";
    readonly requestId: string;
    readonly folders: readonly string[];
}

export interface FoldersRefusedMessage {
    readonly type: "folders_refused";
    readonly requestId: string;
    readonly reason: string;
}

export interface CompactionMessage {
    readonly type: "compaction";
    readonly compaction: CompactionState;
}

// One of the replies to this window's `list_timeline` and timeline action commands.
export interface TimelineMessage {
    readonly type: "timeline_reply";
    readonly reply: TimelineReply;
}

export interface BackgroundAgentsMessage {
    readonly type: "background_agents";
    readonly background: BackgroundAgents;
}

export interface PromptQueueMessage {
    readonly type: "prompt_queue";
    readonly queue: readonly QueuedPrompt[];
}

export interface PromptWithdrawnMessage {
    readonly type: "prompt_withdrawn";
    readonly requestId: string;
    readonly content: string;
    readonly attachmentIds?: readonly string[];
    readonly forwarded?: {
        readonly content: string;
        readonly from: string;
    };
    readonly sourceAgentId?: string;
}

// A notice correlated to this window's queued-prompt withdrawal by its request id.
export interface WithdrawalNoticeMessage {
    readonly type: "withdrawal_notice";
    readonly requestId: string;
    readonly key: "queue_withdraw_empty" | "queue_withdraw_failed";
    readonly text?: string;
}

export interface PromptAdmittedMessage {
    readonly type: "prompt_admitted";
    readonly requestId: string;
}

// From `prompt_admission` with status rejected, or from `prompt_rejected`.
export interface PromptRefusedMessage {
    readonly type: "prompt_refused";
    readonly requestId?: string;
    readonly content?: string;
    readonly reason: string;
}

// An `image_attached` or `image_attachment_rejected` reply to this client's `attach_image`.
export interface ImageReplyMessage {
    readonly type: "image_reply";
    readonly reply: ImageReply;
}

export interface UiRequestMessage {
    readonly type: "ui_request";
    readonly request: OpenRequest;
}

export type ToolApprovalDenyCause = "timeout" | "cancelled" | "no_client";

export interface UiRequestClosedMessage {
    readonly type: "ui_request_closed";
    readonly requestId: string;
    readonly cause?: ToolApprovalDenyCause;
}

export interface PermissionsMessage {
    readonly type: "permissions";
    readonly approval: ApprovalState;
}

export interface PermissionsRejectedMessage {
    readonly type: "permissions_rejected";
    readonly requestId: string;
}

export interface ModelSettingsMessage {
    readonly type: "model_settings";
    readonly reply: ModelSettingsReply;
}

export interface ModelRefusedMessage {
    readonly type: "model_settings_rejected";
    readonly refusal: ModelRefusal;
}

// The host is about to close to restart as build `buildId`.
export interface HostRestartingMessage {
    readonly type: "host_restarting";
    readonly buildId: string;
}

export type SessionMessage =
    | AttachedMessage
    | AttachFailedMessage
    | HistoryMessage
    | SessionOverviewMessage
    | SessionOverviewFailedMessage
    | HistoryPageMessage
    | HistoryPageFailedMessage
    | ImageAttachmentMessage
    | ImageAttachmentReadFailedMessage
    | SessionTitleMessage
    | SessionShowMessage
    | PromptQueueMessage
    | PromptWithdrawnMessage
    | WithdrawalNoticeMessage
    | PromptAdmittedMessage
    | PromptRefusedMessage
    | ImageReplyMessage
    | UiRequestMessage
    | UiRequestClosedMessage
    | PermissionsMessage
    | FoldersMessage
    | FoldersRefusedMessage
    | PermissionsRejectedMessage
    | ModelSettingsMessage
    | ModelRefusedMessage
    | ContextMessage
    | CompactionMessage
    | TimelineMessage
    | BackgroundAgentsMessage
    | HostRestartingMessage
    | LiveMessage;

type Fields = Record<string, unknown>;

const OTHER: OtherEntry = { kind: "other" };

// Mirrors OVERVIEW_EDIT_LIMIT_MAX in src/host/protocol.ts.
const SESSION_OVERVIEW_EDITS_MAX = 1_000;
// Mirrors OVERVIEW_SOURCE_LIMIT_MAX in src/host/protocol.ts.
const SESSION_OVERVIEW_SOURCES_MAX = 1_000;

// The host's own check for a build id (isBuildIdText in src/host/protocol.ts), which this bundle cannot import.
const BUILD_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;

// Lines that are not JSON objects, or whose fields this view cannot read, yield undefined.
export function parseSessionLine(text: string): SessionMessage | undefined {
    const value = parseJson(text);
    if (!isRecord(value) || typeof value.type !== "string") return undefined;
    return parseMessage(value.type, value);
}

// Streaming frames skip the full parse unless they could be this one.
export function hostRestartingBuild(text: string): string | undefined {
    if (!text.includes('"host_restarting"')) return undefined;
    const message = parseSessionLine(text);
    return message?.type === "host_restarting" ? message.buildId : undefined;
}

export interface ProjectSessionAdded {
    readonly projectId: string;
    readonly sessionId: string;
    readonly title: string;
}

// A project gained a session on this chat's host. The title is required because the session row that names it
// arrives with a later poll. Streaming frames skip the full parse unless they could be this one.
export function projectSessionAdded(text: string): ProjectSessionAdded | undefined {
    if (!text.includes('"project_session_added"')) return undefined;
    const value = parseJson(text);
    if (!isRecord(value) || value.type !== "project_session_added") return undefined;
    const projectId = str(value.project_id);
    const sessionId = str(value.session_id);
    const title = str(value.title);
    if (projectId === undefined || projectId.length === 0 || sessionId === undefined || sessionId.length === 0) {
        return undefined;
    }
    if (title === undefined || title.length === 0) return undefined;
    return { projectId, sessionId, title };
}

export interface ProjectChanged {
    readonly projectId: string;
    readonly change: "title" | "description";
}

// A project's record changed on this chat's host. Streaming frames skip the full parse unless they
// could be this one.
export function projectChanged(text: string): ProjectChanged | undefined {
    if (!text.includes('"project_changed"')) return undefined;
    const value = parseJson(text);
    if (!isRecord(value) || value.type !== "project_changed") return undefined;
    const projectId = str(value.project_id);
    if (projectId === undefined || projectId.length === 0) return undefined;
    const change = value.change;
    return change === "title" || change === "description" ? { projectId, change } : undefined;
}

export function historyPageRequest(requestId: string, before: string, around?: string): string {
    return `${JSON.stringify({ type: "history_page", request_id: requestId, before, ...(around === undefined ? {} : { around }) })}\n`;
}

// Only for a watch whose capabilities include `agent.image-read.v1`; an older host drops the connection.
export function readImageAttachmentRequest(requestId: string, attachmentId: string): string {
    return `${JSON.stringify({ type: "read_image_attachment", request_id: requestId, attachment_id: attachmentId })}\n`;
}

export interface OverviewRequest {
    readonly sourceOffset: number;
    readonly sourceLimit: number;
    readonly editLimit: number;
}

export function sessionOverviewRequest(requestId: string, request: OverviewRequest): string {
    return `${JSON.stringify({
        type: "session_overview",
        request_id: requestId,
        source_offset: request.sourceOffset,
        source_limit: request.sourceLimit,
        edit_limit: request.editLimit,
    })}\n`;
}

export function promptCommand(content: string, requestId: string, attachmentIds: readonly string[] = []): string {
    const images = attachmentIds.length === 0 ? {} : { attachmentIds };
    return `${JSON.stringify({ type: "prompt", content, requestId, ...images })}\n`;
}

export function attachImageCommand(requestId: string, path: string): string {
    return `${JSON.stringify({ type: "attach_image", requestId, path })}\n`;
}

export function abortCommand(): string {
    return `${JSON.stringify({ type: "abort" })}\n`;
}

export function releaseQueuedCommand(mode: "one" | "all"): string {
    return `${JSON.stringify({ type: "release_queued_prompts", mode })}\n`;
}

export function withdrawQueuedCommand(requestId: string): string {
    return `${JSON.stringify({ type: "withdraw_queued_prompt", requestId })}\n`;
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function parseMessage(type: string, value: Fields): SessionMessage | undefined {
    switch (type) {
        case "attached": {
            const background = parseBackground(value.background_agents);
            const capabilities = stringArrayOf(value.capabilities);
            return {
                type: "attached",
                ...(background === undefined ? {} : { background }),
                ...(capabilities === undefined ? {} : { capabilities }),
            };
        }
        case "attach_failed":
            return parseAttachFailed(value);
        case "history":
            return parseHistory(value);
        case "session_overview":
            return parseSessionOverview(value);
        case "session_overview_failed":
            return parseSessionOverviewFailed(value);
        case "history_page":
            return parseHistoryPage(value);
        case "history_page_failed":
            return parseHistoryPageFailed(value);
        case "image_attachment":
            return parseImageAttachment(value);
        case "image_attachment_read_failed":
            return parseImageAttachmentReadFailed(value);
        case "session_title":
            return { type: "session_title", title: str(value.title) };
        case "session_show": {
            const target = str(value.target);
            return target === undefined || target.length === 0 ? undefined : { type: "session_show", target };
        }
        case "prompt_queue": {
            const queue = isRecord(value.queue) ? queueOf(value.queue.prompts) : undefined;
            return queue === undefined ? undefined : { type: "prompt_queue", queue };
        }
        case "prompt_withdrawn": {
            const requestId = str(value.requestId);
            const content = str(value.content);
            const sourceAgentId = optionalSourceAgentIdOf(value.sourceAgentId);
            if (requestId === undefined || content === undefined || sourceAgentId === undefined) return undefined;
            const attachmentIds = stringArrayOf(value.attachmentIds);
            return {
                type: "prompt_withdrawn",
                requestId,
                content,
                ...(attachmentIds === undefined ? {} : { attachmentIds }),
                ...forwardedOf(value.forwarded),
                ...sourceAgentId,
            };
        }
        case "notice": {
            if (value.key === "turn_message_save_failed") {
                const text = str(value.text);
                return text === undefined ? undefined : { type: "turn_message_save_failed", text };
            }
            const requestId = str(value.requestId);
            const key = value.key;
            if (requestId === undefined || (key !== "queue_withdraw_empty" && key !== "queue_withdraw_failed")) return undefined;
            const text = str(value.text);
            return { type: "withdrawal_notice", requestId, key, ...(text === undefined ? {} : { text }) };
        }
        case "prompt_admission": {
            const requestId = str(value.requestId);
            if (value.status === "accepted" && requestId !== undefined) return { type: "prompt_admitted", requestId };
            return value.status === "rejected"
                ? refused(requestId, str(value.content), str(value.reason))
                : undefined;
        }
        case "prompt_rejected":
            return refused(str(value.requestId), undefined, str(value.reason));
        case "image_attached": {
            const requestId = str(value.requestId);
            const attachmentId = isRecord(value.attachment) ? str(value.attachment.id) : undefined;
            if (requestId === undefined || attachmentId === undefined) return undefined;
            return { type: "image_reply", reply: { requestId, outcome: "attached", attachmentId } };
        }
        case "image_attachment_rejected": {
            const requestId = str(value.requestId);
            if (requestId === undefined) return undefined;
            const error = str(value.error) ?? "The image could not be attached.";
            return { type: "image_reply", reply: { requestId, outcome: "rejected", error } };
        }
        case "ui_request": {
            const request = parseUiRequest(value);
            return request === undefined ? undefined : { type: "ui_request", request };
        }
        case "ui_request_closed": {
            const requestId = str(value.requestId);
            if (requestId === undefined) return undefined;
            const cause = denialCause(value.cause);
            return { type: "ui_request_closed", requestId, ...(cause === undefined ? {} : { cause }) };
        }
        case "permissions": {
            const approval = parsePermissions(value);
            return approval === undefined ? undefined : { type: "permissions", approval };
        }
        case "permissions_rejected": {
            const requestId = str(value.requestId);
            return requestId === undefined ? undefined : { type: "permissions_rejected", requestId };
        }
        case "model_settings": {
            const reply = parseModelSettingsReply(value);
            return reply === undefined ? undefined : { type: "model_settings", reply };
        }
        case "model_settings_rejected": {
            const refusal = parseModelRefusal(value);
            return refusal === undefined ? undefined : { type: "model_settings_rejected", refusal };
        }
        case "context": {
            const context = parseContext(value.measurement);
            return context === undefined ? undefined : { type: "context", context };
        }
        case "session_folders": {
            const { requestId, folders } = value;
            return typeof requestId === "string" && Array.isArray(folders) && folders.every((folder) => typeof folder === "string")
                ? { type: "folders", requestId, folders }
                : undefined;
        }
        case "session_folder_rejected": {
            const requestId = str(value.requestId);
            const reason = str(value.reason);
            return requestId === undefined || reason === undefined
                ? undefined
                : { type: "folders_refused", requestId, reason };
        }
        case "compaction": {
            const compaction = parseCompaction(value);
            return compaction === undefined ? undefined : { type: "compaction", compaction };
        }
        case "timeline":
        case "timeline_action_preview":
        case "timeline_action_applied":
        case "timeline_action_rejected": {
            const reply = parseTimelineReply(type, value);
            return reply === undefined ? undefined : { type: "timeline_reply", reply };
        }
        case "background_agents": {
            const background = parseBackground(value);
            return background === undefined ? undefined : { type: "background_agents", background };
        }
        case "host_restarting": {
            const buildId = str(value.build_id);
            return buildId === undefined || !BUILD_ID.test(buildId) ? undefined : { type: "host_restarting", buildId };
        }
        default:
            return parseLive(type, value);
    }
}

function parseAttachFailed(value: Fields): AttachFailedMessage | undefined {
    const reason = str(value.reason);
    return reason === undefined ? undefined : { type: "attach_failed", reason };
}

function parseHistory(value: Fields): HistoryMessage | undefined {
    const entries = entriesOf(value.entries);
    if (entries === undefined) return undefined;
    const queue = isRecord(value.promptQueue) ? queueOf(value.promptQueue.prompts) : undefined;
    const context = parseContext(value.context);
    const usage = parseUsage(value.usage);
    return {
        type: "history",
        entries,
        status: statusOf(value.status),
        page: pageOf(value.page),
        ...(queue === undefined ? {} : { queue }),
        ...(context === undefined ? {} : { context }),
        ...(usage === undefined ? {} : { usage }),
    };
}

function parseSessionOverview(value: Fields): SessionOverviewMessage | undefined {
    const requestId = str(value.request_id);
    const sources = sentImagesOf(value.sources, SESSION_OVERVIEW_SOURCES_MAX) ?? [];
    const sourceTotal = countOf(value.source_total);
    const editedPaths = stringArrayOf(value.edited_paths)?.slice(0, SESSION_OVERVIEW_EDITS_MAX) ?? [];
    const editedPathTotal = countOf(value.edited_path_total);
    if (requestId === undefined || sourceTotal === undefined || editedPathTotal === undefined) return undefined;
    return {
        type: "session_overview",
        requestId,
        sources,
        sourceTotal,
        editedPaths,
        editedPathTotal,
    };
}

function parseSessionOverviewFailed(value: Fields): SessionOverviewFailedMessage | undefined {
    const requestId = str(value.request_id);
    const reason = str(value.reason);
    if (requestId === undefined || reason === undefined) return undefined;
    return { type: "session_overview_failed", requestId, reason };
}

function countOf(value: unknown): number | undefined {
    return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;
}

function parseHistoryPage(value: Fields): HistoryPageMessage | undefined {
    const requestId = str(value.request_id);
    const entries = entriesOf(value.entries);
    const page = pageOf(value.page);
    if (requestId === undefined || entries === undefined || page === undefined) return undefined;
    return { type: "history_page", requestId, entries, page };
}

function parseHistoryPageFailed(value: Fields): HistoryPageFailedMessage | undefined {
    const requestId = str(value.request_id);
    const reason = str(value.reason);
    if (requestId === undefined || reason === undefined) return undefined;
    return { type: "history_page_failed", requestId, reason };
}

function parseImageAttachment(value: Fields): ImageAttachmentMessage | undefined {
    const requestId = str(value.request_id);
    const attachmentId = str(value.attachment_id);
    const mediaType = str(value.media_type);
    const dataBase64 = str(value.data_base64);
    if (requestId === undefined || attachmentId === undefined || mediaType === undefined || dataBase64 === undefined) return undefined;
    return { type: "image_attachment", requestId, attachmentId, mediaType, dataBase64 };
}

function parseImageAttachmentReadFailed(value: Fields): ImageAttachmentReadFailedMessage | undefined {
    const requestId = str(value.request_id);
    const reason = str(value.reason);
    if (requestId === undefined || reason === undefined) return undefined;
    return { type: "image_attachment_read_failed", requestId, reason };
}

function parseLive(type: string, value: Fields): LiveMessage | undefined {
    switch (type) {
        case "user_prompt": {
            const content = str(value.content);
            const attachments = sentImagesOf(value.attachments);
            return content === undefined ? undefined : {
                type: "user_prompt",
                content,
                ...(attachments === undefined ? {} : { attachments }),
                ...(isForwardedSource(value.forwarded_from)
                    ? { forwarded_from: value.forwarded_from }
                    : {}),
                ...briefOf(value.brief),
            };
        }
        case "assistant_delta": {
            const text = str(value.text);
            return text === undefined ? undefined : { type: "assistant_delta", text };
        }
        case "assistant_thinking": {
            const text = str(value.text);
            return text === undefined ? undefined : { type: "assistant_thinking", text };
        }
        case "assistant_thinking_progress": {
            const characters = value.characters;
            return typeof characters === "number" && Number.isSafeInteger(characters) && characters >= 0
                ? { type: "assistant_thinking_progress", characters }
                : undefined;
        }
        case "tool_started": {
            const tool = str(value.tool);
            return tool === undefined
                ? undefined
                : { type: "tool_started", tool, args: isRecord(value.args) ? value.args : {} };
        }
        case "tool_finished": {
            const tool = str(value.tool);
            return tool === undefined
                ? undefined
                : {
                    type: "tool_finished", tool, output: str(value.output), isError: value.isError === true,
                    ...(typeof value.exitCode === "number" && Number.isFinite(value.exitCode) ? { exitCode: value.exitCode } : {}),
                };
        }
        case "turn_finished": {
            const modelFailure = parseModelFailure(value.modelFailure);
            const usage = parseUsage(value.usage);
            return {
                type: "turn_finished",
                outcome: outcomeOf(value.outcome),
                error: str(value.error),
                ...(isStopCause(value.stopCause) ? { stopCause: value.stopCause } : {}),
                empty: value.empty === true,
                ...(modelFailure === undefined ? {} : { modelFailure }),
                ...(usage === undefined ? {} : { usage }),
            };
        }
        case "tool_presentation": {
            const tool = str(value.tool);
            const presentation = parsePresentation(value.presentation);
            if (tool === undefined || presentation === undefined) return undefined;
            return { type: "tool_presentation", tool, presentation };
        }
        case "model_substitution": {
            const substitution = parseSubstitution(value);
            if (substitution === undefined) return undefined;
            return { type: "model_substitution", substitution, source: value.source === "subagent" ? "subagent" : "turn" };
        }
        case "task_notification": {
            const delivery = parseDelivery(value, "kind");
            return delivery === undefined ? undefined : { type: "task_notification", delivery };
        }
        case "model_activity": {
            const retry = parseRetry(value);
            if (retry === undefined) return undefined;
            return { type: "model_retry", retry, replacesPartial: value.replacesPartialAttempt === true };
        }
        case "status": {
            const state = statusOf(value.state);
            return state === undefined ? undefined : { type: "status", state };
        }
        case "agent_failed": {
            const detail = str(value.detail);
            return detail === undefined ? undefined : { type: "agent_failed", detail };
        }
        default:
            return undefined;
    }
}

function parseEntry(raw: unknown): WireEntry {
    if (!isRecord(raw)) return OTHER;
    const base = { id: str(raw.id), recordedAt: finite(raw.recordedAt) };
    const body = str(raw.text);
    switch (raw.kind) {
        case "user": {
            const attachments = sentImagesOf(raw.attachments);
            return body === undefined ? OTHER : {
                kind: "user",
                ...base,
                text: body,
                ...(attachments === undefined ? {} : { attachments }),
                ...(isForwardedSource(raw.forwarded_from)
                    ? { forwardedFrom: raw.forwarded_from }
                    : {}),
                ...briefOf(raw.brief),
            };
        }
        case "assistant":
            return body === undefined ? OTHER : { kind: "assistant", ...base, text: body };
        case "reasoning":
            return body === undefined ? OTHER : { kind: "reasoning", ...base, text: body };
        case "tool": {
            const tool = str(raw.tool);
            return tool === undefined ? OTHER : { kind: "tool", ...base, tool, args: isRecord(raw.args) ? raw.args : {} };
        }
        case "tool_result": {
            const tool = str(raw.tool);
            return tool === undefined
                ? OTHER
                : {
                    kind: "tool_result", ...base, tool, output: str(raw.output) ?? "", isError: raw.isError === true,
                    ...(typeof raw.exitCode === "number" && Number.isFinite(raw.exitCode) ? { exitCode: raw.exitCode } : {}),
                    ...(typeof raw.withheld === "boolean" ? { withheld: raw.withheld } : {}),
                    ...(isClassifierOutcome(raw.classifierOutcome) ? { classifierOutcome: raw.classifierOutcome } : {}),
                };
        }
        case "error": {
            const modelFailure = parseModelFailure(raw.modelFailure);
            return {
                kind: "error",
                ...base,
                outcome: outcomeOf(raw.outcome),
                detail: str(raw.detail),
                ...(isStopCause(raw.stopCause) ? { stopCause: raw.stopCause } : {}),
                ...(modelFailure === undefined ? {} : { modelFailure }),
            };
        }
        case "empty":
            return { kind: "empty", ...base };
        case "presentation": {
            const presentation = parsePresentation(raw.presentation);
            return presentation === undefined ? OTHER : { kind: "presentation", ...base, presentation };
        }
        case "model_substitution": {
            const substitution = parseSubstitution(raw.substitution);
            return substitution === undefined ? OTHER : { kind: "model_substitution", ...base, substitution };
        }
        case "delivery": {
            const delivery = parseDelivery(raw, "deliveryKind");
            return delivery === undefined ? OTHER : { kind: "delivery", ...base, delivery };
        }
        case "harness":
            return body === undefined
                ? OTHER
                : {
                    kind: "harness",
                    ...base,
                    text: body,
                    tone: str(raw.tone) ?? "",
                    ...(isStopCause(raw.stopCause) ? { stopCause: raw.stopCause } : {}),
                };
        default:
            return OTHER;
    }
}

function refused(requestId: string | undefined, content: string | undefined, reason: string | undefined): PromptRefusedMessage {
    return {
        type: "prompt_refused",
        ...(requestId === undefined ? {} : { requestId }),
        ...(content === undefined ? {} : { content }),
        reason: reason ?? "Vera did not take that message.",
    };
}

function sentImagesOf(value: unknown, limit = 8): SentImage[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const images: SentImage[] = [];
    for (const item of value) {
        if (!isRecord(item) || typeof item.id !== "string" || item.id.length === 0) continue;
        const name = str(item.name);
        images.push({ id: item.id, ...(name === undefined ? {} : { name }) });
        if (images.length === limit) break;
    }
    return images.length === 0 ? undefined : images;
}

function queueOf(value: unknown): QueuedPrompt[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const out: QueuedPrompt[] = [];
    for (const item of value) {
        if (!isRecord(item) || typeof item.content !== "string") continue;
        const sourceAgentId = optionalSourceAgentIdOf(item.sourceAgentId);
        if (sourceAgentId === undefined) return undefined;
        const attachmentIds = stringArrayOf(item.attachmentIds);
        out.push({
            content: item.content,
            state: item.state === "released" ? "released" : "held",
            ...(attachmentIds === undefined ? {} : { attachmentIds }),
            ...forwardedOf(item.forwarded),
            ...sourceAgentId,
        });
    }
    return out;
}

// Host capability names and attachment IDs are non-empty; a malformed list is treated as absent.
function stringArrayOf(value: unknown): string[] | undefined {
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && item.length > 0)) return undefined;
    return [...value];
}

function isForwardedSource(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

function briefOf(value: unknown): { brief?: ThreadBrief } {
    if (!isRecord(value) || typeof value.descriptionPath !== "string" || value.descriptionPath.length === 0) return {};
    return { brief: { descriptionPath: value.descriptionPath } };
}

function forwardedOf(value: unknown): { forwarded?: ForwardedPrompt } {
    if (!isRecord(value) || typeof value.content !== "string" || !isForwardedSource(value.from)) return {};
    const attachmentIds = stringArrayOf(value.attachmentIds);
    return {
        forwarded: {
            content: value.content,
            from: value.from,
            ...(attachmentIds === undefined ? {} : { attachmentIds }),
        },
    };
}

// The host sends a marker only when another session sent the prompt; a malformed one rejects the message.
function optionalSourceAgentIdOf(value: unknown): { sourceAgentId?: string } | undefined {
    if (value === undefined) return {};
    return typeof value === "string" && value.length > 0 ? { sourceAgentId: value } : undefined;
}

function entriesOf(value: unknown): WireEntry[] | undefined {
    return Array.isArray(value) ? value.map(parseEntry) : undefined;
}

function pageOf(value: unknown): PageInfo | undefined {
    if (!isRecord(value) || typeof value.hasMore !== "boolean") return undefined;
    const olderBefore = str(value.olderBefore);
    return olderBefore === undefined ? { hasMore: value.hasMore } : { hasMore: value.hasMore, olderBefore };
}

function statusOf(value: unknown): AgentRunStatus | undefined {
    return value === "idle" || value === "working" || value === "waiting" ? value : undefined;
}

function outcomeOf(value: unknown): "error" | "aborted" | undefined {
    return value === "error" || value === "aborted" ? value : undefined;
}

function str(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

function denialCause(value: unknown): ToolApprovalDenyCause | undefined {
    return value === "timeout" || value === "cancelled" || value === "no_client" ? value : undefined;
}

function finite(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isRecord(value: unknown): value is Fields {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
