import { workedDividerText } from "./worked-divider.ts";
import { parseMessageAllFacts, type MessageAll } from "../shared/message-all-facts.ts";
import { droppedCompactionNotice, failedDropNotice } from "../shared/compaction-notice.ts";
import { toolExitCode, toolExitSummary, toolFailed } from "../shared/tool-exit.ts";
import { stopCauseText } from "../shared/stop-cause-text.ts";
import type { TurnTiming } from "../../src/model/types.ts";
import { realpathSync } from "node:fs";

import { bg, bold, dim, fg, italic, StyledText } from "@opentui/core";
import type { TextChunk } from "@opentui/core";

import type { AgentUpdate, AttachmentRef } from "../../src/engine/protocol.ts";
import {
    applyThreadUpdate,
    EMPTY_THREAD_FACTS,
    projectStoredEntries,
    type ThreadFacts,
} from "../shared/thread-facts.ts";
import {
    EMPTY_HISTORY_WINDOW,
    historyUserPrompts,
    historyUserTexts,
    mergeHistoryUpdate,
    mergeKnownUserPrompts,
    mergeKnownUserTexts,
    prependHistoryPage,
    type HistoryPageSlice,
    type HistoryUserPrompt,
    type HistoryWindow,
} from "../shared/history-window.ts";
import { formatHookContext, formatModelSubstitution } from "../../src/engine/protocol.ts";
import type { HookContextPhase } from "../../src/engine/protocol.ts";
import type {
    ClassifierDenial,
    ClassifierOutcome,
    CompactionUpdate,
    ModelActivityUpdate,
    ModelFailure,
    PoolAdmissionProgressUpdate,
    PoolAdmissionResultUpdate,
    SessionModelUsage,
    TranscriptEntry,
} from "../../src/engine/protocol.ts";
import type { PoolAdmissionVerdict } from "../../src/engine/events.ts";
import type { PooledModel } from "../../src/model/catalog-view.ts";
import type {
    ChecklistPresentation,
    ToolPresentation,
} from "../../src/model/types.ts";
import type { ModelTurnSettings } from "../../src/engine/model-settings.ts";
import type { ContextMeasurement } from "../../src/engine/context-measurement.ts";
import type {
    ApprovalMode,
    PermissionInspection,
} from "../../src/engine/permissions.ts";
import type { ModelSubstitution } from "../../src/model/types.ts";
import { tuiKeyChordLabel, tuiKeyHint } from "./keymap.ts";
import { withTranscriptEntryAlias } from "./transcript-entry-id.ts";
import { renderTuiChecklist, tuiChecklistText } from "./checklist.ts";
import { tuiShimmerChunks } from "./activity-pulse.ts";
import {
    resolveTuiDiagnostic,
    tuiDiagnosticTitle,
    type TuiDiagnostic,
    type TuiDiagnosticCode,
    type TuiDiagnosticDetail,
} from "./diagnostic-severity.ts";
import { classifierFailureText, modelFailureText } from "./failure-text.ts";
import {
    processReadId,
    settleActiveWait,
    WAIT_LIVE_HEADER,
    WAIT_SETTLED_HEADER,
    waitCommandText,
    withWaitPoll,
    withWaitResult,
} from "./wait-streak.ts";

const SUBSTITUTION_MARKER = "\u21c4";
const INTERRUPTED_TURN_TEXT = "Interrupted";
const STEERED_TURN_TEXT = "Stopped for your message";

/** The palette lives in `palette.ts`, which knows nothing about sessions. Imported for this module's own rendering and re-exported because most views take state and colour together. */
import {
    applyTuiTheme,
    TUI_ACCENT,
    TUI_BACKGROUND,
    TUI_CHROME,
    TUI_CRITICAL,
    TUI_DANGER,
    TUI_DIFF_ADDED,
    TUI_DIFF_REMOVED,
    TUI_ELEMENT,
    TUI_HUD,
    TUI_INPUT,
    TUI_MENU,
    TUI_MUTED,
    TUI_NOTICE,
    TUI_PANEL,
    TUI_SELECTION_TEXT,
    TUI_SUCCESS,
    TUI_TEXT,
} from "./palette.ts";

export type EarlierHistoryStatus = "loading" | "failed" | "too_large";

export const EARLIER_HISTORY_LOADING_TEXT = "Loading earlier history…";
export const EARLIER_HISTORY_FAILED_TEXT =
    "Earlier history could not be loaded. Scroll up to retry.";
export const EARLIER_HISTORY_TOO_LARGE_TEXT = "Earlier history is too large to show.";

export type TuiTranscriptEntryKind =
    | "user"
    | "assistant"
    | "tool"
    | "tool_header"
    | "thinking"
    | "worked"
    | "thought"
    | "review"
    | "notice"
    | "inbox"
    | "notification"
    | "extension_label"
    | "substitution"
    | "diff";

export interface TuiTextTranscriptEntry {
    readonly kind: Exclude<TuiTranscriptEntryKind, "diff">;
    readonly text: string;
    readonly entryId?: string;
    readonly entryAliases?: readonly string[];
    // The earlier-history rows are TUI notices, not session entries.
    readonly historyStatus?: EarlierHistoryStatus;
    // Rows derived from a session's import facts; rebuilt, never stored.
    readonly importRow?: true;
    readonly attachments?: readonly string[];
    // Parallel to attachments.
    readonly attachmentIds?: readonly string[];
    readonly header?: string;
    readonly tool?: string;
    readonly active?: boolean;
    readonly result?: boolean;
    readonly exitCode?: number;
    readonly hasResult?: boolean;
    readonly dimmedPrefix?: number;
    readonly prefix?: string;
    // Drawn dim after the text, e.g. the extension behind a hook's own row.
    readonly suffix?: string;
    readonly repeat?: number;
    readonly supersedes?: string;
    readonly liveOnly?: boolean;
    readonly reasoning?: string;
    readonly seconds?: number;
    readonly expanded?: boolean;
    readonly hidden?: boolean;
    readonly detailLines?: number;
    readonly detailPreview?: string;
    readonly command?: string;
    readonly activity?: string;
    readonly hint?: boolean;
    // Set on the bash row that returned a background process.
    readonly startedProcessId?: string;
    // Set on every row of a wait group watching that process.
    readonly waitProcessId?: string;
    readonly admission?: string;
    readonly diagnostic?: TuiDiagnostic;
    readonly tone?: "primary" | "soft" | "error" | "success";
    readonly card?: boolean;
    readonly summary?: string;
    readonly checklist?: ChecklistPresentation;
    readonly autoApprovals?: readonly TuiAutoApproval[];
    // A group restarted under a review row; history never has it, so comparisons skip it.
    readonly reviewSplit?: boolean;
    readonly delivery?: { readonly id: string; readonly late: boolean; readonly messageAll?: true };
}

export interface TuiAutoApproval {
    readonly tool: string;
    readonly reason: string;
    // The wire review has no args, so this comes from the next start of the same tool.
    readonly call?: string;
}

export interface TuiDiffTranscriptEntry {
    readonly kind: "diff";
    readonly entryId?: string;
    readonly text: string;
    readonly path: string;
    readonly patch: string;
}

export type TuiTranscriptEntry =
    | TuiTextTranscriptEntry
    | TuiDiffTranscriptEntry;

export interface TuiEffortSubstitution {
    readonly model: string;
    readonly requested: string;
    readonly effective?: string;
}

export interface TuiQueuedPrompt {
    readonly content: string;
    readonly images?: number;
    readonly state: "held" | "released";
}

export interface TuiState {
    readonly entries: readonly TuiTranscriptEntry[];
    readonly sessionId?: string;
    /** What `thread.entries()` hands extensions; kept apart from the rendered rows. */
    readonly threadFacts?: ThreadFacts;
    /** The stored transcript loaded so far; live rows stay out of it. */
    readonly historyWindow?: HistoryWindow;
    readonly earlierHistory?: EarlierHistoryStatus;
    /** User texts from every loaded page, oldest first, kept across window replacement. */
    readonly knownUserTexts?: readonly string[];
    readonly knownUserPrompts?: readonly HistoryUserPrompt[];
    readonly working: boolean;
    readonly finishedReply?: boolean;
    readonly replyStreaming?: boolean;
    readonly lateSubagentUpdates?: { readonly count: number; readonly attention: number };
    readonly transcriptStarted?: boolean;
    readonly reopenedTurnFinishedAt?: number;
    readonly queuedPrompts: readonly TuiQueuedPrompt[];
    readonly queueDraining: boolean;
    readonly modelSettings?: ModelTurnSettings;
    readonly approvalMode?: ApprovalMode;
    readonly permissionInspection?: PermissionInspection;
    readonly context?: ContextMeasurement;
    readonly modelActivity?: ModelActivityUpdate;
    readonly sessionUsage?: SessionModelUsage;
    readonly extensionState?: import("../../src/extensions/session-state.ts").ExtensionSessionStates;
    readonly pendingThinking?: string;
    // Whitespace-only text held back so a blank step never opens an assistant row.
    readonly pendingAssistantText?: string;
    readonly effortSubstitution?: TuiEffortSubstitution;
    readonly turnSubstituted?: boolean;
    readonly modelFallback?: { readonly from: string; readonly to: string };
    readonly thinkingExpanded?: boolean;
    readonly toolDetailsExpanded?: boolean;
    // Low-risk classifier allows since the last turn ended; shown as a count, not rows.
    readonly autoApprovals?: readonly TuiAutoApproval[];
    // The tool whose review ended with no answer; a cancel draws its note at turn end.
    readonly unansweredReviewTool?: string;
    readonly admission?: TuiAdmissionState;
    readonly modelSettingsHistory?: readonly {
        readonly settings: ModelTurnSettings;
        readonly origin: "agent-default" | "user";
        readonly timestamp: string;
    }[];
    readonly modelSettingsOrigin?: "agent-default" | "user";
    readonly approvalModeOrigin?: "agent-default" | "user";
    readonly compactingSince?: number;
    readonly compactionStrategy?: string;
    readonly compactionProvider?: string;
    readonly compactionModel?: string;
    readonly agent?: {
        readonly name: string;
        readonly tools?: readonly string[];
        readonly skills?: readonly string[];
        readonly posture?: string;
        readonly forbiddenAccess?: readonly string[];
    };
}

export interface TuiAdmissionStep {
    readonly step: string;
    readonly label: string;
    readonly status: "running" | "passed" | "failed" | "skipped";
    readonly detail?: string;
}

export interface TuiAdmissionState {
    readonly requestId: string;
    readonly subject: string;
    readonly steps: readonly TuiAdmissionStep[];
    readonly verdict?: PoolAdmissionVerdict;
    readonly provider?: string;
    readonly model?: string;
    readonly reason?: string;
    readonly statusCode?: number;
    readonly verifiedLevels?: number;
    readonly settled?: boolean;
}


export {
    applyTuiTheme,
    TUI_ACCENT,
    TUI_BACKGROUND,
    TUI_CHROME,
    TUI_CRITICAL,
    TUI_DANGER,
    TUI_DIFF_ADDED,
    TUI_DIFF_REMOVED,
    TUI_ELEMENT,
    TUI_HUD,
    TUI_INPUT,
    TUI_MENU,
    TUI_MUTED,
    TUI_NOTICE,
    TUI_PANEL,
    TUI_SELECTION_TEXT,
    TUI_SUCCESS,
    TUI_TEXT,
};

export function attachmentLabel(attachment: AttachmentRef): string {
    return attachment.name ?? "attached image";
}

export function userEntryShows(
    entry: TuiTranscriptEntry | undefined,
    text: string,
    attachments?: readonly AttachmentRef[],
): boolean {
    return entry?.kind === "user"
        && entry.text === text
        && sameAttachments(
            entryAttachments(entry),
            (attachments ?? []).map(attachmentLabel),
        );
}

export function createTuiState(): TuiState {
    return {
        entries: [],
        working: false,
        queuedPrompts: [],
        queueDraining: false,
        historyWindow: EMPTY_HISTORY_WINDOW,
        knownUserTexts: [],
        knownUserPrompts: [],
    };
}

export function beginTuiTurn(
    state: TuiState,
    prompt: string,
    attachments?: readonly AttachmentRef[],
    dimmedPrefix?: number,
): TuiState {
    return {
        ...state,
        entries: [...state.entries, userEntry(prompt, attachments, dimmedPrefix)],
        working: true,
        finishedReply: false,
        replyStreaming: false,
        lateSubagentUpdates: undefined,
        transcriptStarted: true,
    };
}

export function queueTuiPrompt(state: TuiState, prompt: string): TuiState {
    return {
        ...state,
        finishedReply: false,
        replyStreaming: false,
        lateSubagentUpdates: undefined,
        queuedPrompts: [
            ...state.queuedPrompts,
            { content: prompt, state: "held" as const },
        ],
    };
}

export function beginNextQueuedTuiTurn(state: TuiState): TuiState {
    const [prompt, ...queuedPrompts] = state.queuedPrompts;
    if (prompt === undefined) {
        return state;
    }

    return {
        ...state,
        entries: [...state.entries, { kind: "user", text: prompt.content }],
        working: true,
        transcriptStarted: true,
        queuedPrompts,
        finishedReply: false,
        replyStreaming: false,
        lateSubagentUpdates: undefined,
    };
}

function toTuiQueuedPrompt(
    prompt: {
        readonly content: string;
        readonly attachmentIds?: readonly string[];
        readonly state?: "held" | "released";
    },
): TuiQueuedPrompt {
    const images = prompt.attachmentIds?.length ?? 0;
    return {
        content: prompt.content,
        ...(images === 0 ? {} : { images }),
        state: prompt.state ?? "held",
    };
}

export function renderTuiQueuedPrompt(state: TuiState): string {
    const prompt = state.queuedPrompts[0];
    if (prompt === undefined) {
        return "";
    }

    const images = prompt.images ?? 0;
    const imageLabel = images === 0 ? "" : images === 1 ? "[Image]" : `[${images} images]`;
    const summary = prompt.content.replace(/\s+/g, " ").trim();
    const room = imageLabel === "" ? 48 : 48 - imageLabel.length - 1;
    const text = summary.length > room
        ? `${summary.slice(0, room - 1)}…`
        : summary;
    const compact = [imageLabel, text].filter((part) => part !== "").join(" ");
    const remaining = state.queuedPrompts.length - 1;
    const phase = prompt.state === "released" ? "sending" : "queued";
    const waiting = prompt.state === "held" && state.entries.some((entry) =>
        entry.kind === "tool" && entry.tool === "subagent" && entry.active === true
    );
    return `${phase} · ${compact}${remaining === 0 ? "" : ` · +${remaining}`}`
        + (waiting ? " · waits for subagent" : "");
}

export function isLateSubagentUpdate(state: TuiState, update: AgentUpdate): boolean {
    return update.type === "task_notification"
        && state.finishedReply === true
        && update.sourceKind !== "extension"
        && update.sourceKind !== "project_thread"
        && parseMessageAllFacts("facts" in update ? update.facts : undefined) === undefined
        && update.kind !== "peer"
        && !state.entries.some((entry) => entry.kind !== "diff" && entry.delivery?.id === update.deliveryId);
}

export function clearLateSubagentUpdates(state: TuiState): TuiState {
    return state.lateSubagentUpdates === undefined ? state : { ...state, lateSubagentUpdates: undefined };
}

