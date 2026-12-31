import { isExtensionSessionStates } from "../extensions/session-state.ts";
import {
    isClassifierOutcome,
    isHookDisplay,
    isStopCause,
    isToolPresentation,
    isTurnTiming,
} from "../model/types.ts";
import type {
    AgentStatus,
    AgentUpdate,
    HistoryPageInfo,
    TranscriptEntry,
    SessionFolderRefusal,
} from "../engine/protocol.ts";
import { isDeliverySourceKind } from "../store/session-store.ts";
import type { PermissionInspection } from "../engine/permissions.ts";
import {
    isApprovalMode,
    isPermissionInspection,
    isPermissionGrantProposal,
} from "../engine/permissions.ts";
import { isPermissionPredicate } from "../engine/permission-grants.ts";
import { isContextMeasurement } from "../engine/context-measurement.ts";
import { isModelTurnSettings } from "../engine/model-settings.ts";
import { isDeliveryFacts, isNoticeFacts } from "../engine/notice-facts.ts";
import { parseSettingsDestination } from "../engine/settings-destination.ts";
import { isTurnLimitFacts } from "./session-limits.ts";

export type AgentUpdateFrame =
    | { readonly kind: "update"; readonly update: AgentUpdate }
    | { readonly kind: "unknown"; readonly seq: number | undefined }
    | { readonly kind: "invalid_notice"; readonly seq: number }
    | { readonly kind: "invalid" };

// Typed against AgentUpdate: a union variant missing here fails typecheck.
const KNOWN_AGENT_UPDATE_TYPES: Record<AgentUpdate["type"], true> = {
    history: true,
    prompt_queue: true,
    prompt_admission: true,
    prompt_withdrawn: true,
    context: true,
    model_activity: true,
    model_substitution: true,
    compaction: true,
    user_prompt: true,
    assistant_delta: true,
    assistant_thinking: true,
    assistant_thinking_progress: true,
    tool_started: true,
    tool_review: true,
    tool_breaker_tripped: true,
    tool_finished: true,
    tool_presentation: true,
    turn_finished: true,
    agent_failed: true,
    status: true,
    task_notification: true,
    hook_context: true,
    notice: true,
    ui_request: true,
    ui_request_closed: true,
    model_settings: true,
    session_model_settings_history: true,
    agent_selected: true,
    customization_sources: true,
    agent_catalog: true,
    agent_rejected: true,
    skill_catalog: true,
    skill_invocation_accepted: true,
    skill_invocation_rejected: true,
    model_settings_rejected: true,
    pool_admission_progress: true,
    pool_admission_result: true,
    permissions: true,
    permissions_rejected: true,
    session_name: true,
    session_name_rejected: true,
    session_folders: true,
    session_folder_rejected: true,
    timeline: true,
    timeline_action_preview: true,
    timeline_action_applied: true,
    timeline_action_rejected: true,
    image_attached: true,
    image_attachment_rejected: true,
    oneshot_result: true,
    oneshot_rejected: true,
    prompt_rejected: true,
};

export function parseAgentUpdateFrame(value: unknown): AgentUpdateFrame {
    const update = asRecord(value);
    if (update === undefined || typeof update.type !== "string") {
        return { kind: "invalid" };
    }
    if (!Object.hasOwn(KNOWN_AGENT_UPDATE_TYPES, update.type)) {
        return { kind: "unknown", seq: isSequence(update.seq) ? update.seq : undefined };
    }
    const parsed = parseKnownAgentUpdate(value, update);
    if (parsed !== undefined) {
        return { kind: "update", update: parsed };
    }
    if (update.type === "notice" && isSequence(update.seq)) {
        return { kind: "invalid_notice", seq: update.seq };
    }
    return { kind: "invalid" };
}

export function parseAgentUpdate(value: unknown): AgentUpdate | undefined {
    const frame = parseAgentUpdateFrame(value);
    return frame.kind === "update" ? frame.update : undefined;
}