export function applyAgentUpdate(state: TuiState, update: AgentUpdate): TuiState {
    // Text deltas build on held whitespace; every other update ends that run.
    const current = update.type === "assistant_delta"
        ? state
        : dropPendingAssistantText(state);
    const history = update.type === "history"
        ? mergeHistoryUpdate(current.historyWindow ?? EMPTY_HISTORY_WINDOW, update)
        : undefined;
    const historyWindow = history?.window ?? current.historyWindow;
    const knownUserTexts = history === undefined
        ? current.knownUserTexts
        : mergeKnownUserTexts(
            current.knownUserTexts ?? [],
            history,
            update.type === "history" ? update.entries : [],
        );
    const knownUserPrompts = history === undefined
        ? current.knownUserPrompts
        : mergeKnownUserPrompts(
            current.knownUserPrompts ?? [],
            history,
            update.type === "history" ? update.entries : [],
        );
    const effective = history !== undefined && update.type === "history"
        ? { ...update, entries: history.window.entries }
        : update;
    const next = applyTuiUpdate({ ...current, historyWindow, knownUserTexts, knownUserPrompts }, effective);
    const before = state.threadFacts ?? EMPTY_THREAD_FACTS;
    const threadFacts = applyThreadUpdate(before, effective, Date.now());
    const withFacts = threadFacts === before ? next : { ...next, threadFacts };
    return historyWindow === current.historyWindow
        && knownUserTexts === current.knownUserTexts
        && knownUserPrompts === current.knownUserPrompts
        ? withFacts
        : { ...withFacts, historyWindow, knownUserTexts, knownUserPrompts };
}

function earlierHistoryText(status: EarlierHistoryStatus): string {
    if (status === "loading") return EARLIER_HISTORY_LOADING_TEXT;
    if (status === "failed") return EARLIER_HISTORY_FAILED_TEXT;
    return EARLIER_HISTORY_TOO_LARGE_TEXT;
}

function withEarlierHistoryRow(
    entries: readonly TuiTranscriptEntry[],
    status: EarlierHistoryStatus | undefined,
): TuiTranscriptEntry[] {
    return status === undefined
        ? [...entries]
        : [{ kind: "notice", text: earlierHistoryText(status), historyStatus: status }, ...entries];
}

function withoutEarlierHistoryRow(
    entries: readonly TuiTranscriptEntry[],
): TuiTranscriptEntry[] {
    return entries.filter((entry) =>
        entry.kind === "diff" || entry.historyStatus === undefined
    );
}

export function setEarlierHistoryStatus(
    state: TuiState,
    status: EarlierHistoryStatus | undefined,
): TuiState {
    return {
        ...state,
        earlierHistory: status,
        entries: withEarlierHistoryRow(withoutEarlierHistoryRow(state.entries), status),
    };
}

// A stored row can still be streaming; its delta lives on the rendered row, not
// in the checkpoint, so keep the longer text and the live tool state.
function withLiveRowContent(
    canonical: readonly TuiTranscriptEntry[],
    current: readonly TuiTranscriptEntry[],
): readonly TuiTranscriptEntry[] {
    const liveById = new Map<string, TuiTranscriptEntry>();
    for (const row of current) {
        if (row.kind !== "diff" && row.entryId !== undefined) {
            liveById.set(row.entryId, row);
        }
    }
    return canonical.map((row) => {
        if (row.kind === "diff" || row.entryId === undefined) return row;
        const live = liveById.get(row.entryId);
        if (live === undefined) return row;
        if (
            live.kind === "assistant" && row.kind === "assistant"
            && live.text.length > row.text.length
            && live.text.startsWith(row.text)
        ) {
            return { ...row, text: live.text };
        }
        if (
            live.kind === "tool" && row.kind === "tool"
            && ((live.active === true && row.active !== true)
                || (live.hasResult === true && row.hasResult !== true))
        ) {
            return {
                ...row,
                ...(live.active === true ? { active: true } : {}),
                ...(live.hasResult === true ? { hasResult: true } : {}),
                ...(live.result === true ? { result: true } : {}),
            };
        }
        return row;
    });
}

function rebuildStoredEntries(
    state: TuiState,
    wireEntries: readonly TranscriptEntry[],
    reopenedTurnFinishedAt: number | undefined,
    liveTail: readonly TuiTranscriptEntry[],
    preserveStreaming: boolean,
): readonly TuiTranscriptEntry[] {
    const canonical = applyToolDetailPreference(
        toTuiTranscriptEntries(wireEntries, reopenedTurnFinishedAt, undefined, state.sessionId),
        state.toolDetailsExpanded,
    );
    const base = preserveStreaming
        ? withLiveRowContent(canonical, state.entries)
        : preserveLiveReviewEntries(state.entries, canonical);
    const combined = [...preserveDeliveryLabels(base, state.entries), ...liveTail];
    return settleTrailingThoughts(foldAdjacentThoughts(hoistStrandedThoughts(combined)));
}

function trailingLiveRows(
    entries: readonly TuiTranscriptEntry[],
    loaded: HistoryWindow,
    merged: HistoryWindow,
    reopenedTurnFinishedAt: number | undefined,
): TuiTranscriptEntry[] {
    const loadedIds = new Set(
        loaded.entries.flatMap((entry) => {
            const id = "id" in entry ? entry.id : undefined;
            return id === undefined ? [] : [id];
        }),
    );
    const mergedIds = new Set(
        merged.entries.flatMap((entry) => {
            const id = "id" in entry ? entry.id : undefined;
            return id === undefined ? [] : [id];
        }),
    );
    let lastStored = -1;
    for (let index = 0; index < entries.length; index += 1) {
        const row = entries[index]!;
        if (row.kind !== "diff" && row.entryId !== undefined && loadedIds.has(row.entryId)) {
            lastStored = index;
        }
    }
    const storedUserTexts = new Set(
        merged.entries.flatMap((entry) => entry.kind === "user" ? [entry.text] : []),
    );
    const rebuiltLast = toTuiTranscriptEntries(merged.entries, reopenedTurnFinishedAt).at(-1);
    let atRebuiltEnd = true;
    return entries.slice(lastStored + 1).filter((row) => {
        if (atRebuiltEnd && row.kind === "worked" && row.liveOnly !== true
            && row.autoApprovals === undefined
            && rebuiltLast?.kind === "worked" && row.text === rebuiltLast.text) {
            return false;
        }
        atRebuiltEnd = false;
        if (row.kind === "diff") return true;
        if (row.entryId !== undefined && mergedIds.has(row.entryId)) return false;
        if (row.kind === "user" && storedUserTexts.has(row.text)) return false;
        return true;
    });
}

export function applyHistoryPage(
    state: TuiState,
    page: HistoryPageSlice,
): TuiState {
    const loaded = state.historyWindow ?? EMPTY_HISTORY_WINDOW;
    const merged = prependHistoryPage(loaded, page);
    if (merged.kind === "keep") {
        return setEarlierHistoryStatus(state, undefined);
    }
    if (merged.kind === "advance") {
        return {
            ...setEarlierHistoryStatus(state, undefined),
            historyWindow: merged.window,
        };
    }
    const entries = rebuildStoredEntries(
        state,
        merged.window.entries,
        state.reopenedTurnFinishedAt,
        trailingLiveRows(state.entries, loaded, merged.window, state.reopenedTurnFinishedAt),
        true,
    );
    const facts = state.threadFacts ?? EMPTY_THREAD_FACTS;
    return {
        ...state,
        historyWindow: merged.window,
        earlierHistory: undefined,
        knownUserTexts: historyUserTexts(merged.window.entries),
        knownUserPrompts: historyUserPrompts(merged.window.entries),
        entries,
        threadFacts: {
            stored: projectStoredEntries(merged.window.entries),
            live: facts.live,
        },
        transcriptStarted: state.transcriptStarted === true || merged.window.entries.length > 0,
    };
}

// Retry activity ends when the attempt answers or works, or the turn's model
// falls back; an effort change or a subagent fallback leaves it running.
function clearModelActivity(state: TuiState): TuiState {
    return state.modelActivity === undefined
        ? state
        : { ...state, modelActivity: undefined };
}

function applyTuiUpdate(state: TuiState, update: AgentUpdate): TuiState {
    if (update.type === "prompt_admission") return state;
    // The TUI does not request reasoning progress, so none reaches it.
    if (update.type === "assistant_thinking_progress") {
        return clearModelActivity(state);
    }
    if (update.type === "prompt_queue") {
        return {
            ...state,
            ...(update.queue.prompts.length > 0 ? {
                finishedReply: false, replyStreaming: false, lateSubagentUpdates: undefined,
            } : {}),
            queuedPrompts: update.queue.prompts.map(toTuiQueuedPrompt),
            queueDraining: update.queue.draining,
        };
    }
    if (update.type === "model_activity") {
        const next = update.replacesPartialAttempt === true
            ? discardPartialModelAttempt(state)
            : state;
        return { ...next, modelActivity: update };
    }
    if (update.type === "assistant_delta") {
        return clearModelActivity(appendAssistantText({
            ...state, replyStreaming: state.replyStreaming === true || update.text.trim().length > 0,
        }, update.text));
    }
    if (update.type === "assistant_thinking") {
        return clearModelActivity(appendThinkingText(state, update.text));
    }
    if (update.type === "tool_started") {
        const waitProcessId = processReadId(update.tool, update.args);
        const entries = waitProcessId === undefined
            ? withToolEntry(state.entries, update.tool, update.args, true)
            : withWaitPoll(
                state.entries,
                waitProcessId,
                waitCommandText(state.entries, waitProcessId),
                true,
            );
        return {
            ...clearModelActivity(state),
            replyStreaming: false,
            ...(state.autoApprovals === undefined ? {} : {
                autoApprovals: pairAutoApproval(state.autoApprovals, update.tool, update.args),
            }),
            entries: applyToolDetailPreference(entries, state.toolDetailsExpanded),
        };
    }
    if (update.type === "tool_review") {
        if (update.decision === "allow" && update.riskLevel === "low") {
            return {
                ...state,
                autoApprovals: [
                    ...(state.autoApprovals ?? []),
                    { tool: update.tool, reason: update.reason },
                ],
            };
        }
        if (update.decision === "allow") {
            return appendEntry(state, {
                kind: "review",
                text: `Classifier allowed ${update.tool}`
                    + ` (risk: ${update.riskLevel},`
                    + ` authorization: ${update.userAuthorization}):`
                    + ` ${update.reason}`,
            });
        }
        if (update.decision === "deny"
            && update.effectiveAuthorization === "approved_once") {
            return appendEntry(state, {
                kind: "review",
                text: `Classifier denied ${update.tool} (risk: ${update.riskLevel},`
                    + ` authorization: approved once): ${update.reason}`,
            });
        }
        const withheld = update.args === undefined ? state : {
            ...state,
            entries: applyToolDetailPreference(
                withWithheldToolEntry(state.entries, update.tool, update.args),
                state.toolDetailsExpanded,
            ),
        };
        if (update.decision === "deny") {
            const row = classifierDenialRow(update.tool, {
                kind: "denied",
                riskLevel: update.riskLevel,
                reason: update.reason,
            });
            return appendTuiDiagnostic(withheld, row.code, row.message, row.detail);
        }
        // Both end the turn: turn_finished says whether it failed or was cancelled.
        return { ...withheld, unansweredReviewTool: update.tool };
    }
    if (update.type === "tool_breaker_tripped") {
        return appendEntry(state, {
            kind: "notice",
            text: update.action === "withheld"
                ? `[breaker] ${update.tool} withheld for the rest of this turn`
                    + ` after ${update.denials} refusals in a row`
                : `[breaker] turn ended: ${update.tool} was refused`
                    + ` ${update.denials} times in a row after another tool`
                    + " was already withheld",
        });
    }
    if (update.type === "tool_finished") {
        const settled = update.tool === "process"
            ? settleActiveWait(
                state.entries,
                update.output === undefined
                    ? undefined
                    : toolResultText(update.output, update.tool),
                update.exitCode,
            )
            : undefined;
        return {
            ...state,
            entries: applyToolDetailPreference(
                settled ?? finishToolEntry(
                    state.entries,
                    update.tool,
                    update.output,
                    update.processId,
                    update.isError,
                    update.exitCode,
                ),
                state.toolDetailsExpanded,
            ),
        };
    }
    if (update.type === "tool_presentation") {
        return appendPresentation(state, update.presentation);
    }
    if (update.type === "turn_finished") {
        const stopText = stopCauseText(update.stopCause);
        let finished = clearedSubstitution({
            ...state,
            entries: settleTrailingThoughts(applyToolDetailPreference(
                settleToolEntries(state.entries),
                state.toolDetailsExpanded,
            )),
            working: false,
            finishedReply: state.finishedReply === true || (state.replyStreaming === true
                && update.outcome !== "aborted" && update.outcome !== "error" && update.empty !== true
                && update.error === undefined && update.classifierFailure === undefined),
            replyStreaming: false,
            transcriptStarted: true,
            autoApprovals: undefined,
            unansweredReviewTool: undefined,
            modelActivity: undefined,
            compactingSince: undefined,
            compactionStrategy: undefined,
            compactionProvider: undefined,
            compactionModel: undefined,
            ...(update.usage === undefined
                ? {}
                : { sessionUsage: update.usage }),
            extensionState: update.extensionState ?? {},
        });
        if (update.empty === true) {
            finished = appendEntry(finished, emptyTurnEntry());
        } else if (update.outcome === "aborted") {
            if (state.unansweredReviewTool !== undefined) {
                // History puts the same note under the call; drawing it now keeps that refresh a no-op.
                const note = classifierCancelRow(state.unansweredReviewTool);
                finished = appendTuiDiagnostic(finished, note.code, note.message, note.detail);
            }
            finished = appendTuiDiagnostic(
                finished,
                "turn_interrupted",
                update.steered === true
                    ? STEERED_TURN_TEXT
                    : stopText ?? INTERRUPTED_TURN_TEXT,
            );
        } else if (update.outcome === "error" && stopText !== undefined) {
            finished = appendTuiDiagnostic(finished, "turn_interrupted", stopText);
        } else if (update.classifierFailure !== undefined) {
            const text = classifierFailureText(update.classifierFailure);
            finished = appendTuiDiagnostic(
                finished,
                "classifier_failed",
                text.message,
                { headline: text.headline, fix: text.fix },
            );
        } else {
            const error = update.error
                ?? (update.outcome === "error" ? "Model request failed" : undefined);
            if (error !== undefined) {
                const failure = turnErrorDiagnostic(error, update.modelFailure);
                finished = appendTuiDiagnostic(
                    finished,
                    failure.code,
                    failure.message,
                    failure.detail,
                );
            }
        }
        return appendWorkedDivider(finished, update.turnTiming, state.autoApprovals ?? []);
    }
    if (update.type === "agent_failed") {
        return appendTuiDiagnostic({
            ...state,
            entries: applyToolDetailPreference(
                settleToolEntries(state.entries),
                state.toolDetailsExpanded,
            ),
            working: false,
            queuedPrompts: [],
            queueDraining: false,
            autoApprovals: undefined,
            unansweredReviewTool: undefined,
            modelActivity: undefined,
            compactingSince: undefined,
            compactionStrategy: undefined,
            compactionProvider: undefined,
            compactionModel: undefined,
        }, "resident_agent_stopped", update.detail);
    }
    if (update.type === "status") {
        return {
            ...state,
            ...(update.state === "idle"
                ? {
                    entries: settleTrailingThoughts(applyToolDetailPreference(
                        settleToolEntries(state.entries),
                        state.toolDetailsExpanded,
                    )),
                }
                : {}),
            working: update.state !== "idle",
            ...(update.state === "idle" ? { modelActivity: undefined } : {}),
        };
    }
    if (update.type === "task_notification") {
        if (state.entries.some((entry) => entry.kind !== "diff" && entry.delivery?.id === update.deliveryId)) {
            return state;
        }
        const late = isLateSubagentUpdate(state, update);
        const counts = state.lateSubagentUpdates ?? { count: 0, attention: 0 };
        return appendEntry({
            ...state,
            ...(late ? { lateSubagentUpdates: {
                count: counts.count + 1,
                attention: counts.attention + (update.kind === "attention" ? 1 : 0),
            } } : {}),
        }, deliveryEntry(update.sourceAgentId, update.kind ?? "completion", update.content,
            update.sourceKind, update.deliveryId, late, parseMessageAllFacts("facts" in update ? update.facts : undefined), state.sessionId));
    }
    if (update.type === "notice" && update.facts !== undefined) return state;
    if (update.type === "notice" && update.key === "inbox") {
        return appendEntry({
            ...state,
            entries: state.entries.filter((entry) => entry.kind !== "inbox"),
        }, {
            kind: "inbox",
            text: `${update.count} unread inbox entr${
                update.count === 1 ? "y" : "ies"
            }`,
        });
    }
    if (update.type === "prompt_withdrawn") {
        return state;
    }
    if (update.type === "notice" && update.key === "queue_withdraw_empty") {
        return appendEntry(state, {
            kind: "notice",
            text: "Nothing to recall: no queued prompt is waiting",
        });
    }
    if (update.type === "notice" && update.key === "queue_release_empty") {
        return appendEntry(state, {
            kind: "notice",
            text:
                "Nothing left to release: every queued prompt is already running",
        });
    }
    if (update.type === "notice") {
        // A notice is never in history, so a history refresh would drop it unless it is live-only.
        return update.text === undefined ? state : appendEntry(state, { kind: "notice", text: update.text, liveOnly: true });
    }
    if (update.type === "hook_context") {
        return appendEntry(state, hookContextEntry(update.phase, update.source, update.display));
    }
    if (update.type === "history") {
        const reopenedTurnFinishedAt = state.transcriptStarted === true
            || state.working || (update.status !== undefined && update.status !== "idle")
            ? state.reopenedTurnFinishedAt
            : update.entries.findLast((entry) => entry.kind !== "harness")
                ?.turnTiming?.finishedAt;
        const canonicalEntries = applyToolDetailPreference(
            toTuiTranscriptEntries(update.entries, reopenedTurnFinishedAt, state.thinkingExpanded, state.sessionId),
            state.toolDetailsExpanded,
        );
        return withLiveThinking({
            ...state,
            transcriptStarted: state.transcriptStarted === true || update.entries.length > 0,
            reopenedTurnFinishedAt,
            finishedReply: state.transcriptStarted !== true && !state.working
                && (update.status === undefined || update.status === "idle")
                && (update.promptQueue?.prompts.length ?? 0) === 0
                ? historyHasFinishedReply(update.entries) : state.finishedReply,
            entries: withEarlierHistoryRow(settleTrailingThoughts(foldAdjacentThoughts(
                hoistStrandedThoughts(
                    preserveDeliveryLabels(preserveLiveReviewEntries(state.entries, canonicalEntries), state.entries, true),
                ),
            )), state.earlierHistory),
            ...(update.context === undefined
                ? {}
                : {
                    context: keepLastContextRecipe(
                        update.context,
                        state.context,
                    ),
                }),
            ...(update.usage === undefined
                ? {}
                : { sessionUsage: update.usage }),
            extensionState: update.extensionState ?? {},
            ...(update.promptQueue === undefined
                ? {}
                : {
                    queuedPrompts: update.promptQueue.prompts.map(
                        toTuiQueuedPrompt,
                    ),
                    queueDraining: update.promptQueue.draining,
                }),
            ...(update.status === undefined
                ? {}
                : { working: update.status !== "idle" }),
        });
    }
    if (update.type === "context") {
        return { ...state, context: update.measurement };
    }
    if (update.type === "user_prompt") {
        const nextState = {
            ...state,
            transcriptStarted: true,
            working: true,
            finishedReply: false,
            replyStreaming: false,
            lateSubagentUpdates: undefined,
            modelActivity: undefined,
        };
        if (userEntryShows(state.entries.at(-1), update.content, update.attachments)) {
            return nextState;
        }
        return appendEntry(nextState, userEntry(update.content, update.attachments));
    }
    if (update.type === "ui_request") {
        return state;
    }
    if (update.type === "ui_request_closed") {
        return state;
    }
    if (update.type === "model_settings") {
        return finishAdmissionFromSnapshot({
            ...(appliesToSettings(state.effortSubstitution, update.settings)
                ? state
                : { ...state, effortSubstitution: undefined }),
            modelSettings: update.settings,
            ...(update.origin === undefined
                ? {}
                : { modelSettingsOrigin: update.origin }),
        }, update.settings);
    }
    if (update.type === "agent_selected") {
        const next = {
            ...state,
            agent: {
                name: update.name,
                ...(update.tools === undefined ? {} : { tools: update.tools }),
                ...(update.skills === undefined
                    ? {}
                    : { skills: update.skills }),
                ...(update.posture === undefined
                    ? {}
                    : { posture: update.posture }),
                ...(update.forbiddenAccess === undefined
                    ? {}
                    : { forbiddenAccess: update.forbiddenAccess }),
            },
        };
        return appendTuiNotice(
            next,
            update.notice ?? `Switched to ${update.name}.`,
            "soft",
        );
    }
    if (update.type === "customization_sources") return state;
    if (update.type === "agent_catalog") {
        return state;
    }
    if (update.type === "agent_rejected") {
        return appendTuiNotice(state, update.reason);
    }
    if (
        update.type === "skill_catalog"
        || update.type === "skill_invocation_accepted"
        || update.type === "skill_invocation_rejected"
    ) {
        return state;
    }
    if (update.type === "session_model_settings_history") {
        return { ...state, modelSettingsHistory: update.entries };
    }
    if (update.type === "pool_admission_progress") {
        return applyAdmissionProgress(state, update);
    }
    if (update.type === "pool_admission_result") {
        return applyAdmissionResult(state, update);
    }
    if (update.type === "model_settings_rejected") {
        return state;
    }
    if (update.type === "permissions") {
        const next = {
            ...state,
            approvalMode: update.mode,
            ...(update.inspection === undefined
                ? {}
                : { permissionInspection: update.inspection }),
            ...(update.origin === undefined
                ? {}
                : { approvalModeOrigin: update.origin }),
        };
        return update.warning === undefined
            ? next
            : appendTuiNotice(next, update.warning);
    }
    if (update.type === "permissions_rejected") {
        return state;
    }
    if (
        update.type === "session_name"
        || update.type === "session_name_rejected"
        || update.type === "session_folders"
        || update.type === "session_folder_rejected"
    ) {
        return state;
    }
    if (
        update.type === "oneshot_result"
        || update.type === "oneshot_rejected"
    ) {
        return state;
    }
    if (
        update.type === "timeline"
        || update.type === "timeline_action_preview"
        || update.type === "timeline_action_applied"
        || update.type === "timeline_action_rejected"
    ) {
        return state;
    }
    if (
        update.type === "image_attached"
        || update.type === "image_attachment_rejected"
    ) {
        return state;
    }
    if (update.type === "prompt_rejected") {
        return appendTuiNotice({ ...state, working: false }, update.reason);
    }
    if (update.type === "compaction") {
        return applyCompaction(state, update);
    }
    if (update.type === "model_substitution") {
        if (update.source === "subagent") {
            return appendEntry(state, substitutionEntry(update));
        }
        if (update.scope === "model") {
            return appendEntry({
                ...clearModelActivity(state),
                modelFallback: {
                    from: update.model,
                    to: update.using ?? update.model,
                },
            }, substitutionEntry(update));
        }
        const substitution: TuiEffortSubstitution = {
            model: update.model,
            requested: update.requested,
            ...(update.using === undefined ? {} : { effective: update.using }),
        };
        const next = {
            ...state,
            effortSubstitution: substitution,
            turnSubstituted: true,
        };
        return sameSubstitution(state.effortSubstitution, substitution)
            ? next
            : appendEntry(next, substitutionEntry(update));
    }
    return assertNever(update);
}

function discardPartialModelAttempt(state: TuiState): TuiState {
    const withoutLiveThinking = dropTuiThinking(state);
    const entries = [...withoutLiveThinking.entries];
    if (entries.at(-1)?.kind === "assistant") {
        entries.pop();
    }
    while (entries.at(-1)?.kind === "thought") {
        entries.pop();
    }
    return { ...withoutLiveThinking, entries };
}

function settleTrailingThoughts(
    entries: readonly TuiTranscriptEntry[],
): readonly TuiTranscriptEntry[] {
    let thoughtStart = entries.length;
    while (thoughtStart > 0 && entries[thoughtStart - 1]?.kind === "thought") {
        thoughtStart -= 1;
    }
    if (thoughtStart === entries.length
        || entries[thoughtStart - 1]?.kind !== "assistant") {
        return entries;
    }

    const next = [...entries];
    const thoughts = next.splice(thoughtStart) as TuiTextTranscriptEntry[];
    next.splice(thoughtStart - 1, 0, ...foldThoughts(thoughts));
    return next;
}

function hoistStrandedThoughts(
    entries: readonly TuiTranscriptEntry[],
): readonly TuiTranscriptEntry[] {
    let thoughtStart = entries.length;
    while (thoughtStart > 0 && entries[thoughtStart - 1]?.kind === "thought") {
        thoughtStart -= 1;
    }
    let insert = thoughtStart;
    while (insert > 0 && entries[insert - 1]?.kind === "notice") {
        insert -= 1;
    }
    if (thoughtStart === entries.length || insert === thoughtStart) {
        return entries;
    }
    const next = [...entries];
    const thoughts = next.splice(thoughtStart);
    next.splice(insert, 0, ...thoughts);
    return next;
}

function foldAdjacentThoughts(
    entries: readonly TuiTranscriptEntry[],
): readonly TuiTranscriptEntry[] {
    const next: TuiTranscriptEntry[] = [];
    for (const entry of entries) {
        const previous = next.at(-1);
        if (entry.kind === "thought" && previous?.kind === "thought") {
            next[next.length - 1] = mergeThoughts(previous, entry);
        } else {
            next.push(entry);
        }
    }
    return next;
}

function foldThoughts(
    thoughts: readonly TuiTextTranscriptEntry[],
): readonly TuiTextTranscriptEntry[] {
    const first = thoughts[0];
    if (first === undefined) {
        return thoughts;
    }
    return [thoughts.slice(1).reduce(mergeThoughts, first)];
}

function applyCompaction(
    state: TuiState,
    update: CompactionUpdate,
): TuiState {
    if (update.phase === "started") {
        const started = {
            ...state,
            // Automatic compaction only runs inside a turn, and it runs before that turn's user_prompt arrives.
            ...(update.trigger === "automatic" ? { working: true } : {}),
            compactingSince: Date.now(),
            compactionStrategy: update.strategy,
            compactionProvider: update.provider,
            compactionModel: update.model,
        };
        return update.warning === undefined
            ? started
            : appendTuiNotice(started, update.warning);
    }
    if (update.outcome === "busy") {
        // A refused manual request. It had no started phase of its own, so it must not clear the mark of a compaction that is still running.
        return appendTuiNotice(
            state,
            "Compaction runs between turns. Try again once this one finishes.",
        );
    }
    state = {
        ...state,
        compactingSince: undefined,
        compactionStrategy: undefined,
        compactionProvider: undefined,
        compactionModel: undefined,
    };
    const droppedNotice = droppedCompactionNotice(update.strategy);
    if (update.outcome === "compacted") {
        return appendTuiNotice(
            state,
            droppedNotice ?? ("Earlier messages were summarized. They are still shown here, but "
                + "the model now sees a summary and selected excerpts instead."),
        );
    }
    if (update.outcome === "not_needed") {
        return appendTuiNotice(
            state,
            "Could not summarize: the model's context window is not known, "
                + "so there is no size to summarize down to. Set "
                + "compaction.target_tokens or compaction.trigger_tokens to "
                + "give it one.",
        );
    }
    if (update.outcome === "no_boundary") {
        return appendTuiNotice(
            state,
            failedDropNotice(update.strategy, update.reason) ?? `Could not summarize${
                update.reason === undefined ? "" : `: ${update.reason}`
            }`,
        );
    }
    if (update.outcome === "cancelled") {
        return appendTuiNotice(
            state,
            "Compaction stopped. The earlier messages were left as they were.",
        );
    }
    if (update.outcome === "rejected" || update.outcome === "unavailable") {
        return appendTuiNotice(
            state,
            failedDropNotice(update.strategy, update.reason) ?? `Could not summarize the earlier messages${
                update.reason === undefined ? "" : `: ${update.reason}`
            }`,
        );
    }
    return state;
}

export function beginTuiAdmission(
    state: TuiState,
    requestId: string,
    subject: string,
): TuiState {
    const admission: TuiAdmissionState = { requestId, subject, steps: [] };
    return withAdmissionEntry({ ...state, admission }, admission);
}

function applyAdmissionProgress(
    state: TuiState,
    update: PoolAdmissionProgressUpdate,
): TuiState {
    const current = state.admission?.requestId === update.requestId
        ? state.admission
        : { requestId: update.requestId, subject: "model", steps: [] };
    const seen = current.steps.some((step) => step.step === update.step);
    const next: TuiAdmissionState = {
        ...current,
        steps: seen
            ? current.steps.map((step) =>
                step.step === update.step
                    ? {
                        step: update.step,
                        label: update.label,
                        status: update.status,
                        ...(update.detail === undefined
                            ? {}
                            : { detail: update.detail }),
                    }
                    : step
            )
            : [...current.steps, {
                step: update.step,
                label: update.label,
                status: update.status,
                ...(update.detail === undefined
                    ? {}
                    : { detail: update.detail }),
            }],
    };
    return withAdmissionEntry({ ...state, admission: next }, next);
}

function applyAdmissionResult(
    state: TuiState,
    update: PoolAdmissionResultUpdate,
): TuiState {
    const current = state.admission?.requestId === update.requestId
        ? state.admission
        : {
            requestId: update.requestId,
            subject: `${update.provider}/${update.model}`,
            steps: [],
        };
    const next: TuiAdmissionState = {
        ...current,
        verdict: update.verdict,
        provider: update.provider,
        model: update.model,
        ...(update.reason === undefined ? {} : { reason: update.reason }),
        ...(update.statusCode === undefined
            ? {}
            : { statusCode: update.statusCode }),
    };
    const settled: TuiAdmissionState = update.verdict === "added"
        ? next
        : { ...next, settled: true };
    return withAdmissionEntry({ ...state, admission: settled }, settled);
}

function finishAdmissionFromSnapshot(
    state: TuiState,
    settings: ModelTurnSettings,
): TuiState {
    const admission = state.admission;
    if (admission?.verdict !== "added" || admission.settled === true) {
        return state;
    }
    const entry = settings.pooled?.find((candidate) =>
        candidate.provider === admission.provider
        && candidate.model === admission.model
    );
    const finished: TuiAdmissionState = {
        ...admission,
        ...(entry === undefined ? {} : { verifiedLevels: entry.levels.length }),
        settled: true,
    };
    return withAdmissionEntry({ ...state, admission: finished }, finished);
}

export function admissionStepMark(status: TuiAdmissionStep["status"]): string {
    if (status === "running") return "…";
    if (status === "passed") return "✓";
    if (status === "failed") return "✗";
    return "−";
}

export function tuiAdmissionStepLines(
    admission: TuiAdmissionState,
): readonly string[] {
    return admission.steps.map((step) => {
        const detail = step.detail === undefined ? "" : `: ${step.detail}`;
        const skipped = step.status === "skipped" ? " (skipped)" : "";
        return `  ${admissionStepMark(step.status)} ${step.label}${skipped}${detail}`;
    });
}

export function tuiPoolListing(
    pooled: readonly PooledModel[] | undefined,
): string {
    if (pooled === undefined || pooled.length === 0) {
        return "You have no favorites yet. Ctrl+S in the model picker keeps one.";
    }
    const lines = pooled.map((entry) => {
        const effort = entry.defaultLevel ?? "provider default";
        const state = entry.verified ? "verified" : "unverified";
        const availability = entry.available ? "" : ", unavailable right now";
        const named = entry.poolName === undefined
            ? entry.model
            : `${entry.poolName} (${entry.model})`;
        return `  ${named} · ${effort} · ${state} · ${entry.provider}${availability}`;
    });
    return [`Favorites (${pooled.length}):`, ...lines].join("\n");
}