function parseKnownAgentUpdate(
    value: unknown,
    update: Record<string, unknown>,
): AgentUpdate | undefined {
    if (isTimelineReplyType(update.type)) {
        return update.seq === undefined ? parseTimelineReply(value, update) : undefined;
    }
    if (update.type === "session_folders" || update.type === "session_folder_rejected") {
        return update.seq === undefined ? parseSessionFolderReply(value, update) : undefined;
    }
    if (isSessionNameReplyType(update.type)) {
        return update.seq === undefined
            ? parseSessionNameReply(value, update)
            : undefined;
    }
    if (isImageAttachmentReplyType(update.type)) {
        return update.seq === undefined
            ? parseImageAttachmentReply(value, update)
            : undefined;
    }
    if (isOneshotReplyType(update.type)) {
        return update.seq === undefined
            ? parseOneshotReply(value, update)
            : undefined;
    }
    if (update.type === "prompt_rejected") {
        return update.seq === undefined
                && typeof update.reason === "string"
                && update.reason.trim().length > 0
                && (update.requestId === undefined
                    || (typeof update.requestId === "string" && update.requestId.length > 0))
            ? value as AgentUpdate
            : undefined;
    }
    if (!isSequence(update.seq)) {
        return undefined;
    }
    if (update.type === "history") {
        const entries = parseTranscriptEntries(update.entries);
        return entries !== undefined
            && (update.context === undefined
                || isContextMeasurement(update.context))
            && (update.usage === undefined || isSessionModelUsage(update.usage))
            && (update.extensionState === undefined || isExtensionSessionStates(update.extensionState))
            && (update.promptQueue === undefined
                || isPromptQueueState(update.promptQueue))
            && (update.unsentPrompts === undefined
                || (Array.isArray(update.unsentPrompts)
                    && update.unsentPrompts.every((candidate) => {
                        const prompt = asRecord(candidate);
                        return prompt !== undefined
                            && typeof prompt.content === "string"
                            && isAttachmentIdList(prompt.attachmentIds)
                            && isForwardedPrompt(prompt.forwarded)
                            && isOptionalNonEmptyString(prompt.sourceAgentId);
                    })))
            && (update.status === undefined || isAgentStatus(update.status))
            && (update.page === undefined || isHistoryPageInfo(update.page))
            ? { ...update, entries } as unknown as AgentUpdate
            : undefined;
    }
    if (update.type === "prompt_queue") {
        return isPromptQueueState(update.queue)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "prompt_admission") {
        return typeof update.requestId === "string" && update.requestId.length > 0
                && typeof update.content === "string"
                && (update.status === "accepted" && update.reason === undefined
                    || update.status === "rejected" && typeof update.reason === "string" && update.reason.length > 0)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "prompt_withdrawn") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && typeof update.content === "string"
                && isAttachmentIdList(update.attachmentIds)
                && isForwardedPrompt(update.forwarded)
                && isOptionalNonEmptyString(update.sourceAgentId)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "context") {
        return isContextMeasurement(update.measurement)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "model_activity") {
        return parseModelActivity(value, update);
    }
    if (update.type === "model_substitution") {
        return typeof update.model === "string"
                && typeof update.requested === "string"
                && (update.using === undefined
                    || typeof update.using === "string")
                && typeof update.reason === "string"
                && (update.scope === "effort" || update.scope === "model")
                && (update.source === "turn" || update.source === "subagent")
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "compaction") {
        return (update.phase === "started" || update.phase === "finished")
                && typeof update.strategy === "string"
                && (update.provider === undefined
                    || typeof update.provider === "string")
                && (update.model === undefined
                    || typeof update.model === "string")
                && (update.outcome === undefined
                    || isCompactionOutcome(update.outcome))
                && (update.stoppedWithTurn === undefined
                    || typeof update.stoppedWithTurn === "boolean")
                && (update.reason === undefined
                    || typeof update.reason === "string")
                && (update.warning === undefined
                    || typeof update.warning === "string")
                && (update.trigger === undefined
                    || update.trigger === "manual"
                    || update.trigger === "automatic")
                && isOptionalCount(update.tokens)
                && isOptionalCount(update.capacity)
                && isOptionalCount(update.before)
                && isOptionalCount(update.after)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "user_prompt") {
        return typeof update.content === "string"
                && isOptionalAttachments(update.attachments)
                && isOptionalNonEmptyString(update.forwarded_from)
                && isOptionalThreadBrief(update.brief)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "assistant_delta" || update.type === "assistant_thinking") {
        return typeof update.text === "string" ? value as AgentUpdate : undefined;
    }
    if (update.type === "assistant_thinking_progress") {
        return isSequence(update.characters) ? value as AgentUpdate : undefined;
    }
    if (update.type === "tool_started") {
        return typeof update.tool === "string"
                && asRecord(update.args) !== undefined
                && (update.toolCallId === undefined || isNonEmptyString(update.toolCallId))
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "tool_breaker_tripped") {
        return typeof update.tool === "string"
                && update.tool.length > 0
                && Number.isSafeInteger(update.denials)
                && (update.denials as number) > 0
                && (update.action === "withheld"
                    || update.action === "ended-turn")
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "tool_review") {
        return typeof update.tool === "string"
                && (update.args === undefined || asRecord(update.args) !== undefined)
                && (update.decision === "allow"
                    || update.decision === "deny"
                    || update.decision === "unavailable")
                && typeof update.reason === "string"
                && isRiskLevel(update.riskLevel)
                && isUserAuthorization(update.userAuthorization)
                && (update.effectiveAuthorization === undefined
                    || update.effectiveAuthorization === "approved_once")
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "tool_finished") {
        return typeof update.tool === "string"
                && (update.output === undefined
                    || typeof update.output === "string")
                && (update.isError === undefined
                    || typeof update.isError === "boolean")
                && (update.exitCode === undefined
                    || (typeof update.exitCode === "number"
                        && Number.isSafeInteger(update.exitCode)))
                && (update.processId === undefined
                    || (typeof update.processId === "string"
                        && update.processId.length > 0))
                && (update.toolCallId === undefined || isNonEmptyString(update.toolCallId))
                && (update.truncation === undefined || isToolTruncation(update.truncation))
                && (update.agentName === undefined || isNonEmptyString(update.agentName))
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "tool_presentation") {
        return typeof update.tool === "string"
                && isToolPresentation(update.presentation)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "turn_finished") {
        return (update.outcome === undefined
                || update.outcome === "error"
                || update.outcome === "aborted")
            && (update.error === undefined
                || (typeof update.error === "string"
                    && update.error.trim().length > 0))
            && (update.turnTiming === undefined || isTurnTiming(update.turnTiming))
            && (update.steered === undefined || update.steered === true)
            && (update.classifierFailure === undefined
                || isClassifierFailure(update.classifierFailure))
            && (update.modelFailure === undefined || isModelFailure(update.modelFailure))
            && (update.empty === undefined || update.empty === true)
            && (update.usage === undefined || isSessionModelUsage(update.usage))
            && (update.extensionState === undefined || isExtensionSessionStates(update.extensionState))
            && (update.finalText === undefined || typeof update.finalText === "string")
            && (update.requestId === undefined || isNonEmptyString(update.requestId))
            && (update.joinedRequestIds === undefined || isNonEmptyStringArray(update.joinedRequestIds))
            && (update.outputError === undefined
                || (isNonEmptyString(update.outputError) && update.output === undefined))
            && (update.limits === undefined || isTurnLimitFacts(update.limits))
            ? withoutUnknownStopCause(update) as unknown as AgentUpdate
            : undefined;
    }
    if (update.type === "agent_failed") {
        return typeof update.failureId === "string"
                && update.failureId.length > 0
                && typeof update.detail === "string"
                && update.detail.trim().length > 0
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "status") {
        return update.state === "idle"
                || update.state === "working"
                || update.state === "waiting"
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "task_notification") {
        return typeof update.deliveryId === "string"
                && update.deliveryId.length > 0
                && typeof update.sourceAgentId === "string"
                && update.sourceAgentId.length > 0
                && typeof update.content === "string"
                && (update.kind === undefined
                    || update.kind === "attention"
                    || update.kind === "completion"
                    || update.kind === "peer")
                && (update.sourceKind === undefined || isDeliverySourceKind(update.sourceKind))
                && (update.facts === undefined || isDeliveryFacts(update.facts))
                && (update.agentName === undefined || isNonEmptyString(update.agentName))
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "hook_context") {
        return isHookContextFacts(update) ? value as AgentUpdate : undefined;
    }
    if (update.type === "notice") {
        return typeof update.key === "string"
                && (update.requestId === undefined
                    || (typeof update.requestId === "string" && update.requestId.length > 0))
                && (update.text === undefined || (typeof update.text === "string" && update.text.length > 0))
                && (update.source === undefined
                    || (typeof update.source === "string" && update.source.length > 0 && update.source.length <= 128))
                && (update.facts === undefined
                    || (update.source !== undefined && isNoticeFacts(update.facts)))
                && update.key.length > 0
                && typeof update.count === "number"
                && Number.isSafeInteger(update.count)
                && update.count >= 0
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "ui_request_closed") {
        return typeof update.requestId === "string"
                && (update.cause === undefined || isToolApprovalDenyCause(update.cause))
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "model_settings") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && typeof update.pending === "boolean"
                && (update.updatedDefaults === undefined
                    || update.updatedDefaults === true)
                && (update.updatedSession === undefined
                    || update.updatedSession === true)
                && (update.origin === undefined
                    || update.origin === "agent-default"
                    || update.origin === "user")
                && isModelTurnSettings(update.settings)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "agent_selected") {
        return typeof update.requestId === "string"
                && typeof update.name === "string"
                && update.name.length > 0
                && (update.notice === undefined
                    || typeof update.notice === "string")
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "customization_sources") {
        const catalog = asRecord(update.catalog);
        return typeof update.requestId === "string"
            && Array.isArray(catalog?.sources)
            && Array.isArray(catalog?.warnings)
            ? value as AgentUpdate : undefined;
    }
    if (update.type === "agent_catalog") {
        return typeof update.requestId === "string"
                && typeof update.selected === "string"
                && Array.isArray(update.agents)
                && Array.isArray(update.notices)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "agent_rejected") {
        return typeof update.requestId === "string"
                && typeof update.reason === "string"
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "skill_catalog") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && Array.isArray(update.skills)
                && update.skills.every((skill: unknown) => {
                    const row = asRecord(skill);
                    return typeof row?.name === "string"
                        && typeof row.description === "string"
                        && typeof row.disableModelInvocation === "boolean";
                })
                && Array.isArray(update.warnings)
                && update.warnings.every((warning: unknown) =>
                    typeof warning === "string"
                )
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "skill_invocation_accepted") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && typeof update.name === "string"
                && typeof update.prompt === "string"
                && typeof update.queued === "boolean"
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "skill_invocation_rejected") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && typeof update.name === "string"
                && typeof update.reason === "string"
                && update.reason.length > 0
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "session_model_settings_history") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && Array.isArray(update.entries)
                && update.entries.every((entry: unknown) =>
                    typeof entry === "object"
                    && entry !== null
                    && isModelTurnSettings(Reflect.get(entry, "settings"))
                    && typeof Reflect.get(entry, "timestamp") === "string"
                    && (Reflect.get(entry, "origin") === "agent-default"
                        || Reflect.get(entry, "origin") === "user")
                )
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "model_settings_rejected") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && (update.reason === "invalid" || update.reason === "unavailable")
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "pool_admission_progress") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && typeof update.step === "string"
                && typeof update.label === "string"
                && (update.status === "running"
                    || update.status === "passed"
                    || update.status === "failed"
                    || update.status === "skipped")
                && (update.detail === undefined
                    || typeof update.detail === "string")
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "pool_admission_result") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && typeof update.provider === "string"
                && typeof update.model === "string"
                && (update.verdict === "added"
                    || update.verdict === "incompatible"
                    || update.verdict === "unavailable"
                    || update.verdict === "pool_write_refused")
                && (update.reason === undefined
                    || typeof update.reason === "string")
                && (update.statusCode === undefined
                    || Number.isSafeInteger(update.statusCode))
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "permissions") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && isApprovalMode(update.mode)
                && typeof update.pending === "boolean"
                && (update.origin === undefined
                    || update.origin === "agent-default"
                    || update.origin === "user")
                && (update.warning === undefined
                    || (typeof update.warning === "string"
                        && update.warning.length > 0))
                ? withPermissionInspection(value, update)
                : undefined;
    }
    if (update.type === "permissions_rejected") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && (update.reason === "invalid" || update.reason === "unavailable")
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "ui_request") {
        const request = asRecord(update.request);
        if (
            typeof update.requestId !== "string"
            || update.requestId.length === 0
            || (update.timeoutMs !== undefined && !isNonNegativeInteger(update.timeoutMs))
        ) {
            return undefined;
        }
        const { timeoutMs: _timeoutMs, ...uiRequestKeys } = update;
        if (request?.type === "user_question") {
            return hasExactKeys(uiRequestKeys, ["type", "requestId", "request", "seq"])
                    && isUserQuestionRequest(request)
                ? value as AgentUpdate
                : undefined;
        }
        if (request?.type === "configuration_required") {
            const pendingAction = asRecord(request.pendingAction);
            return hasExactKeys(uiRequestKeys, ["type", "requestId", "request", "seq"])
                    && parseSettingsDestination(request.destination) !== undefined
                    && typeof request.reason === "string"
                    && request.reason.trim().length > 0
                    && typeof pendingAction?.id === "string"
                    && pendingAction.id.length > 0
                    && pendingAction.kind === "subagent_launch"
                    && Number.isSafeInteger(pendingAction.count)
                    && (pendingAction.count as number) > 0
                ? value as AgentUpdate
                : undefined;
        }
        const toolCall = asRecord(request?.toolCall);
        return request?.type === "tool_approval"
                && typeof request.reason === "string"
                && typeof request.warning === "string"
                && (request.restrictedChoices === undefined
                    || request.restrictedChoices === true)
                && (request.allowNotes === undefined || request.allowNotes === false)
                && isToolApprovalReview(request.review)
                && (request.sourceAgentId === undefined
                    || (typeof request.sourceAgentId === "string"
                        && request.sourceAgentId.length > 0))
                && (request.sourceTask === undefined
                    || (typeof request.sourceTask === "string"
                        && request.sourceTask.length > 0))
                && (request.workspace === undefined
                    || (typeof request.workspace === "string"
                        && request.workspace.length > 0))
                && (request.chat === undefined
                    || typeof request.chat === "boolean")
                && (
                    request.permissionGrants === undefined
                    || (
                        Array.isArray(request.permissionGrants)
                        && request.permissionGrants.length > 0
                        && request.permissionGrants.every(
                            isPermissionGrantProposal,
                        )
                    )
                )
                && typeof toolCall?.id === "string"
                && typeof toolCall.name === "string"
                && asRecord(toolCall.input) !== undefined
            ? value as AgentUpdate
            : undefined;
    }
    return undefined;
}

function isAttachmentIdList(value: unknown): boolean {
    return value === undefined
        || (Array.isArray(value)
            && value.every((id) => typeof id === "string" && id.length > 0));
}

function isForwardedPrompt(value: unknown): boolean {
    if (value === undefined) return true;
    const forwarded = asRecord(value);
    return forwarded !== undefined
        && typeof forwarded.content === "string"
        && typeof forwarded.from === "string"
        && forwarded.from.length > 0
        && isAttachmentIdList(forwarded.attachmentIds);
}

function isPromptQueueState(value: unknown): boolean {
    const queue = asRecord(value);
    return queue !== undefined
        && typeof queue.draining === "boolean"
        && Array.isArray(queue.prompts)
        && queue.prompts.every((candidate) => {
            const prompt = asRecord(candidate);
            return prompt !== undefined
                && typeof prompt.content === "string"
                && (prompt.state === "held" || prompt.state === "released")
                && isAttachmentIdList(prompt.attachmentIds)
                && isForwardedPrompt(prompt.forwarded)
                && isOptionalNonEmptyString(prompt.sourceAgentId);
        });
}

function isSessionModelUsage(value: unknown): boolean {
    const usage = asRecord(value);
    if (!Array.isArray(usage?.rows)) return false;
    return usage.rows.every((value) => {
        const row = asRecord(value);
        return typeof row?.provider === "string"
            && typeof row.model === "string"
            && nonNegative(row.calls)
            && nonNegative(row.durationMs)
            && nonNegative(row.inputTokens)
            && nonNegative(row.outputTokens)
            && nonNegative(row.cachedInputTokens)
            && (row.cacheWriteInputTokens === undefined
                || nonNegative(row.cacheWriteInputTokens))
            && nonNegative(row.reasoningTokens)
            && nonNegative(row.totalTokens)
            && nonNegative(row.callsWithoutCost)
            && (row.cost === undefined
                || (typeof row.cost === "number" && Number.isFinite(row.cost)));
    });
}