export function tuiAdmissionVerdictLine(
    admission: TuiAdmissionState,
): string | undefined {
    if (admission.verdict === "added") {
        return admission.verifiedLevels === undefined
            ? "Kept in your favorites"
            : `Kept in your favorites (${admission.verifiedLevels} ${
                admission.verifiedLevels === 1 ? "level" : "levels"
            } verified)`;
    }
    if (admission.verdict === "incompatible") {
        return `Not pinned, incompatible${
            admission.reason === undefined ? "" : `: ${admission.reason}`
        }`;
    }
    if (admission.verdict === "pool_write_refused") {
        return `Not kept, your favorites were left untouched${
            admission.reason === undefined ? "" : `: ${admission.reason}`
        }`;
    }
    if (admission.verdict === "unavailable") {
        return `Provider unavailable${
            admission.statusCode === undefined
                ? ""
                : ` (HTTP ${admission.statusCode})`
        }${admission.reason === undefined ? "" : `: ${admission.reason}`}`;
    }
    return undefined;
}

function admissionChecklistParts(
    admission: TuiAdmissionState,
): { readonly text: string; readonly diagnostic?: TuiDiagnostic } {
    const text = [
        admission.verdict === undefined
            ? `Verifying ${admission.subject}…`
            : `Verifying ${admission.subject}`,
        ...tuiAdmissionStepLines(admission),
    ].join("\n");
    const verdict = tuiAdmissionVerdictLine(admission);
    if (verdict === undefined) {
        return { text };
    }
    if (admission.verdict === "added") {
        return { text: `${text}\n${verdict}` };
    }
    return {
        text,
        diagnostic: resolveTuiDiagnostic(
            "unknown",
            admission.verdict === "unavailable"
                ? `${verdict}. Select the model again to retry.`
                : verdict,
        ),
    };
}

export function dropTuiAdmission(
    state: TuiState,
    requestId: string,
): TuiState {
    return {
        ...state,
        entries: state.entries.filter((entry) =>
            !(entry.kind === "notice" && entry.admission === requestId)
        ),
        ...(state.admission?.requestId === requestId
            ? { admission: undefined }
            : {}),
    };
}

/** The one checklist entry for this request, rewritten in place as its steps change state. */
function withAdmissionEntry(
    state: TuiState,
    admission: TuiAdmissionState,
): TuiState {
    const entry: TuiTranscriptEntry = {
        kind: "notice",
        ...admissionChecklistParts(admission),
        admission: admission.requestId,
    };
    const index = state.entries.findLastIndex((candidate) =>
        candidate.kind === "notice"
        && candidate.admission === admission.requestId
    );
    return index === -1
        ? appendEntry(state, entry)
        : {
            ...state,
            entries: state.entries.map((candidate, at) =>
                at === index ? entry : candidate
            ),
        };
}

function sameSubstitution(
    left: TuiEffortSubstitution | undefined,
    right: TuiEffortSubstitution,
): boolean {
    return left !== undefined
        && left.model === right.model
        && left.requested === right.requested
        && left.effective === right.effective;
}

function appliesToSettings(
    substitution: TuiEffortSubstitution | undefined,
    settings: ModelTurnSettings | undefined,
): boolean {
    return substitution !== undefined
        && settings?.model === substitution.model
        && (settings.reasoningEffort ?? "default") === substitution.requested;
}

function clearedSubstitution(state: TuiState): TuiState {
    state = state.modelFallback === undefined
        ? state
        : { ...state, modelFallback: undefined };
    const substitution = state.effortSubstitution;
    if (substitution === undefined) {
        return state;
    }
    if (state.turnSubstituted === true) {
        return { ...state, turnSubstituted: false };
    }
    const cleared = {
        ...state,
        effortSubstitution: undefined,
        turnSubstituted: false,
    };
    return appliesToSettings(substitution, state.modelSettings)
        ? appendTuiNotice(
            cleared,
            `Reasoning effort "${substitution.requested}" is available again`
                + ` on ${substitution.model}.`,
        )
        : cleared;
}

function substitutionEntry(
    substitution: ModelSubstitution,
): TuiTranscriptEntry {
    return {
        kind: "substitution",
        text: formatModelSubstitution(substitution),
    };
}

export function appendTuiNotice(
    state: TuiState,
    message: string,
    tone?: "primary" | "soft" | "error" | "success",
    supersedes?: string,
): TuiState {
    return placeTuiNotice(state, {
        kind: "notice",
        text: message,
        liveOnly: true,
        ...(tone === undefined ? {} : { tone }),
        ...(supersedes === undefined ? {} : { supersedes }),
    });
}

// A card notice renders as a shaded band instead of a bare line.
export function appendTuiNoticeCard(
    state: TuiState,
    message: string,
    summary: string,
    supersedes: string,
): TuiState {
    return placeTuiNotice(state, {
        kind: "notice",
        text: message,
        summary,
        liveOnly: true,
        card: true,
        expanded: state.toolDetailsExpanded === true,
        supersedes,
    });
}

function placeTuiNotice(state: TuiState, entry: TuiTextTranscriptEntry): TuiState {
    const previous = state.entries.at(-1);
    if (
        entry.supersedes !== undefined && previous?.kind === "notice"
        && previous.supersedes === entry.supersedes
    ) {
        return {
            ...state,
            entries: state.entries.map((existing, index) =>
                index === state.entries.length - 1 ? entry : existing
            ),
        };
    }
    return appendEntry(state, entry);
}

// The lines a superseding card carries forward, minus its trailing footer.
export function tuiNoticeCardLines(
    state: TuiState,
    supersedes: string,
    footer: string,
): readonly string[] {
    const previous = state.entries.at(-1);
    if (
        previous?.kind !== "notice" || previous.card !== true
        || previous.supersedes !== supersedes
    ) {
        return [];
    }
    return previous.text.split("\n").filter((line) => line !== footer);
}

const ATTACHMENT_ERROR_PREFIX = "Image attachment unavailable:";

interface TurnErrorDiagnostic {
    readonly code: TuiDiagnosticCode;
    readonly message: string;
    readonly detail?: TuiDiagnosticDetail;
}

function turnErrorDiagnostic(
    error: string,
    modelFailure: ModelFailure | undefined,
): TurnErrorDiagnostic {
    if (error.startsWith(ATTACHMENT_ERROR_PREFIX)) {
        return {
            code: "attachment_failed",
            message: error.slice(ATTACHMENT_ERROR_PREFIX.length).trim(),
        };
    }
    if (modelFailure === undefined) {
        return { code: "model_request_failed", message: error };
    }
    const text = modelFailureText(modelFailure);
    return {
        code: "model_request_failed",
        message: text.message,
        detail: { fix: text.fix },
    };
}

export function appendTuiDiagnostic(
    state: TuiState,
    code: TuiDiagnosticCode,
    message: string,
    detail: TuiDiagnosticDetail = {},
): TuiState {
    const previous = state.entries.at(-1);
    const diagnostic = resolveTuiDiagnostic(code, message, detail);
    if (
        previous?.kind === "notice"
        && previous.text === ""
        && previous.diagnostic?.code === code
        && previous.diagnostic.message === message
        && tuiDiagnosticHeadline(previous.diagnostic)
            === tuiDiagnosticHeadline(diagnostic)
    ) {
        return {
            ...state,
            entries: state.entries.map((entry, index) =>
                index === state.entries.length - 1
                    ? { ...previous, repeat: (previous.repeat ?? 1) + 1 }
                    : entry
            ),
        };
    }
    return appendEntry(state, { kind: "notice", text: "", diagnostic });
}

function tuiDiagnosticHeadline(diagnostic: TuiDiagnostic): string | undefined {
    return diagnostic.severity === "error" ? diagnostic.headline : undefined;
}

export function appendTuiError(state: TuiState, message: string): TuiState {
    return appendTuiDiagnostic(state, "unknown", message);
}

export function appendTuiExtensionBlock(
    state: TuiState,
    label: string,
    text: string,
): TuiState {
    return appendEntry(
        appendEntry(state, { kind: "extension_label", text: label }),
        { kind: "notification", text },
    );
}

export function failTuiConnection(state: TuiState): TuiState {
    return {
        ...state,
        entries: applyToolDetailPreference(
            settleToolEntries(state.entries),
            state.toolDetailsExpanded,
        ),
        working: false,
        queueDraining: false,
        compactingSince: undefined,
        compactionStrategy: undefined,
        compactionProvider: undefined,
        compactionModel: undefined,
    };
}

export function appendTuiThought(state: TuiState, seconds: number): TuiState {
    const reasoning = (state.pendingThinking ?? "").trim();
    const expanded = state.thinkingExpanded === true && reasoning.length > 0;
    const settled = dropTuiThinking(state);
    if (reasoning.length === 0) {
        return settled;
    }
    return insertBeforeTrailingAssistant(settled, {
        kind: "thought",
        text: thoughtSummary(seconds),
        seconds,
        ...(reasoning.length === 0 ? {} : { reasoning }),
        ...(expanded ? { expanded: true } : {}),
    });
}

function thoughtSummary(seconds?: number): string {
    return seconds === undefined ? "Reasoning summary" : `Reasoning summary: ${seconds.toFixed(1)}s`;
}

export function dropTuiThinking(state: TuiState): TuiState {
    if (state.pendingThinking === undefined) {
        return state;
    }
    return {
        ...state,
        pendingThinking: undefined,
        entries: state.entries.filter((entry) => entry.kind !== "thinking"),
    };
}

export function toggleTuiThinking(state: TuiState): TuiState {
    const expanded = state.thinkingExpanded !== true;
    return {
        ...state,
        thinkingExpanded: expanded,
        entries: state.entries.map((entry) => {
            if (entry.kind !== "thought" || entry.reasoning === undefined) {
                return entry;
            }
            return { ...entry, expanded };
        }),
    };
}

export function toggleTuiToolDetails(state: TuiState): TuiState {
    const expanded = !state.entries.some((entry) =>
        (entry.kind === "tool"
            && entry.active !== true
            && entry.hidden !== true)
        || (entry.kind === "notice" && entry.card === true
            && entry.expanded === true)
        || (entry.kind === "worked" && entry.expanded === true)
    );
    return {
        ...state,
        toolDetailsExpanded: expanded,
        entries: applyToolDetailPreference(state.entries, expanded).map((entry) =>
            (entry.kind === "notice" && entry.card === true)
                || (entry.kind === "worked" && entry.autoApprovals !== undefined)
                ? { ...entry, expanded }
                : entry
        ),
    };
}

export function renderTuiEntry(entry: TuiTranscriptEntry): StyledText {
    if (entry.kind === "diff") {
        return new StyledText([fg(TUI_MUTED)(entry.text)]);
    }
    if (entry.kind === "user") {
        const prefix = entry.dimmedPrefix ?? 0;
        return new StyledText([fg(TUI_TEXT)(
            prefix > 0 && prefix < entry.text.length
                ? entry.text.slice(prefix)
                : entry.text,
        )]);
    }
    if (entry.kind === "tool_header") {
        const header = renderToolHeader(entry);
        return entry.detailLines === undefined
            ? new StyledText(header)
            : new StyledText([
                ...header,
                ...(entry.hint === true
                    ? [fg(TUI_MUTED)(`  ${tuiKeyHint("toggle_tool_details")}`)]
                    : []),
                ...(entry.detailPreview === undefined
                    ? []
                    : renderCompactToolPreview(entry.detailPreview)),
            ]);
    }
    if (entry.kind === "tool") {
        return renderTuiToolRow(entry);
    }
    if (entry.kind === "substitution") {
        return new StyledText([
            bold(fg(TUI_NOTICE)(`${SUBSTITUTION_MARKER} `)),
            fg(TUI_NOTICE)(entry.text),
        ]);
    }
    if (entry.kind === "inbox") {
        return new StyledText([
            bold(fg(TUI_ACCENT)("〰 Agent inbox 〰\n")),
            fg(TUI_MUTED)("  "),
            bold(fg(TUI_TEXT)(entry.text)),
        ]);
    }
    if (entry.kind === "extension_label") {
        return new StyledText([bold(fg(TUI_ACCENT)(entry.text))]);
    }
    if (entry.kind === "notification" && entry.delivery?.messageAll === true) {
        return new StyledText([fg(TUI_TEXT)(entry.text)]);
    }
    if (entry.kind === "review") {
        return new StyledText(renderTuiReview(entry.text));
    }
    if (entry.kind === "notice") {
        if (entry.checklist !== undefined) {
            return new StyledText(renderTuiChecklist(
                entry.checklist,
                entry.checklist.path,
            ));
        }
        if (entry.card === true) {
            return entry.expanded === true
                ? new StyledText([fg(TUI_MUTED)(entry.text)])
                : new StyledText([
                    fg(TUI_MUTED)(entry.summary ?? entry.text),
                    fg(TUI_MUTED)(`  ${tuiKeyHint("toggle_tool_details")}`),
                ]);
        }
        if (entry.diagnostic === undefined && entry.admission !== undefined) {
            const [heading, ...steps] = entry.text.split("\n");
            return new StyledText([
                fg(TUI_NOTICE)(heading ?? ""),
                ...(steps.length === 0
                    ? []
                    : [fg(TUI_MUTED)(`\n${steps.join("\n")}`)]),
            ]);
        }
        if (entry.diagnostic === undefined) {
            const color = entry.tone === "soft"
                ? TUI_MUTED
                : entry.tone === "error"
                ? TUI_DANGER
                : entry.tone === "success"
                ? TUI_SUCCESS
                : TUI_NOTICE;
            const text = fg(color)(entry.text);
            return new StyledText([
                entry.tone === "soft" ? italic(text) : text,
                ...(entry.suffix === undefined
                    ? []
                    : [dim(fg(TUI_MUTED)(` · ${entry.suffix}`))]),
            ]);
        }
        // A diagnostic under a heading, such as a failed model check, stays one inline line.
        return new StyledText(entry.text === ""
            ? renderTuiDiagnostic(entry.diagnostic, entry.repeat)
            : [
                fg(TUI_NOTICE)(`${entry.text}\n`),
                fg(TUI_DANGER)("× "),
                fg(TUI_TEXT)(repeatedMessage(entry.diagnostic.message, entry.repeat)),
            ]);
    }
    if (entry.kind === "thought") {
        const summary = fg(TUI_MUTED)(entry.text);
        if (entry.reasoning === undefined) {
            return new StyledText([summary]);
        }
        const hint = fg(TUI_MUTED)(
            entry.expanded === true
                ? `  ${tuiKeyChordLabel("toggle_thinking")} hide reasoning`
                : `  ${tuiKeyHint("toggle_thinking")}`,
        );
        return new StyledText([summary, hint]);
    }
    if (entry.kind === "thinking") {
        const tail = liveThinkingTail(entry.text);
        return new StyledText([
            fg(TUI_MUTED)(
                tail.length === 0
                    ? LIVE_THINKING_ELLIPSIS
                    : `${LIVE_THINKING_ELLIPSIS} ${tail}`,
            ),
        ]);
    }
    return new StyledText([fg(TUI_MUTED)(entry.text)]);
}

export const LIVE_THINKING_ROWS = 1;

export const LIVE_THINKING_ELLIPSIS = "···";

function liveThinkingTail(text: string): string {
    const lines = plainReasoningSummary(text)
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0);
    return lines.slice(-LIVE_THINKING_ROWS).join("\n");
}