function nonNegative(value: unknown): boolean {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseModelActivity(
    value: unknown,
    update: Record<string, unknown>,
): AgentUpdate | undefined {
    if (
        typeof update.model !== "string"
        || update.model.length === 0
        || !isPositiveInteger(update.maxAttempts)
    ) {
        return undefined;
    }
    const failure = asRecord(update.failure);
    return update.phase === "retrying"
            && isPositiveInteger(update.nextAttempt)
            && (update.nextAttempt as number) <= (update.maxAttempts as number)
            && Number.isSafeInteger(update.delayMs)
            && (update.delayMs as number) >= 0
            && typeof update.retryAt === "string"
            && !Number.isNaN(Date.parse(update.retryAt))
            && failure !== undefined
            && isProviderFailureKind(failure?.kind)
            && (update.replacesPartialAttempt === undefined
                || update.replacesPartialAttempt === true)
            && (failure.statusCode === undefined
                || (Number.isSafeInteger(failure.statusCode)
                    && (failure.statusCode as number) >= 100
                    && (failure.statusCode as number) <= 599))
        ? value as AgentUpdate
        : undefined;
}


function withPermissionInspection(
    value: unknown,
    update: Record<string, unknown>,
): AgentUpdate | undefined {
    if (update.inspection === undefined) {
        return value as AgentUpdate;
    }
    if (isPermissionInspection(update.inspection)) {
        return value as AgentUpdate;
    }
    const inspection = migrateLegacyInspection(update.inspection);
    const message = asRecord(value);
    if (inspection === undefined || message === undefined) {
        return undefined;
    }
    return { ...message, inspection } as AgentUpdate;
}

function migrateLegacyInspection(value: unknown): PermissionInspection | undefined {
    const source = asRecord(value);
    const selected = asRecord(source?.selected);
    if (
        selected === undefined
        || typeof selected.name !== "string"
        || !Array.isArray(selected.rules)
        || !Array.isArray(source?.availableProfiles)
        || !Array.isArray(source?.activeGrants)
    ) {
        return undefined;
    }
    const rules = selected.rules.map((rule) => {
        const entry = asRecord(rule);
        const when = legacyPredicate(entry?.when);
        return entry === undefined || typeof entry.name !== "string"
                || when === undefined
                || !isPermissionOutcome(entry.then)
                ? undefined
                : { name: entry.name, when, then: entry.then };
    });
    if (rules.some((rule) => rule === undefined)) {
        return undefined;
    }
    const activeGrants = source.activeGrants.map((grant) => {
        const entry = asRecord(grant);
        const when = legacyPredicate(entry?.when);
        return typeof entry?.id === "string"
                && entry.id.length > 0
                && (entry.kind === "action"
                    || entry.kind === "capability"
                    || entry.kind === "command")
                && entry.scope === "session"
                && entry.lifetime === "session"
                && when !== undefined
            ? {
                id: entry.id,
                kind: entry.kind === "capability" ? "action" : entry.kind,
                when,
                scope: "session" as const,
                lifetime: "session" as const,
            }
            : undefined;
    });
    if (
        activeGrants.some((grant) => grant === undefined)
        || !source.availableProfiles.every(
            (name) => typeof name === "string" && name.length > 0,
        )
        || !isPermissionOutcome(selected.defaultOutcome)
    ) {
        return undefined;
    }
    return {
        selected: {
            name: selected.name,
            rules: rules as PermissionInspection["selected"]["rules"],
            defaultOutcome: selected.defaultOutcome,
            ...(typeof selected.reviewerProfile === "string"
                ? { reviewerProfile: selected.reviewerProfile }
                : {}),
        },
        availableModes: source.availableProfiles as string[],
        activeGrants: activeGrants as PermissionInspection["activeGrants"],
    };
}

function legacyPredicate(value: unknown) {
    const source = asRecord(value);
    if (source === undefined) {
        return undefined;
    }
    const predicate: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(source)) {
        if (key === "capability") {
            predicate.verb = raw === "execute" || raw === "network"
                ? "unknown"
                : raw;
        } else if (key === "pathScope" || key === "path_scope") {
            predicate.scope = raw;
        } else if (
            key === "tool"
            || key === "verb"
            || key === "path"
            || key === "scope"
            || key === "operation"
            || key === "executable"
        ) {
            predicate[key] = raw;
        }
    }
    return isPermissionPredicate(predicate) ? predicate : undefined;
}

function isPermissionOutcome(value: unknown): value is "allow" | "review" | "ask" | "deny" {
    return value === "allow"
        || value === "review"
        || value === "ask"
        || value === "deny";
}

function isToolApprovalReview(value: unknown): boolean {
    if (value === undefined) return true;
    const review = asRecord(value);
    return review !== undefined
        && hasKeys(review, ["decision", "reason", "riskLevel"], ["model"])
        && review.decision === "deny"
        && typeof review.reason === "string"
        && review.reason.trim().length > 0
        && isRiskLevel(review.riskLevel)
        && (review.model === undefined
            || (typeof review.model === "string" && review.model.trim().length > 0));
}

function isUserQuestionRequest(request: Record<string, unknown>): boolean {
    if (
        !hasKeys(request, ["type", "question", "choices"], ["allowCustom", "allowNotes", "customLabel", "outOfBand"])
        || (request.allowCustom !== undefined && typeof request.allowCustom !== "boolean")
        || (request.allowNotes !== undefined && typeof request.allowNotes !== "boolean")
        || (request.customLabel !== undefined && (typeof request.customLabel !== "string" || request.customLabel.trim().length === 0))
        || (request.outOfBand !== undefined && request.outOfBand !== true)
        || typeof request.question !== "string"
        || request.question.trim().length === 0
        || !Array.isArray(request.choices)
        || request.choices.length < 2
        || request.choices.length > 9
    ) {
        return false;
    }
    const ids = new Set<string>();
    let recommended = false;
    for (const value of request.choices) {
        const choice = asRecord(value);
        if (
            choice === undefined
            || !hasKeys(
                choice,
                ["id", "label"],
                ["description", "preview", "recommended"],
            )
            || typeof choice.id !== "string"
            || choice.id.trim().length === 0
            || typeof choice.label !== "string"
            || choice.label.trim().length === 0
            || (Object.hasOwn(choice, "description")
                && (typeof choice.description !== "string"
                    || choice.description.trim().length === 0))
            || (Object.hasOwn(choice, "preview")
                && typeof choice.preview !== "string")
            || (Object.hasOwn(choice, "recommended")
                && choice.recommended !== true)
            || ids.has(choice.id)
        ) {
            return false;
        }
        if (choice.recommended === true) {
            if (recommended) {
                return false;
            }
            recommended = true;
        }
        ids.add(choice.id);
    }
    return true;
}

function hasExactKeys(
    value: Record<string, unknown>,
    expected: readonly string[],
): boolean {
    const keys = Object.keys(value);
    return keys.length === expected.length
        && expected.every((key) => Object.hasOwn(value, key));
}