const REASONING_TITLE = /^[ \t]*(?:(?:\*\*|__).*(?:\*\*|__)|#{1,6}[ \t]+.*)[ \t]*$/;

// Back-to-back titles stack one per line and a repeated title shows once; a title
// followed by body text keeps its blank line.
export function stackReasoningTitles(reasoning: string): string {
    const paragraphs = reasoning.split(/\n(?:[ \t]*\n)+/);
    let text = paragraphs[0] ?? "";
    for (let index = 1; index < paragraphs.length; index += 1) {
        const previous = paragraphs[index - 1] ?? "";
        const current = paragraphs[index] ?? "";
        if (REASONING_TITLE.test(current) && current.trim() === previous.trim()) continue;
        const stacked = REASONING_TITLE.test(previous) && REASONING_TITLE.test(current);
        text += (stacked ? "\n" : "\n\n") + current;
    }
    return text;
}

// The text under an opened thought's header; the client draws it behind a rail.
export function openedReasoningText(entry: TuiTranscriptEntry): string {
    if (entry.kind !== "thought" || entry.expanded !== true || entry.reasoning === undefined) {
        return "";
    }
    return plainReasoningSummary(stackReasoningTitles(entry.reasoning)).trim();
}

export function plainReasoningSummary(reasoning: string): string {
    return reasoning
        .replace(/\n[ \t]*[-=]{3,}[ \t]*(?=\n|$)/g, "")
        .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.*?)[ \t]+#*[ \t]*$/gm, "$1")
        .replace(/^[ \t]*(?:\*\*|__)(.*?)(?:\*\*|__)[ \t]*$/gm, "$1");
}

interface TuiReviewHighlightMatch {
    readonly index: number;
    readonly text: string;
}

function renderTuiReview(text: string): TextChunk[] {
    const chunks: TextChunk[] = [];
    const approvalPrefix = "Classifier ";
    if (!text.startsWith(approvalPrefix)) {
        return text.length === 0 ? [] : [fg(TUI_MUTED)(text)];
    }
    chunks.push(fg(TUI_MUTED)(approvalPrefix));

    let remaining = text.slice(approvalPrefix.length);
    const allowed = "allowed";
    if (!remaining.startsWith(allowed)) {
        chunks.push(fg(TUI_MUTED)(remaining));
        return chunks;
    }
    chunks.push(fg(TUI_SUCCESS)(allowed));
    remaining = remaining.slice(allowed.length);

    const riskMarker = " (risk: ";
    const authorizationMarker = ", authorization: ";
    const authorizationTextPrefix = ", ";
    const headerEnd = "): ";
    const riskIndex = remaining.indexOf(riskMarker);
    const authorizationIndex = remaining.indexOf(
        authorizationMarker,
        riskIndex + riskMarker.length,
    );
    const headerEndIndex = remaining.indexOf(
        headerEnd,
        authorizationIndex + authorizationMarker.length,
    );
    if (riskIndex === -1 || authorizationIndex === -1 || headerEndIndex === -1) {
        chunks.push(fg(TUI_MUTED)(remaining));
        return chunks;
    }

    const authorizationTextStart = authorizationIndex
        + authorizationTextPrefix.length;
    chunks.push(fg(TUI_MUTED)(remaining.slice(0, authorizationTextStart)));
    const authorizationText = remaining.slice(
        authorizationTextStart,
        headerEndIndex,
    );
    chunks.push(fg(TUI_MUTED)(authorizationText));
    const reasonStart = headerEndIndex + headerEnd.length;
    chunks.push(fg(TUI_MUTED)(remaining.slice(headerEndIndex, reasonStart)));
    appendTuiReviewReason(chunks, remaining.slice(reasonStart));
    return chunks;
}

function appendTuiReviewReason(chunks: TextChunk[], reason: string): void {
    let remaining = reason;
    while (remaining.length > 0) {
        const match = findTuiReviewAllowDecision(remaining);
        if (match === undefined) {
            chunks.push(fg(TUI_MUTED)(remaining));
            return;
        }
        if (match.index > 0) {
            chunks.push(fg(TUI_MUTED)(remaining.slice(0, match.index)));
        }
        chunks.push(fg(TUI_SUCCESS)(match.text));
        remaining = remaining.slice(match.index + match.text.length);
    }
}

function findTuiReviewAllowDecision(
    text: string,
): TuiReviewHighlightMatch | undefined {
    const phrase = "an allow decision";
    const phraseIndex = text.indexOf(phrase);
    if (phraseIndex === -1) {
        return undefined;
    }
    return {
        index: phraseIndex + "an ".length,
        text: "allow",
    };
}

export function tuiEntryIsErrorRow(entry: TuiTranscriptEntry): boolean {
    return entry.kind === "notice"
        && entry.text === ""
        && entry.diagnostic !== undefined
        && entry.diagnostic.severity !== "notice";
}

function repeatedMessage(message: string, repeat = 1): string {
    return repeat > 1 ? `${message} (×${repeat})` : message;
}

// The × marker is drawn by the error row, so wrapped lines hang under the title.
function renderTuiDiagnostic(
    diagnostic: TuiDiagnostic,
    repeat = 1,
): TextChunk[] {
    if (diagnostic.severity === "notice") {
        return [fg(TUI_MUTED)(repeatedMessage(diagnostic.message, repeat))];
    }
    const title = tuiDiagnosticTitle(diagnostic.code) ?? "ERROR";
    const headline = tuiDiagnosticHeadline(diagnostic);
    const fix = diagnostic.severity === "error" ? diagnostic.fix : undefined;
    return [
        bold(fg(TUI_DANGER)(headline === undefined ? title : `${title} · ${headline}`)),
        ...(repeat > 1 ? [fg(TUI_MUTED)(` (×${repeat})`)] : []),
        fg(TUI_TEXT)(`\n${diagnostic.message}`),
        ...(fix === undefined
            ? []
            : [bold(fg(TUI_TEXT)("\nFix: ")), fg(TUI_TEXT)(fix)]),
    ];
}

function renderToolHeader(
    entry: TuiTextTranscriptEntry,
    action: (text: string) => TextChunk[] = (text) => [bold(fg(TUI_TEXT)(text))],
): TextChunk[] {
    const folded = /^([+-]) (.+)$/.exec(entry.text);
    if (folded === null) {
        return [fg(TUI_MUTED)("  "), ...action(entry.text)];
    }
    const [, marker, verb] = folded;
    return [
        fg(TUI_MUTED)(marker === "+" ? "  " : "▾ "),
        ...action(verb ?? ""),
        ...(entry.command === undefined
            ? []
            : [fg(TUI_MUTED)(`  ${entry.command}`)]),
    ];
}

export function renderTuiLiveToolHeader(
    entry: TuiTextTranscriptEntry,
    frame: number,
): StyledText {
    return new StyledText(renderToolHeader(
        { ...entry, hint: false, detailPreview: undefined },
        (text) => tuiShimmerChunks(frame, text, TUI_TEXT, TUI_MUTED).map((chunk) => bold(chunk)),
    ));
}

function renderCompactToolPreview(preview: string): TextChunk[] {
    const chunks: TextChunk[] = [];
    let tone: "call" | "result" = "result";
    for (const line of preview.split("\n")) {
        chunks.push(fg(TUI_MUTED)("\n"));
        if (line.startsWith("  │ ")) {
            tone = "call";
            chunks.push(fg(TUI_MUTED)("  │ "));
            chunks.push(fg(TUI_TEXT)(line.slice(4)));
            continue;
        }
        if (line.startsWith("  └ ")) {
            tone = "result";
            chunks.push(fg(TUI_MUTED)("  └ "));
            chunks.push(fg(TUI_MUTED)(line.slice(4)));
            continue;
        }
        chunks.push(fg(tone === "call" ? TUI_TEXT : TUI_MUTED)(line));
    }
    return chunks;
}

export function tuiToolRowText(entry: TuiTextTranscriptEntry): string {
    const repeat = entry.repeat ?? 1;
    return repeat > 1 ? `${entry.text} ×${repeat}` : entry.text;
}

function renderTuiToolRowChunks(
    entry: TuiTextTranscriptEntry,
): TextChunk[] {
    const text = tuiToolRowText(entry);
    if (entry.result === true) {
        return [fg(TUI_MUTED)(text)];
    }

    const action = /^(Read|List|Search|Edit|Write)(?=\s|$)/.exec(text);
    if (action === null) {
        return [fg(TUI_MUTED)(text)];
    }
    const label = action[1] ?? "";
    return [
        fg(TUI_ACCENT)(label),
        fg(TUI_MUTED)(text.slice(label.length)),
    ];
}

export function renderTuiToolRow(
    entry: TuiTextTranscriptEntry,
): StyledText {
    return new StyledText([
        fg(TUI_MUTED)(entry.prefix ?? ""),
        ...renderTuiToolRowChunks(entry),
    ]);
}

export function renderTuiToolRowContent(
    entry: TuiTextTranscriptEntry,
): StyledText {
    return new StyledText(renderTuiToolRowChunks(entry));
}

export interface TuiEntrySpacing {
    readonly message: number;
    readonly toolGroup: number;
}

export const DEFAULT_TUI_ENTRY_SPACING: TuiEntrySpacing = {
    message: 1,
    toolGroup: 0,
};

export function tuiEntryMarginTop(
    entries: readonly TuiTranscriptEntry[],
    index: number,
    spacing: TuiEntrySpacing = DEFAULT_TUI_ENTRY_SPACING,
): number {
    if (index === 0) {
        return 0;
    }

    const current = entries[index];
    const previous = entries[index - 1];
    if (current?.kind !== "diff" && current?.diagnostic !== undefined) {
        if (current.diagnostic.severity === "fatal") {
            return Math.max(1, spacing.message);
        }
        if (previous?.kind !== "diff" && previous?.diagnostic !== undefined) {
            return 0;
        }
    }
    if (
        current?.kind === "notice" && previous?.kind === "notice"
        && current.diagnostic === undefined && previous.diagnostic === undefined
        && current.admission === undefined && previous.admission === undefined
        && current.tone === previous.tone
    ) {
        return 0;
    }
    if (current?.kind === "tool") {
        return previous?.kind === "thought" && previous.expanded === true
            ? Math.max(1, spacing.message)
            : 0;
    }
    if (
        current?.kind === "tool_header"
        && (
            previous?.kind === "thought"
            || previous?.kind === "thinking"
            || previous?.kind === "tool"
            || previous?.kind === "tool_header"
            || previous?.kind === "review"
        )
    ) {
        if (previous?.kind === "thought" && previous.expanded === true) {
            return Math.max(1, spacing.message);
        }
        return spacing.toolGroup;
    }
    return spacing.message;
}

const TOOL_SUMMARY_LIMIT = 2000;

function formatToolCall(
    tool: string,
    args: Readonly<Record<string, unknown>>,
): string {
    const summary = Object.values(args)
        .filter((value): value is string => typeof value === "string")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

    if (summary.length === 0) {
        return tool;
    }
    return summary.length > TOOL_SUMMARY_LIMIT
        ? `${tool} ${summary.slice(0, TOOL_SUMMARY_LIMIT - 1)}…`
        : `${tool} ${summary}`;
}

const TOOL_HEADERS: Readonly<Record<string, string>> = {
    read: "Explored",
    grep: "Explored",
    list: "Explored",
    bash: "Ran",
    edit: "Edited",
    write: "Edited",
    subagent: "Delegated",
    async_subagent: "Delegated",
    ask_user: "Asked",
};

const LIVE_TOOL_HEADERS: Readonly<Record<string, string>> = {
    read: "Exploring",
    grep: "Exploring",
    list: "Exploring",
    bash: "Running",
    edit: "Editing",
    write: "Editing",
    subagent: "Delegating",
    async_subagent: "Delegating",
    ask_user: "Asking",
};

function bounded(value: string): string {
    return value.length > TOOL_SUMMARY_LIMIT
        ? `${value.slice(0, TOOL_SUMMARY_LIMIT - 1)}…`
        : value;
}

function toolHeader(tool: string, active: boolean): string {
    return active
        ? LIVE_TOOL_HEADERS[tool] ?? "Working"
        : TOOL_HEADERS[tool] ?? "Worked";
}

function usesFailureHeading(tool: string): boolean {
    return tool === "edit" || tool === "write" || toolHeader(tool, false) === "Worked";
}

const TOOL_HEADER_GROUPS: Readonly<Record<string, string>> = {
    Exploring: "Explored",
    Explored: "Explored",
    Running: "Ran",
    Ran: "Ran",
    Editing: "Edited",
    Edited: "Edited",
    Failed: "Failed",
    Delegating: "Delegated",
    Delegated: "Delegated",
    Asking: "Asked",
    Asked: "Asked",
    Working: "Worked",
    Worked: "Worked",
};

const NOT_RUN_HEADER = "Did not run";
const FAILED_TOOL_HEADER = "Failed";

function toolHeaderGroup(header: string): string {
    return TOOL_HEADER_GROUPS[header] ?? header;
}

function stringArg(
    args: Readonly<Record<string, unknown>>,
    name: string,
): string | undefined {
    const value = args[name];
    return typeof value === "string" && value.length > 0 ? value : undefined;
}

let tuiWorkspaceRoots: readonly string[] = [process.cwd()];

export function setTuiWorkspaceRoot(workspace: string): void {
    const roots = [workspace];
    try {
        const resolved = realpathSync(workspace);
        if (resolved !== workspace) {
            roots.push(resolved);
        }
    } catch {
    }
    tuiWorkspaceRoots = roots;
}

export function tuiDisplayPath(path: string): string {
    for (const root of tuiWorkspaceRoots) {
        const prefix = withTrailingSlash(root);
        if (path.startsWith(prefix)) {
            return path.slice(prefix.length);
        }
    }
    return path;
}

function withTrailingSlash(path: string): string {
    return path.endsWith("/") ? path : `${path}/`;
}

function toolRowText(
    tool: string,
    args: Readonly<Record<string, unknown>>,
): string {
    const path = stringArg(args, "path");
    if (tool === "read" && path !== undefined) {
        return `Read ${tuiDisplayPath(path)}`;
    }
    if (tool === "list" && path !== undefined) {
        return `List ${tuiDisplayPath(path)}`;
    }
    if (tool === "grep") {
        const pattern = stringArg(args, "pattern");
        if (pattern !== undefined) {
            return path === undefined
                ? `Search ${pattern}`
                : `Search ${pattern} in ${tuiDisplayPath(path)}`;
        }
    }
    if (tool === "bash") {
        const command = stringArg(args, "command");
        if (command !== undefined) {
            return bounded(command.replaceAll(/[ \t]+$/gm, "").trim());
        }
    }
    if ((tool === "edit" || tool === "write") && path !== undefined) {
        return `${tool === "edit" ? "Edit" : "Write"} ${tuiDisplayPath(path)}`;
    }
    if (tool === "subagent" || tool === "async_subagent") {
        const description = stringArg(args, "description");
        if (description !== undefined) {
            return bounded(description.replaceAll(/\s+/g, " ").trim());
        }
    }
    return formatToolCall(tool, args);
}

// A bash description is present tense, so it only labels a running call.
function toolActivity(
    tool: string,
    args: Readonly<Record<string, unknown>>,
): string | undefined {
    if (tool !== "bash") return undefined;
    const description = stringArg(args, "description")
        ?.replaceAll(/\s+/g, " ").trim();
    return description === undefined || description.length === 0
        ? undefined
        : bounded(description);
}