function hasKeys(
    value: Record<string, unknown>,
    required: readonly string[],
    optional: readonly string[],
): boolean {
    return required.every((key) => Object.hasOwn(value, key))
        && Object.keys(value).every((key) =>
            required.includes(key) || optional.includes(key)
        );
}

function parseTimelineReply(
    value: unknown,
    update: Record<string, unknown>,
): AgentUpdate | undefined {
    if (update.type === "timeline") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && Array.isArray(update.boundaries)
                && update.boundaries.every(isTimelineBoundary)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "timeline_action_preview") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && isTimelinePlan(update.plan)
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "timeline_action_applied") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && typeof update.planId === "string"
                && update.planId.length > 0
            ? value as AgentUpdate
            : undefined;
    }
    if (update.type === "timeline_action_rejected") {
        return typeof update.requestId === "string"
                && update.requestId.length > 0
                && (update.operation === "preview" || update.operation === "apply")
                && (
                    update.reason === "busy"
                    || update.reason === "plan_expired"
                    || update.reason === "not_plan_owner"
                    || update.reason === "boundary_missing"
                    || update.reason === "session_changed"
                    || update.reason === "unavailable"
                )
            ? value as AgentUpdate
            : undefined;
    }
    return undefined;
}

function isTimelineReplyType(value: unknown): boolean {
    return value === "timeline"
        || value === "timeline_action_preview"
        || value === "timeline_action_applied"
        || value === "timeline_action_rejected";
}

function isOneshotReplyType(value: unknown): boolean {
    return value === "oneshot_result" || value === "oneshot_rejected";
}

function parseOneshotReply(
    value: unknown,
    update: Record<string, unknown>,
): AgentUpdate | undefined {
    if (typeof update.requestId !== "string" || update.requestId.length === 0) {
        return undefined;
    }
    if (update.type === "oneshot_result") {
        return typeof update.text === "string"
                && typeof update.model === "string"
                && (update.provider === undefined
                    || typeof update.provider === "string")
            ? value as AgentUpdate
            : undefined;
    }
    return typeof update.reason === "string" && update.reason.length > 0
        ? value as AgentUpdate
        : undefined;
}

const SESSION_FOLDER_REFUSALS: Readonly<Record<SessionFolderRefusal, true>> = {
    invalid_path: true,
    missing: true,
    not_a_directory: true,
    filesystem_root: true,
    home: true,
    contains_home: true,
    vera_home: true,
    too_many: true,
    not_listed: true,
    unavailable: true,
};

function parseSessionFolderReply(
    value: unknown,
    update: Record<string, unknown>,
): AgentUpdate | undefined {
    if (typeof update.requestId !== "string" || update.requestId.length === 0) return undefined;
    const valid = update.type === "session_folders"
        ? Array.isArray(update.folders) && update.folders.every((folder) => typeof folder === "string")
        : typeof update.reason === "string" && Object.hasOwn(SESSION_FOLDER_REFUSALS, update.reason);
    return valid ? value as AgentUpdate : undefined;
}

function isSessionNameReplyType(value: unknown): boolean {
    return value === "session_name" || value === "session_name_rejected";
}

function parseSessionNameReply(
    value: unknown,
    update: Record<string, unknown>,
): AgentUpdate | undefined {
    if (
        typeof update.requestId !== "string"
        || update.requestId.length === 0
    ) {
        return undefined;
    }
    if (update.type === "session_name") {
        return typeof update.name === "string" || update.name === null
            ? value as AgentUpdate
            : undefined;
    }
    return update.reason === "invalid" || update.reason === "unavailable"
        ? value as AgentUpdate
        : undefined;
}

function isImageAttachmentReplyType(value: unknown): boolean {
    return value === "image_attached" || value === "image_attachment_rejected";
}

function parseImageAttachmentReply(
    value: unknown,
    update: Record<string, unknown>,
): AgentUpdate | undefined {
    if (typeof update.requestId !== "string" || update.requestId.length === 0) {
        return undefined;
    }
    if (update.type === "image_attachment_rejected") {
        return typeof update.error === "string" && update.error.trim().length > 0
            ? value as AgentUpdate
            : undefined;
    }
    const attachment = asRecord(update.attachment);
    return typeof attachment?.id === "string"
            && attachment.id.length > 0
            && typeof attachment.name === "string"
            && attachment.name.length > 0
            && typeof attachment.mediaType === "string"
            && Number.isSafeInteger(attachment.bytes)
            && (attachment.bytes as number) > 0
            && Number.isSafeInteger(attachment.width)
            && (attachment.width as number) > 0
            && Number.isSafeInteger(attachment.height)
            && (attachment.height as number) > 0
        ? value as AgentUpdate
        : undefined;
}

function isTimelineBoundary(value: unknown): boolean {
    const boundary = asRecord(value);
    return typeof boundary?.userMessageId === "string"
        && boundary.userMessageId.length > 0
        && typeof boundary.timestamp === "string"
        && typeof boundary.prompt === "string"
        && isOptionalAttachments(boundary.attachments)
        && isSequence(boundary.position);
}

function isTimelinePlan(value: unknown): boolean {
    const plan = asRecord(value);
    return typeof plan?.planId === "string"
        && plan.planId.length > 0
        && typeof plan.expectedHeadId === "string"
        && plan.expectedHeadId.length > 0
        && isTimelineBoundary(plan.boundary)
        && isSequence(plan.keptMessageCount)
        && isSequence(plan.setAsideMessageCount);
}

export interface ParsedHistoryPage {
    readonly before: string;
    readonly entries: readonly TranscriptEntry[];
    readonly page: HistoryPageInfo;
}

export function parseHistoryPagePayload(
    value: unknown,
): ParsedHistoryPage | undefined {
    const response = asRecord(value);
    const entries = parseTranscriptEntries(response?.entries);
    if (
        response === undefined
        || response.type !== "history_page"
        || typeof response.request_id !== "string"
        || response.request_id.length === 0
        || typeof response.before !== "string"
        || response.before.length === 0
        || entries === undefined
        || !isHistoryPageInfo(response.page)
    ) {
        return undefined;
    }
    return {
        before: response.before,
        entries,
        page: response.page as HistoryPageInfo,
    };
}

const KNOWN_TRANSCRIPT_KINDS: Record<TranscriptEntry["kind"], true> = {
    user: true,
    assistant: true,
    reasoning: true,
    tool: true,
    tool_result: true,
    presentation: true,
    model_substitution: true,
    error: true,
    empty: true,
    harness: true,
    hook_context: true,
    delivery: true,
};

function parseTranscriptEntries(value: unknown): TranscriptEntry[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const entries: TranscriptEntry[] = [];
    for (const item of value) {
        const entry = asRecord(item);
        if (entry === undefined || typeof entry.kind !== "string") return undefined;
        if (!Object.hasOwn(KNOWN_TRANSCRIPT_KINDS, entry.kind)) continue;
        if (!isTranscriptEntry(item)) return undefined;
        entries.push(entry.kind === "error" || entry.kind === "harness"
            ? withoutUnknownStopCause(entry) as unknown as TranscriptEntry
            : item);
    }
    return entries;
}

function withoutUnknownStopCause(value: Record<string, unknown>): Record<string, unknown> {
    if (value.stopCause === undefined || isStopCause(value.stopCause)) return value;
    const { stopCause: _stopCause, ...rest } = value;
    return rest;
}

function isTranscriptEntry(value: unknown): value is TranscriptEntry {
    const entry = asRecord(value);
    if (entry?.turnTiming !== undefined && !isTurnTiming(entry.turnTiming)) return false;
    if (entry?.recordedAt !== undefined
        && (typeof entry.recordedAt !== "number" || !Number.isFinite(entry.recordedAt))) return false;
    if (entry?.kind === "harness") {
        return typeof entry.text === "string"
            && (entry.tone === "primary" || entry.tone === "soft" || entry.tone === "error");
    }
    if (entry?.kind === "hook_context") {
        return isHookContextFacts(entry);
    }
    if (entry?.kind === "delivery") {
        return typeof entry.deliveryId === "string"
            && entry.deliveryId.length > 0
            && typeof entry.sourceAgentId === "string"
            && entry.sourceAgentId.length > 0
            && typeof entry.content === "string"
            && (entry.deliveryKind === "attention"
                || entry.deliveryKind === "completion"
                || entry.deliveryKind === "peer")
            && (entry.sourceKind === undefined || isDeliverySourceKind(entry.sourceKind))
            && (entry.facts === undefined || isDeliveryFacts(entry.facts));
    }
    if (entry?.kind === "user") {
        return typeof entry.text === "string"
            && isOptionalAttachments(entry.attachments)
            && isOptionalNonEmptyString(entry.forwarded_from)
            && isOptionalThreadBrief(entry.brief);
    }
    if (entry?.kind === "assistant" || entry?.kind === "reasoning") {
        return typeof entry.text === "string";
    }
    if (entry?.kind === "error") {
        const outcome = entry.outcome;
        return (outcome === undefined
                || outcome === "error"
                || outcome === "aborted")
            && (entry.detail === undefined
                || (typeof entry.detail === "string"
                    && entry.detail.trim().length > 0))
            && (entry.steered === undefined || entry.steered === true)
            && (entry.classifierFailure === undefined
                || isClassifierFailure(entry.classifierFailure))
            && (entry.modelFailure === undefined || isModelFailure(entry.modelFailure));
    }
    if (entry?.kind === "empty") {
        return true;
    }
    if (entry?.kind === "model_substitution") {
        return isModelSubstitution(entry.substitution);
    }
    if (entry?.kind === "presentation") {
        return isToolPresentation(entry.presentation);
    }
    if (entry?.kind === "tool_result") {
        return typeof entry.tool === "string"
            && typeof entry.output === "string"
            && typeof entry.isError === "boolean"
            && (entry.exitCode === undefined
                || (typeof entry.exitCode === "number"
                    && Number.isSafeInteger(entry.exitCode)))
            && (entry.processId === undefined
                || (typeof entry.processId === "string"
                    && entry.processId.length > 0))
            && (entry.classifierOutcome === undefined
                || isClassifierOutcome(entry.classifierOutcome))
            && (entry.withheld === undefined || entry.withheld === true);
    }
    return entry?.kind === "tool"
        && typeof entry.tool === "string"
        && asRecord(entry.args) !== undefined;
}

function isHookContextFacts(value: Record<string, unknown>): boolean {
    return (value.phase === "pre_turn" || value.phase === "turn_ending")
        && (value.source === undefined
            || (typeof value.source === "string" && value.source.length > 0))
        && (value.display === undefined || isHookDisplay(value.display));
}

function isModelSubstitution(value: unknown): boolean {
    const substitution = asRecord(value);
    return substitution !== undefined
        && typeof substitution.model === "string"
        && typeof substitution.requested === "string"
        && (substitution.using === undefined
            || typeof substitution.using === "string")
        && typeof substitution.reason === "string"
        && (substitution.scope === "effort" || substitution.scope === "model");
}