function withToolEntry(
    entries: readonly TuiTranscriptEntry[],
    tool: string,
    args: Readonly<Record<string, unknown>>,
    active: boolean,
    withheld = false,
    entryId?: string,
    failed = false,
): TuiTranscriptEntry[] {
    const previousIndex = entries.findLastIndex((entry) =>
        entry.kind !== "review" && entry.kind !== "thought"
        && entry.kind !== "thinking"
    );
    const previous = entries[previousIndex];
    const header = withheld ? NOT_RUN_HEADER : failed ? FAILED_TOOL_HEADER : toolHeader(tool, active);
    const row = toolRowText(tool, args);
    const activity = active ? toolActivity(tool, args) : undefined;
    const repeated = previous?.kind === "tool"
        && previous.header === header
        && previous.text === row;
    if (!active && !failed && repeated) {
        const counted: TuiTranscriptEntry = withTranscriptEntryAlias({
            ...previous,
            repeat: (previous.repeat ?? 1) + 1,
        }, entryId);
        return entries.map((entry, index) =>
            index === previousIndex ? counted : entry
        );
    }
    const open = (previous?.kind === "tool" || previous?.kind === "tool_header")
        && previous.header !== undefined
        && toolHeaderGroup(previous.header) === toolHeaderGroup(header);
    // A repeat is never split, because history would fold it into the row above.
    const reviewSplit = open && !repeated && entries.findLast((entry) =>
        entry.kind !== "thought" && entry.kind !== "thinking"
    )?.kind === "review";
    if (open && !reviewSplit) {
        const joined = [...entries, {
            kind: "tool",
            header,
            ...(active ? { tool, active: true } : {}),
            prefix: previous?.kind === "tool_header" ? "  └ " : "    ",
            text: row,
            ...(entryId === undefined ? {} : { entryId }),
            ...(activity === undefined ? {} : { activity }),
        } satisfies TuiTranscriptEntry];
        if (!active) {
            return joined;
        }

        let headerIndex = entries.length - 1;
        while (
            headerIndex >= 0
            && entries[headerIndex]?.kind !== "tool_header"
        ) {
            headerIndex -= 1;
        }
        const groupHeader = entries[headerIndex];
        if (groupHeader?.kind !== "tool_header") {
            return joined;
        }
        joined[headerIndex] = {
            ...groupHeader,
            header,
            text: header,
            active: true,
        };
        return joined;
    }
    return [
        ...entries,
        {
            kind: "tool_header",
            header,
            ...(active ? { active: true } : {}),
            ...(reviewSplit ? { reviewSplit: true } : {}),
            text: header,
        },
        {
            kind: "tool",
            header,
            ...(active ? { tool, active: true } : {}),
            prefix: "  └ ",
            text: row,
            ...(entryId === undefined ? {} : { entryId }),
            ...(activity === undefined ? {} : { activity }),
        },
    ];
}

function finishToolEntry(
    entries: readonly TuiTranscriptEntry[],
    tool: string,
    output?: string,
    processId?: string,
    isError = false,
    exitCode?: number,
): TuiTranscriptEntry[] {
    if (usesFailureHeading(tool)) {
        return finishOutcomeToolEntry(entries, tool, output, isError, exitCode);
    }
    const toolIndex = entries.findIndex((entry) =>
        entry.kind === "tool" && entry.active === true && entry.tool === tool
    );
    if (toolIndex === -1) {
        return [...entries];
    }

    let headerIndex = toolIndex - 1;
    while (headerIndex >= 0 && entries[headerIndex]?.kind !== "tool_header") {
        headerIndex -= 1;
    }
    if (headerIndex < 0) {
        return entries.map((entry, index) =>
            index === toolIndex ? { ...entry, active: false } : entry
        );
    }

    let groupEnd = headerIndex + 1;
    while (
        groupEnd < entries.length
        && entries[groupEnd]?.kind !== "tool_header"
        && (
            entries[groupEnd]?.kind === "tool"
            || entries[groupEnd]?.kind === "review"
            || entries[groupEnd]?.kind === "thought"
            || entries[groupEnd]?.kind === "thinking"
        )
    ) {
        groupEnd += 1;
    }
    const hasAnotherActiveCall = entries
        .slice(headerIndex + 1, groupEnd)
        .some((entry, offset) =>
            headerIndex + 1 + offset !== toolIndex
            && entry.kind === "tool"
            && entry.active === true
        );
    const completedHeader = toolHeader(tool, false);

    const completed = entries.map((entry, index) => {
        if (index === toolIndex && entry.kind === "tool") {
            const {
                active: _active,
                tool: _tool,
                activity: _activity,
                ...completed
            } = entry;
            return {
                ...completed,
                ...(output === undefined ? {} : { prefix: "  │ " }),
                ...(exitCode === undefined ? {} : { exitCode }),
                ...(toolExitCode({ exitCode }) !== undefined
                    ? { text: `${entry.text} · exit ${toolExitCode({ exitCode })}` }
                    : tool === "bash" && isError && exitCode === undefined
                        ? { text: `${entry.text} · failed` }
                        : {}),
                ...(hasAnotherActiveCall ? {} : { header: completedHeader }),
                ...(tool === "bash" && processId !== undefined
                    ? { startedProcessId: processId }
                    : {}),
            };
        }
        if (hasAnotherActiveCall || index < headerIndex || index >= groupEnd) {
            return entry;
        }
        if (entry.kind === "tool_header") {
            const { active: _active, ...completed } = entry;
            return {
                ...completed,
                header: completedHeader,
                text: completedHeader,
            };
        }
        return entry.kind === "tool"
            ? { ...entry, header: completedHeader }
            : entry;
    });
    if (output === undefined) {
        return completed;
    }
    const groupHeader = entries[headerIndex];
    completed.splice(groupEnd, 0, {
        kind: "tool",
        header: hasAnotherActiveCall
            ? (groupHeader?.kind === "tool_header"
                ? groupHeader.header
                : completedHeader)
            : completedHeader,
        result: true,
        prefix: "  └ ",
        text: toolResultText(output, tool),
    });
    return completed;
}

function finishOutcomeToolEntry(
    entries: readonly TuiTranscriptEntry[],
    tool: string,
    output: string | undefined,
    isError: boolean,
    exitCode?: number,
): TuiTranscriptEntry[] {
    const toolIndex = entries.findIndex((entry) =>
        entry.kind === "tool" && entry.active === true && entry.tool === tool
    );
    if (toolIndex === -1) return [...entries];
    let headerIndex = toolIndex - 1;
    while (headerIndex >= 0 && entries[headerIndex]?.kind !== "tool_header") headerIndex -= 1;
    const groupHeader = entries[headerIndex];
    const call = entries[toolIndex];
    if (groupHeader?.kind !== "tool_header" || call?.kind !== "tool") return [...entries];

    let groupEnd = headerIndex + 1;
    while (groupEnd < entries.length && (
        entries[groupEnd]?.kind === "tool"
        || entries[groupEnd]?.kind === "review"
        || entries[groupEnd]?.kind === "thought"
        || entries[groupEnd]?.kind === "thinking"
    )) groupEnd += 1;

    const { active: _active, tool: _tool, activity: _activity, ...completed } = call;
    const exit = toolExitCode({ exitCode });
    const header = toolFailed({ isError, exitCode })
        ? FAILED_TOOL_HEADER
        : toolHeader(tool, false);
    const exitTag = exit === undefined ? undefined : `exit ${exit}`;
    const body = entries.slice(headerIndex + 1, groupEnd);
    const position = toolIndex - headerIndex - 1;
    body[position] = {
        ...completed,
        header,
        ...(output === undefined ? {} : { prefix: "  │ ", hasResult: true }),
        ...(exit === undefined ? {} : { exitCode: exit }),
        ...(exitTag === undefined ? {} : { text: `${completed.text} · ${exitTag}` }),
    };
    if (output !== undefined) {
        body.splice(position + 1, 0, {
            kind: "tool",
            header,
            result: true,
            prefix: "  └ ",
            text: toolResultText(output, tool),
        });
    }

    const groups: TuiTranscriptEntry[][] = [];
    let rows: TuiTranscriptEntry[] = [];
    let failed: boolean | undefined;
    for (const row of body) {
        if (row.kind === "tool" && row.result !== true) {
            const rowFailed = row.header === FAILED_TOOL_HEADER;
            if (failed !== undefined && failed !== rowFailed) {
                groups.push(rows);
                rows = [];
            }
            failed = rowFailed;
        }
        rows.push(row);
    }
    if (rows.length > 0) groups.push(rows);

    const { active: _headerActive, ...plainHeader } = groupHeader;
    const rebuilt = groups.flatMap((group, index): TuiTranscriptEntry[] => {
        const groupFailed = group.some((row) =>
            row.kind === "tool" && row.result !== true && row.header === FAILED_TOOL_HEADER
        );
        const active = group.some((row) => row.kind === "tool" && row.active === true);
        const groupLabel = groupFailed ? FAILED_TOOL_HEADER : toolHeader(tool, active);
        return [{
            ...plainHeader,
            header: groupLabel,
            text: groupLabel,
            ...(active ? { active: true } : {}),
            ...(index === 0 ? {} : { reviewSplit: undefined }),
        }, ...group.map((row) => row.kind === "tool" ? { ...row, header: groupLabel } : row)];
    });
    return foldFailedToolGroups([
        ...entries.slice(0, headerIndex),
        ...rebuilt,
        ...entries.slice(groupEnd),
    ]);
}

function foldFailedToolGroups(entries: readonly TuiTranscriptEntry[]): TuiTranscriptEntry[] {
    const next: TuiTranscriptEntry[] = [];
    let failedGroup = false;
    let previousCall = -1;
    let reviewBoundary = false;
    for (const entry of entries) {
        if (entry.kind === "tool_header") {
            if (entry.header === FAILED_TOOL_HEADER) {
                if (!failedGroup || entry.reviewSplit === true || reviewBoundary) {
                    next.push(entry);
                    previousCall = -1;
                }
                failedGroup = true;
            } else {
                next.push(entry);
                failedGroup = false;
                previousCall = -1;
            }
            reviewBoundary = false;
            continue;
        }
        if (entry.kind === "review") {
            reviewBoundary = true;
        } else if (entry.kind !== "thought" && entry.kind !== "thinking") {
            reviewBoundary = false;
        }
        if (failedGroup && entry.kind === "tool" && entry.result !== true) {
            const previous = next[previousCall];
            if (previous?.kind === "tool" && previous.text === entry.text) {
                let counted = withTranscriptEntryAlias({
                    ...previous,
                    repeat: (previous.repeat ?? 1) + (entry.repeat ?? 1),
                }, entry.entryId);
                for (const alias of entry.entryAliases ?? []) {
                    counted = withTranscriptEntryAlias(counted, alias);
                }
                next[previousCall] = counted;
                continue;
            }
            previousCall = next.length;
        } else if (failedGroup && entry.kind !== "tool" && entry.kind !== "review"
            && entry.kind !== "thought" && entry.kind !== "thinking") {
            failedGroup = false;
            previousCall = -1;
        }
        next.push(entry);
    }
    return next;
}

function toolResultText(output: string, tool?: string): string {
    const text = output.trim();
    if (tool === "ask_user") {
        return formatAskUserResult(text);
    }
    return text.length === 0
        ? "(no output)"
        : bounded(text);
}

export function formatAskUserResult(output: string): string {
    if (output.length === 0) return "Question completed";
    try {
        const value = JSON.parse(output) as Record<string, unknown>;
        if (value.cancelled === true) return "Question dismissed";
        if (value.custom === true && typeof value.text === "string") {
            return `Answered: ${bounded(value.text)}`;
        }
        if (
            typeof value.choice_id === "string"
            && typeof value.label === "string"
        ) {
            const notes = typeof value.notes === "string"
                && value.notes.trim().length > 0
                ? ` (notes: ${bounded(value.notes.trim())})`
                : "";
            return `Answered: ${bounded(value.label)}${notes}`;
        }
    } catch {
    }
    return bounded(output);
}

const COMPACT_TOOL_LINE_CHARS = 96;

function applyToolDetailPreference(
    entries: readonly TuiTranscriptEntry[],
    preference?: boolean,
): TuiTranscriptEntry[] {
    const next = [...entries];
    let hintUsed = false;
    for (let headerIndex = 0; headerIndex < next.length; headerIndex += 1) {
        const header = next[headerIndex];
        if (header?.kind !== "tool_header") {
            continue;
        }

        let end = headerIndex + 1;
        while (
            end < next.length
            && (
                next[end]?.kind === "tool"
                || next[end]?.kind === "review"
                || next[end]?.kind === "thought"
                || next[end]?.kind === "thinking"
            )
        ) {
            end += 1;
        }
        const rows = next.slice(headerIndex + 1, end).filter(
            (entry): entry is TuiTextTranscriptEntry => entry.kind === "tool",
        );
        const active = header.active === true || rows.some((entry) =>
            entry.kind === "tool" && entry.active === true
        );
        const hasResult = rows.some((entry) => entry.result === true);
        const detailLines = rows.reduce((total, entry) =>
            total + entry.text.split("\n").length, 0
        );
        const foldable = detailLines > 0
            && (active || hasResult || preference !== undefined);
        const expanded = preference === true;
        const calls = active ? liveToolCallLines(rows) : toolCallLines(rows);
        const failed = header.header === FAILED_TOOL_HEADER;
        const summary = active
            ? liveToolSummary(calls)
            : compactToolSummary(rows, calls, failed);
        const searches = !failed && calls.length > 0
            && calls.every((call) => call.startsWith("web_search "));
        const exitTags = toolExitSummary(rows
            .filter((entry) => entry.result !== true)
            .map((entry) => ({ exitCode: entry.exitCode })));
        const baseHeader = header.header ?? header.text.replace(/^[+-] /, "");
        const base = !active && searches
            ? `Searched the web ${calls.length} ${calls.length === 1 ? "time" : "times"}`
            : `${baseHeader}${exitTags.length === 0 ? "" : ` · ${exitTags.join(" · ")}`}`;
        const activity = active
            ? rows.findLast((entry) =>
                entry.active === true && entry.activity !== undefined
            )?.activity
            : undefined;
        const {
            detailLines: _detailLines,
            detailPreview: _detailPreview,
            command: _command,
            hint: _hint,
            expanded: _expanded,
            ...plainHeader
        } = header;
        const hinted = foldable && !hintUsed;
        if (hinted) hintUsed = true;

        next[headerIndex] = foldable
            ? {
                ...plainHeader,
                text: active
                    ? activity ?? base
                    : `${expanded ? "-" : "+"} ${base}`,
                detailLines,
                ...(!expanded && !searches && calls.length === 1 && calls[0] !== undefined
                    ? { command: compactToolLine(calls[0]) }
                    : {}),
                ...(expanded || summary === undefined
                    ? {}
                    : {
                        detailPreview: summary,
                    }),
                ...(hinted ? { hint: true } : {}),
                expanded,
            }
            : {
                ...plainHeader,
                text: base,
            };
        for (let index = headerIndex + 1; index < end; index += 1) {
            const entry = next[index];
            if (entry?.kind === "tool") {
                const { hidden: _hidden, ...visible } = entry;
                next[index] = foldable && !expanded
                    ? { ...visible, hidden: true }
                    : visible;
            }
        }
        headerIndex = end - 1;
    }
    return next;
}

function toolCallLines(
    rows: readonly TuiTextTranscriptEntry[],
): readonly string[] {
    return rows
        .filter((row) => row.prefix === "  │ ")
        .map((row) => tuiToolRowText(row).replace(/\s+/g, " ").trim())
        .filter((line) => line.length > 0);
}

function liveToolCallLines(
    rows: readonly TuiTextTranscriptEntry[],
): readonly string[] {
    return rows
        .filter((row) => row.result !== true)
        .map((row) => tuiToolRowText(row).replace(/\s+/g, " ").trim())
        .filter((line) => line.length > 0);
}

function liveToolSummary(calls: readonly string[]): string | undefined {
    if (calls.length === 0) return undefined;
    return `  └ ${compactToolLine(compactFoldedCalls([...calls]).join(", "))}`;
}