function isClassifierFailure(value: unknown): boolean {
    const failure = asRecord(value);
    return failure !== undefined
        && typeof failure.tool === "string"
        && failure.tool.length > 0
        && (failure.classifier === undefined
            || (typeof failure.classifier === "string"
                && failure.classifier.length > 0))
        && (isProviderFailureKind(failure.kind)
            || failure.kind === "no_route"
            || failure.kind === "unreadable"
            || failure.kind === "undescribed")
        && (failure.detail === undefined || typeof failure.detail === "string")
        && (failure.resetsAt === undefined || isPositiveInteger(failure.resetsAt))
        && (failure.timeoutMs === undefined || isPositiveInteger(failure.timeoutMs));
}

function isModelFailure(value: unknown): boolean {
    const failure = asRecord(value);
    return failure !== undefined
        && typeof failure.model === "string"
        && failure.model.length > 0
        && isProviderFailureKind(failure.kind)
        && (failure.statusCode === undefined
            || (Number.isSafeInteger(failure.statusCode)
                && (failure.statusCode as number) >= 100
                && (failure.statusCode as number) <= 599))
        && (failure.providerMessage === undefined
            || typeof failure.providerMessage === "string")
        && (failure.resetsAt === undefined || isPositiveInteger(failure.resetsAt));
}

function isOptionalAttachments(value: unknown): boolean {
    return value === undefined || (
        Array.isArray(value)
        && value.every((entry) => {
            const attachment = asRecord(entry);
            return typeof attachment?.id === "string"
                && attachment.id.length > 0
                && (attachment.name === undefined
                    || typeof attachment.name === "string");
        })
    );
}

function isAvailableModel(value: unknown): boolean {
    const model = asRecord(value);
    return typeof model?.provider === "string"
        && typeof model.model === "string"
        && typeof model.label === "string"
        && typeof model.description === "string"
        && (model.contextWindow === undefined
            || (Number.isSafeInteger(model.contextWindow)
                && (model.contextWindow as number) > 0))
        && isLevelList(model.levels)
        && (model.defaultLevel === undefined
            || typeof model.defaultLevel === "string");
}

function isPooledModel(value: unknown): boolean {
    const model = asRecord(value);
    return typeof model?.provider === "string"
        && typeof model.model === "string"
        && typeof model.label === "string"
        && (model.poolName === undefined
            || typeof model.poolName === "string")
        && typeof model.available === "boolean"
        && typeof model.verified === "boolean"
        && (model.description === undefined
            || typeof model.description === "string")
        && (model.contextWindow === undefined
            || (Number.isSafeInteger(model.contextWindow)
                && (model.contextWindow as number) > 0))
        && isLevelList(model.levels)
        && (model.defaultLevel === undefined
            || typeof model.defaultLevel === "string");
}

function isLevelList(value: unknown): boolean {
    return Array.isArray(value) && value.every(isReasoningLevel);
}

function isReasoningLevel(value: unknown): boolean {
    const level = asRecord(value);
    return typeof level?.id === "string"
        && typeof level.label === "string"
        && (level.description === undefined
            || typeof level.description === "string");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function isSequence(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isPositiveInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) > 0;
}

function isToolApprovalDenyCause(value: unknown): boolean {
    return value === "timeout" || value === "cancelled" || value === "no_client";
}

function isProviderFailureKind(value: unknown): boolean {
    return value === "connection"
        || value === "timeout"
        || value === "rate_limit"
        || value === "server"
        || value === "authentication"
        || value === "payment_required"
        || value === "permission"
        || value === "invalid_request"
        || value === "request_build"
        || value === "not_found"
        || value === "request_too_large"
        || value === "unknown";
}

function isOptionalCount(value: unknown): boolean {
    return value === undefined
        || (Number.isSafeInteger(value) && (value as number) >= 0);
}

function isCompactionOutcome(value: unknown): boolean {
    return value === "compacted"
        || value === "not_needed"
        || value === "no_boundary"
        || value === "rejected"
        || value === "unavailable"
        || value === "cancelled"
        || value === "busy";
}

function isRiskLevel(value: unknown): boolean {
    return value === "low"
        || value === "medium"
        || value === "high"
        || value === "critical";
}

function isUserAuthorization(value: unknown): boolean {
    return value === "unknown"
        || value === "low"
        || value === "medium"
        || value === "high";
}

function isOptionalNonEmptyString(value: unknown): boolean {
    return value === undefined
        || (typeof value === "string" && value.length > 0);
}

function isOptionalThreadBrief(value: unknown): boolean {
    if (value === undefined) return true;
    const brief = asRecord(value);
    return brief !== undefined
        && typeof brief.descriptionPath === "string"
        && brief.descriptionPath.length > 0;
}

function isModelReasoningEffort(value: unknown): boolean {
    return typeof value === "string" && value.length > 0;
}

function isHistoryPageInfo(value: unknown): boolean {
    const page = asRecord(value);
    return page !== undefined
        && isPositiveInteger(page.pageVersion)
        && typeof page.hasMore === "boolean"
        && (page.olderBefore === undefined
            || (typeof page.olderBefore === "string"
                && page.olderBefore.length > 0))
        && (page.headId === undefined
            || (typeof page.headId === "string" && page.headId.length > 0))
        && (page.tailId === undefined
            || (typeof page.tailId === "string" && page.tailId.length > 0));
}

function isAgentStatus(value: unknown): value is AgentStatus {
    return value === "idle" || value === "working" || value === "waiting";
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

function isNonEmptyStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(isNonEmptyString);
}

function isToolTruncation(value: unknown): boolean {
    const record = asRecord(value);
    return record !== undefined
        && isNonNegativeInteger(record.originalBytes)
        && isNonNegativeInteger(record.retainedBytes)
        && (record.spillPath === undefined || isNonEmptyString(record.spillPath));
}

function isNonNegativeInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}