function compactToolSummary(
    rows: readonly TuiTextTranscriptEntry[],
    calls: readonly string[],
    failed: boolean,
): string | undefined {
    if (failed) {
        const results = rows
            .filter((row) => row.result === true)
            .map((row) => tuiToolRowText(row).split("\n").find((line) => line.trim().length > 0))
            .filter((line): line is string => line !== undefined);
        if (results.length > 1) {
            return results.map((line, index) =>
                `  ${index === results.length - 1 ? "└" : "│"} ${compactToolLine(line)}`
            ).join("\n");
        }
    }
    if (!failed && calls.length > 0 && calls.every((call) => call.startsWith("web_search "))) {
        return calls.map((call, index) =>
            `  ${index === calls.length - 1 ? "└" : "│"} ${compactToolLine(call.slice("web_search ".length))}`
        ).join("\n");
    }
    if (calls.length > 1) {
        return `  └ ${compactToolLine(compactFoldedCalls(calls).join(", "))}`;
    }
    const result = rows.find((row) => row.prefix === "  └ ");
    const line = (result === undefined ? undefined : tuiToolRowText(result))
        ?.split("\n")
        .find((entry) => entry.trim().length > 0);
    return line === undefined ? undefined : `  └ ${compactToolLine(line)}`;
}

interface CompactPathCall {
    readonly action: string;
    readonly path: string;
    readonly segments: readonly string[];
}

function compactFoldedCalls(calls: readonly string[]): string[] {
    const parsed = calls.map((call): CompactPathCall | undefined => {
        const match = /^(Read|List|Edit|Write) (.+)$/.exec(call);
        if (match?.[1] === undefined || match[2] === undefined) return undefined;
        const segments = match[2].split(/[\\/]+/).filter((part) => part.length > 0);
        return { action: match[1], path: match[2], segments };
    });
    return calls.map((call, index) => {
        const current = parsed[index];
        if (current === undefined || current.segments.length === 0) return call;
        for (let kept = 1; kept <= current.segments.length; kept += 1) {
            const suffix = current.segments.slice(-kept).join("/");
            const collides = parsed.some((other, otherIndex) =>
                otherIndex !== index
                && other?.action === current.action
                && other.path !== current.path
                && other.segments.slice(-kept).join("/") === suffix
            );
            if (!collides) return `${current.action} ${suffix}`;
        }
        return `${current.action} ${current.path}`;
    });
}

function compactToolLine(line: string): string {
    const characters = Array.from(line);
    return characters.length > COMPACT_TOOL_LINE_CHARS
        ? `${characters.slice(0, COMPACT_TOOL_LINE_CHARS - 1).join("")}…`
        : line;
}

function settleToolEntries(
    entries: readonly TuiTranscriptEntry[],
): readonly TuiTranscriptEntry[] {
    let settled = entries;
    while (true) {
        const waiting = settleActiveWait(settled);
        if (waiting !== undefined) {
            settled = waiting;
            continue;
        }
        const active = settled.find((entry) =>
            entry.kind === "tool" && entry.active === true
        );
        if (active?.kind !== "tool" || active.tool === undefined) {
            return settled;
        }
        settled = finishToolEntry(settled, active.tool);
    }
}

const WORKED_DIVIDER_THRESHOLD_MS = 5 * 60 * 1_000;

function toolCallPairs(
    entries: readonly TranscriptEntry[],
): ReadonlyMap<TranscriptEntry, TranscriptEntry> {
    const pending: TranscriptEntry[] = [];
    const pairs = new Map<TranscriptEntry, TranscriptEntry>();
    for (const entry of entries) {
        if (entry.kind === "tool") {
            pending.push(entry);
        } else if (entry.kind === "tool_result") {
            const call = pending.shift();
            if (call !== undefined) pairs.set(entry, call);
        }
    }
    return pairs;
}

function toTuiTranscriptEntries(
    entries: readonly TranscriptEntry[],
    reopenedTurnFinishedAt?: number,
    thinkingExpanded?: boolean,
    sessionId?: string,
): TuiTranscriptEntry[] {
    let converted: TuiTranscriptEntry[] = [];
    const withheld = withheldToolEntries(entries);
    const pairs = toolCallPairs(entries);
    const failedCalls = new Set<TranscriptEntry>();
    for (const [result, call] of pairs) {
        if (result.kind === "tool_result" && toolFailed(result)
            && call.kind === "tool" && usesFailureHeading(call.tool)) {
            failedCalls.add(call);
        }
    }
    const remainingResults = failedCalls.size === 0
        ? undefined
        : new WeakMap<TuiTextTranscriptEntry, number>();
    for (const entry of entries) {
        // A body that was only whitespace never opened a row live, so a rebuild drops it.
        const blankAssistant = entry.kind === "assistant" && entry.text.trim().length === 0;
        if (!blankAssistant && entry.kind === "tool") {
            const waitProcessId = withheld.has(entry)
                ? undefined
                : processReadId(entry.tool, entry.args);
            converted = waitProcessId === undefined
                ? withToolEntry(
                    converted,
                    entry.tool,
                    entry.args,
                    false,
                    withheld.has(entry),
                    entry.id,
                    failedCalls.has(entry),
                )
                : withWaitPoll(
                    converted,
                    waitProcessId,
                    waitCommandText(converted, waitProcessId),
                    false,
                    entry.id,
                );
        } else if (!blankAssistant && entry.kind === "tool_result") {
            const call = pairs.get(entry);
            const waitProcessId = call?.kind === "tool" && !withheld.has(call)
                ? processReadId(call.tool, call.args)
                : undefined;
            converted = waitProcessId === undefined
                    || entry.classifierOutcome !== undefined
                ? withHistoricalToolResult(
                    converted,
                    entry.tool,
                    entry.output,
                    entry.classifierOutcome,
                    remainingResults,
                    entry.processId,
                    entry.id,
                    entry.exitCode,
                    entry.withheld,
                    entry.isError,
                )
                : withWaitResult(
                    converted,
                    entry.processId ?? waitProcessId,
                    toolResultText(entry.output, entry.tool),
                    entry.id,
                    entry.exitCode,
                ) ?? converted;
        } else if (entry.kind === "reasoning") {
            converted = insertBeforeTrailingAssistantEntries(converted, withStoreEntryId({
                kind: "thought",
                text: thoughtSummary(),
                reasoning: entry.text.trim(),
                ...(thinkingExpanded === true ? { expanded: true } : {}),
            }, entry));
        } else if (!blankAssistant) {
            converted = [...converted, withStoreEntryId(
                toSingleTuiTranscriptEntry(entry, sessionId),
                entry,
            )];
        }
        if (entry.turnTiming !== undefined
            && (entry.turnTiming.durationMs >= WORKED_DIVIDER_THRESHOLD_MS
                || entry.turnTiming.finishedAt === reopenedTurnFinishedAt)) {
            converted.push(workedDividerEntry(entry.turnTiming));
        }
    }
    return failedCalls.size === 0 ? converted : foldFailedToolGroups(converted);
}

// Pairs results with calls in order, the same way withHistoricalToolResult does.
function withheldToolEntries(entries: readonly TranscriptEntry[]): ReadonlySet<TranscriptEntry> {
    const pending: TranscriptEntry[] = [];
    const withheld = new Set<TranscriptEntry>();
    for (const entry of entries) {
        if (entry.kind === "tool") {
            pending.push(entry);
        } else if (entry.kind === "tool_result") {
            const call = pending.shift();
            if (call !== undefined && entry.withheld === true) withheld.add(call);
        }
    }
    return withheld;
}

function withStoreEntryId(
    converted: TuiTranscriptEntry,
    entry: TranscriptEntry,
): TuiTranscriptEntry {
    const id = "id" in entry ? entry.id : undefined;
    return id === undefined
        ? converted
        : { ...converted, entryId: id };
}

export function transcriptMessageId(
    entryId: string | undefined,
): string | undefined {
    if (entryId === undefined) return undefined;
    const suffix = entryId.lastIndexOf("#");
    return suffix === -1 ? entryId : entryId.slice(0, suffix);
}

function toSingleTuiTranscriptEntry(
    entry: Exclude<TranscriptEntry, { kind: "tool" | "tool_result" | "reasoning" }>,
    sessionId?: string,
): TuiTranscriptEntry {
    if (entry.kind === "error" && entry.outcome !== "aborted") {
        const stopText = stopCauseText(entry.stopCause);
        if (stopText !== undefined) {
            return {
                kind: "notice",
                text: "",
                diagnostic: resolveTuiDiagnostic("turn_interrupted", stopText),
            };
        }
    }
    if (entry.kind === "error" && entry.classifierFailure !== undefined) {
        const text = classifierFailureText(entry.classifierFailure);
        return {
            kind: "notice",
            text: "",
            diagnostic: resolveTuiDiagnostic("classifier_failed", text.message, {
                headline: text.headline,
                fix: text.fix,
            }),
        };
    }
    if (entry.kind === "error") {
        const failure = turnErrorDiagnostic(
            entry.detail ?? "Model request failed",
            entry.modelFailure,
        );
        return {
            kind: "notice",
            text: "",
            diagnostic: entry.outcome === "aborted"
                ? resolveTuiDiagnostic(
                    "turn_interrupted",
                    entry.steered === true
                        ? STEERED_TURN_TEXT
                        : stopCauseText(entry.stopCause) ?? INTERRUPTED_TURN_TEXT,
                )
                : resolveTuiDiagnostic(failure.code, failure.message, failure.detail),
        };
    }
    if (entry.kind === "presentation") {
        return presentationEntry(entry.presentation);
    }
    if (entry.kind === "model_substitution") {
        return substitutionEntry(entry.substitution);
    }
    if (entry.kind === "empty") {
        return emptyTurnEntry();
    }
    if (entry.kind === "harness") {
        return {
            kind: "notice",
            text: stopCauseText(entry.stopCause) ?? entry.text,
            tone: entry.tone,
        };
    }
    if (entry.kind === "hook_context") {
        return hookContextEntry(entry.phase, entry.source, entry.display);
    }
    if (entry.kind === "delivery") {
        return deliveryEntry(entry.sourceAgentId, entry.deliveryKind, entry.content, entry.sourceKind, entry.deliveryId, false, parseMessageAllFacts("facts" in entry ? entry.facts : undefined), sessionId);
    }
    if (entry.kind === "user") return userEntry(entry.text, entry.attachments);
    if (entry.kind === "assistant") return entry;
    return assertNever(entry);
}

// An extension's text is shown as sent; Vera adds no wording to it.
function deliveryEntry(
    sourceAgentId: string,
    kind: "attention" | "completion" | "peer",
    content: string,
    sourceKind: "extension" | "project_thread" | undefined,
    deliveryId: string,
    late: boolean,
    messageAll?: MessageAll,
    sessionId?: string,
): TuiTextTranscriptEntry {
    if (messageAll !== undefined) {
        const label = messageAll.origin === "session" && messageAll.sessionId !== undefined && messageAll.sessionId === sessionId
            ? "Sent to all"
            : `From ${messageAll.origin === "work" ? "Work" : messageAll.origin === "new_chat" ? "New Chat" : messageAll.from}, sent to all`;
        return { kind: "notification", text: `${label}\n${content}`, delivery: { id: deliveryId, late: false, messageAll: true } };
    }
    const text = late && kind === "attention"
        ? `Subagent update after the reply, may be out of date\n${sourceAgentId}:\n${content}`
        : late && kind === "completion"
        ? `Subagent completion after the reply\n${sourceAgentId}:\n${content}`
        : sourceKind === "extension" || sourceKind === "project_thread"
        ? content
        : kind === "peer"
        ? `Message from ${sourceAgentId}`
        : kind === "attention"
        ? `Async subagent ${sourceAgentId} needs attention:\n${content}`
        : `Async subagent ${sourceAgentId}:\n${content}`;
    return { kind: "notification", text, delivery: { id: deliveryId, late } };
}

function preserveDeliveryLabels(
    canonical: readonly TuiTranscriptEntry[],
    current: readonly TuiTranscriptEntry[],
    retainMissing = false,
): readonly TuiTranscriptEntry[] {
    const late = new Map<string, TuiTextTranscriptEntry>();
    for (const entry of current) {
        if (entry.kind !== "diff" && entry.delivery?.late === true) {
            late.set(entry.delivery.id, entry);
        }
    }
    if (late.size === 0) return canonical;
    const missing = retainMissing ? new Map(late) : undefined;
    const rebuilt = canonical.map((entry) => {
        if (entry.kind === "diff" || entry.delivery === undefined) return entry;
        const live = late.get(entry.delivery.id);
        if (live === undefined) return entry;
        missing?.delete(entry.delivery.id);
        return { ...entry, text: live.text, delivery: live.delivery };
    });
    return missing === undefined || missing.size === 0
        ? rebuilt
        : [...rebuilt, ...missing.values()];
}

function historyHasFinishedReply(entries: readonly TranscriptEntry[]): boolean {
    const lastPrompt = entries.findLastIndex((entry) => entry.kind === "user");
    return entries.slice(lastPrompt + 1).some((entry) => entry.kind === "assistant"
        && entry.text.trim().length > 0 && entry.turnTiming?.finishedAt !== undefined);
}

// Mirrors a withheld call rebuilt from history, so the refresh moves nothing.
function withWithheldToolEntry(
    entries: readonly TuiTranscriptEntry[],
    tool: string,
    args: Readonly<Record<string, unknown>>,
): TuiTranscriptEntry[] {
    const next = withToolEntry(entries, tool, args, false, true);
    const callIndex = next.findLastIndex((entry) =>
        entry.kind === "tool" && entry.header === NOT_RUN_HEADER
    );
    return next.map((entry, index) =>
        index === callIndex && entry.kind === "tool"
            ? { ...entry, hasResult: true }
            : entry
    );
}

function withHistoricalToolResult(
    entries: readonly TuiTranscriptEntry[],
    tool: string,
    output: string,
    classifierOutcome: ClassifierOutcome | undefined,
    remainingResults: WeakMap<TuiTextTranscriptEntry, number> | undefined,
    processId?: string,
    entryId?: string,
    exitCode?: number,
    withheld?: boolean,
    isError?: boolean,
): TuiTranscriptEntry[] {
    const callIndex = entries.findIndex((entry) =>
        entry.kind === "tool"
        && entry.result !== true
        && entry.hasResult !== true
        && entry.waitProcessId === undefined
    );
    const row = classifierOutcome === undefined
        ? undefined
        : classifierOutcomeRow(tool, classifierOutcome);
    const outcomeRows: TuiTranscriptEntry[] = row === undefined ? [] : [{
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(row.code, row.message, row.detail),
    }];
    if (callIndex === -1) {
        return [...entries, ...outcomeRows];
    }
    const call = entries[callIndex];
    if (call?.kind !== "tool") return [...entries, ...outcomeRows];
    const remaining = remainingResults === undefined
        ? 1
        : remainingResults.get(call) ?? call.repeat ?? 1;
    const completed = {
        ...call,
        ...(remaining === 1 ? { hasResult: true } : {}),
        ...(classifierOutcome === undefined ? { prefix: "  │ " } : {}),
        ...(classifierOutcome === undefined && tool === "bash" && processId !== undefined
            ? { startedProcessId: processId }
            : {}),
        ...(toolExitCode({ exitCode, withheld }) !== undefined ? {
            exitCode: toolExitCode({ exitCode, withheld }),
            text: `${call.text} · exit ${toolExitCode({ exitCode, withheld })}`,
        } : tool === "bash" && isError === true && exitCode === undefined && withheld !== true
            ? { text: `${call.text} · failed` }
            : {}),
    };
    const markedCall = classifierOutcome === undefined
        ? completed
        : withTranscriptEntryAlias(completed, entryId);
    if (remaining > 1) remainingResults?.set(markedCall, remaining - 1);
    const next = entries.map((entry, index) => index === callIndex ? markedCall : entry);
    let resultIndex = callIndex + 1;
    if (remainingResults !== undefined) {
        while (true) {
            const row = next[resultIndex];
            if (row?.kind !== "tool" || row.result !== true) break;
            resultIndex += 1;
        }
    }
    // The classifier's own row, or the turn's CLASSIFIER FAILED error, already says why.
    if (classifierOutcome !== undefined) {
        next.splice(resultIndex, 0, ...outcomeRows);
        return next;
    }
    next.splice(resultIndex, 0, {
        kind: "tool",
        header: call.kind === "tool" ? call.header : toolHeader(tool, false),
        result: true,
        prefix: "  └ ",
        text: toolResultText(output, tool),
        ...(entryId === undefined ? {} : { entryId }),
    }, ...outcomeRows);
    return next;
}

interface ClassifierOutcomeRow {
    readonly code: TuiDiagnosticCode;
    readonly message: string;
    readonly detail: TuiDiagnosticDetail;
}

function classifierOutcomeRow(
    tool: string,
    outcome: ClassifierOutcome,
): ClassifierOutcomeRow | undefined {
    if (outcome.kind === "failed") return undefined;
    if (outcome.kind === "cancelled") return classifierCancelRow(tool);
    return classifierDenialRow(tool, outcome);
}

function classifierCancelRow(tool: string): ClassifierOutcomeRow {
    return {
        code: "turn_interrupted",
        message: `The turn was cancelled before the classifier answered, so ${tool} did not run.`,
        detail: {},
    };
}

function classifierDenialRow(tool: string, outcome: ClassifierDenial): ClassifierOutcomeRow {
    const risk = outcome.riskLevel.charAt(0).toUpperCase()
        + outcome.riskLevel.slice(1);
    return {
        code: "permission_denied",
        message: `${risk} risk: ${outcome.reason}`,
        detail: { headline: `${tool} did not run` },
    };
}

function workedDividerEntry(timing: TurnTiming): TuiTextTranscriptEntry {
    return { kind: "worked", text: workedDividerText(timing) };
}

function pairAutoApproval(
    approvals: readonly TuiAutoApproval[],
    tool: string,
    args: Readonly<Record<string, unknown>>,
): readonly TuiAutoApproval[] {
    const index = approvals.findIndex((approval) =>
        approval.tool === tool && approval.call === undefined
    );
    if (index === -1) return approvals;
    return approvals.map((approval, at) =>
        at === index ? { ...approval, call: toolRowText(tool, args) } : approval
    );
}

// A short turn gets the row only to carry its approvals; history never rebuilds that row.
function appendWorkedDivider(
    state: TuiState,
    timing: TurnTiming | undefined,
    autoApprovals: readonly TuiAutoApproval[],
): TuiState {
    const long = timing !== undefined && timing.durationMs >= WORKED_DIVIDER_THRESHOLD_MS;
    if (!long && autoApprovals.length === 0) return state;
    const entry: TuiTextTranscriptEntry = {
        kind: "worked",
        text: long ? workedDividerText(timing) : "",
        ...(autoApprovals.length === 0 ? {} : {
            autoApprovals,
            ...(state.toolDetailsExpanded === true ? { expanded: true } : {}),
        }),
        ...(long ? {} : { liveOnly: true }),
    };
    const last = state.entries.at(-1);
    return last?.kind === "worked" && last.text === entry.text
        && last.autoApprovals?.length === entry.autoApprovals?.length
        ? state
        : appendEntry(state, entry);
}

export function tuiWorkedRowText(entry: TuiTranscriptEntry): string {
    if (entry.kind === "diff") return entry.text;
    const count = entry.autoApprovals?.length ?? 0;
    const approved = count === 0 ? "" : `${count} auto-approved`;
    return [entry.text, approved].filter((part) => part.length > 0).join(" · ");
}

export function toggleTuiWorkedRow(state: TuiState, index: number): TuiState {
    const target = state.entries[index];
    if (target?.kind !== "worked" || target.autoApprovals === undefined) return state;
    return {
        ...state,
        entries: state.entries.map((entry, at) =>
            at === index && entry.kind !== "diff"
                ? { ...entry, expanded: entry.expanded !== true }
                : entry
        ),
    };
}

function emptyTurnEntry(): TuiTranscriptEntry {
    return { kind: "notice", text: "No response" };
}

function appendPresentation(
    state: TuiState,
    presentation: ToolPresentation,
): TuiState {
    return appendEntry(state, presentationEntry(presentation));
}

function presentationEntry(
    presentation: ToolPresentation,
): TuiTranscriptEntry {
    if (presentation.kind === "unified_diff" && presentation.scratch === true) {
        return {
            kind: "notice",
            tone: "soft",
            text: `Updated notes · ${presentation.path}`,
        };
    }
    return presentation.kind === "unified_diff"
        ? {
            kind: "diff",
            text: tuiDisplayPath(presentation.path),
            path: presentation.path,
            patch: presentation.patch,
        }
        : presentation.kind === "checklist"
        ? {
            kind: "notice",
            text: tuiChecklistText(presentation, presentation.path),
            checklist: presentation,
        }
        : { kind: "notice", text: presentation.text };
}

function hookContextEntry(
    phase: HookContextPhase,
    source: string | undefined,
    display: string | undefined,
): TuiTextTranscriptEntry {
    return {
        kind: "notice",
        text: display ?? formatHookContext(phase, source),
        tone: "soft",
        ...(display === undefined || source === undefined ? {} : { suffix: source }),
    };
}

function userEntry(
    text: string,
    attachments?: readonly AttachmentRef[],
    dimmedPrefix?: number,
): TuiTextTranscriptEntry {
    const labels = (attachments ?? []).map(attachmentLabel);
    return {
        kind: "user",
        text,
        ...(labels.length === 0
            ? {}
            : { attachments: labels, attachmentIds: (attachments ?? []).map((item) => item.id) }),
        ...(dimmedPrefix === undefined || dimmedPrefix <= 0
            ? {}
            : { dimmedPrefix }),
    };
}

function appendAssistantText(state: TuiState, text: string): TuiState {
    const combined = (state.pendingAssistantText ?? "") + text;
    if (combined.trim().length === 0) {
        // Nothing to draw yet; hold it in case this message sends real text next.
        return combined.length === 0
            ? state
            : { ...state, pendingAssistantText: combined };
    }

    const entries = [...state.entries];
    const lastEntry = entries.at(-1);

    if (lastEntry?.kind === "assistant") {
        entries[entries.length - 1] = {
            kind: "assistant",
            text: lastEntry.text + combined,
        };
    } else {
        entries.push({ kind: "assistant", text: combined });
    }

    return { ...state, entries, pendingAssistantText: undefined };
}

function dropPendingAssistantText(state: TuiState): TuiState {
    return state.pendingAssistantText === undefined
        ? state
        : { ...state, pendingAssistantText: undefined };
}

function appendThinkingText(state: TuiState, text: string): TuiState {
    const pendingThinking = (state.pendingThinking ?? "") + text;
    const entries = state.entries;
    const last = entries.at(-1);
    const index = last?.kind === "thinking"
        ? entries.at(-2)?.kind === "assistant" ? -1 : entries.length - 1
        : last?.kind === "assistant"
        ? entries.length - 2
        : -1;
    if (pendingThinking.length > 0 && entries[index]?.kind === "thinking") {
        const next = [...entries];
        next[index] = { kind: "thinking", text: pendingThinking };
        return { ...state, pendingThinking, entries: next };
    }
    return withLiveThinking({ ...state, pendingThinking });
}

function withLiveThinking(state: TuiState): TuiState {
    const settled = state.entries.filter((entry) => entry.kind !== "thinking");
    const pending = state.pendingThinking;
    const withoutLiveThinking = { ...state, entries: settled };
    return pending === undefined || pending.length === 0
        ? withoutLiveThinking
        : insertBeforeTrailingAssistant(withoutLiveThinking, {
            kind: "thinking",
            text: pending,
        });
}

function insertBeforeTrailingAssistant(
    state: TuiState,
    entry: TuiTranscriptEntry,
): TuiState {
    return { ...state, entries: insertBeforeTrailingAssistantEntries(state.entries, entry) };
}

function insertBeforeTrailingAssistantEntries(
    current: readonly TuiTranscriptEntry[],
    entry: TuiTranscriptEntry,
): TuiTranscriptEntry[] {
    const entries = [...current];
    const last = entries.at(-1);
    const index = last?.kind === "assistant" ? entries.length - 1 : entries.length;
    if (entry.kind === "thought") {
        const previous = lastThought(entries, index);
        if (previous !== undefined) {
            entries[previous.index] = mergeThoughts(previous.entry, entry);
            return entries;
        }
    }
    entries.splice(index, 0, entry);
    return entries;
}

function lastThought(
    entries: readonly TuiTranscriptEntry[],
    before: number,
): { readonly index: number; readonly entry: TuiTextTranscriptEntry } | undefined {
    for (let index = before - 1; index >= 0; index -= 1) {
        const found = entries[index];
        if (found?.kind === "thought") return { index, entry: found };
        if (found?.kind !== "tool" && found?.kind !== "tool_header") {
            return undefined;
        }
    }
    return undefined;
}

function mergeThoughts(
    first: TuiTextTranscriptEntry,
    second: TuiTextTranscriptEntry,
): TuiTextTranscriptEntry {
    const seconds = first.seconds === undefined && second.seconds === undefined
        ? undefined
        : (first.seconds ?? 0) + (second.seconds ?? 0);
    const reasoning = [first.reasoning, second.reasoning]
        .filter((part) => part !== undefined && part.length > 0)
        .join("\n\n");
    const expanded = first.expanded === true || second.expanded === true;
    return {
        ...first,
        text: thoughtSummary(seconds),
        ...(seconds === undefined ? {} : { seconds }),
        ...(reasoning.length === 0 ? {} : { reasoning }),
        ...(expanded && reasoning.length > 0 ? { expanded: true } : {}),
    };
}

function appendEntry(state: TuiState, entry: TuiTranscriptEntry): TuiState {
    return { ...state, entries: [...state.entries, entry] };
}

function preserveLiveReviewEntries(
    current: readonly TuiTranscriptEntry[],
    canonical: readonly TuiTranscriptEntry[],
): readonly TuiTranscriptEntry[] {
    const withoutTransientEntries = current.filter((entry) =>
        entry.kind !== "review" && entry.kind !== "thought"
        && entry.kind !== "thinking"
        && (entry.kind === "diff"
            || (entry.liveOnly !== true && entry.reviewSplit !== true))
    );
    const canonicalWithoutThoughts = canonical.filter((entry) => entry.kind !== "thought");
    const base = current.some((entry) =>
        entry.kind === "review"
        || (entry.kind !== "diff" && entry.autoApprovals !== undefined)
    )
            && transcriptEntriesEqual(withoutTransientEntries, canonicalWithoutThoughts)
        ? current.filter((entry) =>
            entry.kind !== "thought" && entry.kind !== "thinking"
            && (entry.kind === "diff" || entry.liveOnly !== true)
        )
        : canonicalWithoutThoughts;
    const live = anchoredReasoningEntries(current);
    const matched = new Set<number>();
    const anchored = anchoredReasoningEntries(canonical).map((item) => {
        if (item.entry.kind !== "thought") return item;
        const reasoning = item.entry.reasoning;
        const index = live.findIndex((candidate, position) =>
            !matched.has(position)
            && candidate.after === item.after
            && candidate.entry.kind === "thought"
            && candidate.entry.reasoning === reasoning
        );
        if (index < 0) return item;
        matched.add(index);
        const liveEntry = live[index]!.entry;
        return {
            ...item,
            entry: liveEntry.kind === "diff" ? item.entry : {
                ...liveEntry,
                ...(item.entry.entryId === undefined ? {} : { entryId: item.entry.entryId }),
            },
        };
    });
    anchored.push(...live.filter((_, index) => !matched.has(index)));
    anchored.sort((left, right) => left.after - right.after);
    return restoreReasoningEntries(
        restoreDimmedPrefixes(base, current),
        anchored,
    );
}

function restoreDimmedPrefixes(
    rebuilt: readonly TuiTranscriptEntry[],
    live: readonly TuiTranscriptEntry[],
): readonly TuiTranscriptEntry[] {
    const dimmed = new Map<string, number>();
    for (const entry of live) {
        if (entry.kind === "user" && entry.dimmedPrefix !== undefined) {
            dimmed.set(entry.text, entry.dimmedPrefix);
        }
    }
    if (dimmed.size === 0) return rebuilt;
    return rebuilt.map((entry) => {
        if (entry.kind !== "user" || entry.dimmedPrefix !== undefined) {
            return entry;
        }
        const prefix = dimmed.get(entry.text);
        return prefix === undefined ? entry : { ...entry, dimmedPrefix: prefix };
    });
}

interface AnchoredReasoning {
    readonly after: number;
    readonly entry: TuiTranscriptEntry;
}

function anchoredReasoningEntries(
    entries: readonly TuiTranscriptEntry[],
): readonly AnchoredReasoning[] {
    const anchored: AnchoredReasoning[] = [];
    let durable = 0;
    for (const entry of entries) {
        if (
            entry.kind === "thought"
            || (entry.kind !== "diff" && entry.liveOnly === true)
        ) {
            anchored.push({ after: durable, entry });
        } else if (
            entry.kind !== "review" && entry.kind !== "thinking"
            && (entry.kind === "diff" || entry.reviewSplit !== true)
        ) {
            durable += 1;
        }
    }
    return anchored;
}

function restoreReasoningEntries(
    base: readonly TuiTranscriptEntry[],
    anchored: readonly AnchoredReasoning[],
): readonly TuiTranscriptEntry[] {
    if (anchored.length === 0) {
        return base;
    }
    const restored: TuiTranscriptEntry[] = [];
    let durable = 0;
    let next = 0;
    const takeAnchored = (): void => {
        while (anchored[next]?.after === durable) {
            restored.push(anchored[next]!.entry);
            next += 1;
        }
    };

    takeAnchored();
    for (const entry of base) {
        restored.push(entry);
        if (
            entry.kind !== "review"
            && (entry.kind === "diff" || entry.reviewSplit !== true)
        ) {
            durable += 1;
            takeAnchored();
        }
    }
    for (; next < anchored.length; next += 1) {
        restored.push(anchored[next]!.entry);
    }
    return restored;
}

function transcriptEntriesEqual(
    left: readonly TuiTranscriptEntry[],
    right: readonly TuiTranscriptEntry[],
): boolean {
    return left.length === right.length
        && left.every((entry, index) =>
            entry.kind === right[index]?.kind
            && comparableEntryText(entry) === comparableEntryText(right[index])
            && sameAttachments(
                entryAttachments(entry),
                entryAttachments(right[index]),
            )
            && (entry.kind !== "diff"
                || (right[index]?.kind === "diff"
                    && entry.patch === right[index].patch))
        );
}

function comparableEntryText(entry: TuiTranscriptEntry | undefined): string {
    if (entry === undefined) {
        return "";
    }
    if (entry.kind !== "tool_header") {
        return entry.text;
    }
    const text = entry.text.replace(/^[+-] /, "");
    if (entry.active !== true) {
        return text;
    }
    if (text === WAIT_LIVE_HEADER) {
        return WAIT_SETTLED_HEADER;
    }
    const completed = Object.entries(LIVE_TOOL_HEADERS)
        .find(([, live]) => live === text)?.[0];
    return completed === undefined ? text : toolHeader(completed, false);
}

function entryAttachments(
    entry: TuiTranscriptEntry | undefined,
): readonly string[] {
    return entry === undefined || entry.kind === "diff"
        ? []
        : entry.attachments ?? [];
}

function sameAttachments(
    left: readonly string[],
    right: readonly string[],
): boolean {
    return left.length === right.length
        && left.every((name, index) => name === right[index]);
}

function keepLastContextRecipe(
    incoming: ContextMeasurement,
    live: ContextMeasurement | undefined,
): ContextMeasurement {
    if (
        incoming.projection !== undefined
        || live?.projection === undefined
    ) {
        return incoming;
    }
    return { ...incoming, projection: live.projection };
}

function assertNever(value: never): never {
    throw new Error(`Unhandled agent update: ${JSON.stringify(value)}`);
}
