import { receiveCustomizationSources } from "./customization-sources.ts";
import { isConfigurationRequiredUiRequestUpdate, isTimelineReplyUpdate } from "../../../src/engine/protocol.ts";
import { anyOverlayOpen, applyTimelineTransition, catalogRefreshSweepResult, defaultModelChangeNotice, dropSettledVerificationConsole, emitExperimentalAgentEvent, failPendingSkillInvocations, finishStreamingAssistant, finishThoughtPhase, focusActiveSurface, hideVerificationConsole, modelPickerActionOptions, notifyExtensionSettings, observeActivity, openNamePrompt, poolVerifySweepResult, receiveSkillCatalog, receiveSkillInvocation, refreshSessionPicker, refreshWorkspaceSidebarRoster, rejectPendingExtensionSettingsFor, rejectionNotice, renderJumpToBottom, renderState, reportConnectionError, requestSkillCommands, retryPoolAdmission, sendCommand, settleExtensionModelSettings, showModeToast, showStatusNotice, syncConfigurationRequiredRequest } from "../main.ts";
import { closeTransientOverlaysForUiRequest, focusedAgentState, hostOwnsPromptQueue, modelSettingsForOpenPicker, setSidebarFocused } from "../main/agents-dials.ts";
import { adoptReportedPermission } from "../dials.ts";
import { adoptFallbackSessionTitle, applyTerminalTitle, refreshTerminalTitle } from "../main/chrome.ts";
import { isSettingsRetryTrigger, noticeRepeatedModelFailure, requestAgentSettings, retryMissingAgentSettings } from "../main/diagnostics-ops.ts";
import { settleWizardVerification, wizardTookCatalogRefresh, wizardTookModelSettings } from "../main/onboarding-wizard-ops.ts";
import { capturePromptOrigin, releaseDroppedImage, restorePromptOrigin, settlePromptAttachment } from "../main/prompt-routing.ts";
import { resumePendingImageSubmit, submitPrompt } from "../main/submit-prompt.ts";
import { mainComposerContext } from "./composer-context.ts";
import { syncTuiPreferencesList } from "../preferences-list.ts";
import { refreshModelSwitcher } from "../main/model-switcher-ops.ts";
import { modelSwitcherKey } from "../model-switcher.ts";
import { startTuiOverridesMenu, startTuiReviewerMenu, syncTuiModelPicker, withTuiPickerParent } from "../settings-picker.ts";
import { appendTuiError, appendTuiNotice, applyAgentUpdate, beginNextQueuedTuiTurn } from "../state.ts";
import { applyTuiTimelineReply } from "../timeline-picker.ts";
import { applyTuiUiRequestUpdate } from "../ui-request-queue.ts";
import type { TuiRuntime } from "./runtime.ts";
import { randomUUID } from "node:crypto";
import { refreshProviderPicker } from "./model-pickers.ts";
import { settleQueueRecall, isRetainingQueueRecall, finishRetainedQueueRecall } from "./queue-recall.ts";
import { clearTranscriptAnchorPadding } from "./transcript-nodes.ts";
import { HostConnectionClosedError } from "../../../src/host/connection.ts";
import { historyUserPrompts, historyWindowFirstUserText } from "../../shared/history-window.ts";
import { cancelExtensionReveal, failExtensionReveal } from "./extension-reveal.ts";
import { renderedExtensionNotice } from "../extension-notice.ts";
import { applyExtensionConfigNotice } from "./extensions-ops.ts";
import { holdLateSubagentViewport, resumeLateSubagentFollow } from "./late-subagent-notices.ts";

export async function receiveAgentUpdates(rt: TuiRuntime): Promise<void> {
    const generation = rt.clientGeneration;
    const source = rt.client;
    try {
        while (!rt.shuttingDown && (generation === rt.clientGeneration || isRetainingQueueRecall(rt, source))) {
            const received = await source.receive();
            if (rt.shuttingDown) return;
            if (generation !== rt.clientGeneration) {
                if (!isRetainingQueueRecall(rt, source)) return;
                settleQueueRecall(rt, received, source);
                continue;
            }
            if (receiveCustomizationSources(source, received)) continue;
            if (
                received.type === "notice"
                && applyExtensionConfigNotice(rt, received)
            ) continue;
            const update = renderedExtensionNotice(
                received,
                (extensionId, notice) => rt.clientExtensionRegistry?.renderNotice(extensionId, notice),
            );
            if (update === undefined) continue;
            if (rt.shuttingDown || generation !== rt.clientGeneration) {
                return;
            }
            if (
                !rt.sessionSwitchPending
                && (update.type === "model_settings" || update.type === "model_settings_rejected")
                && update.requestId === rt.hostReconnectProbeId
            ) {
                rt.hostReconnectAttempted = false;
                rt.hostReconnectProbeId = undefined;
                rt.hostReconnectProbe = undefined;
            }
            if (
                rt.sessionSwitchPending
                && rt.sessionSwitchOperation === "clear"
                && rt.sessionSwitchClearingMain
            ) {
                rt.sessionSwitchBufferedUpdates.push(update);
                continue;
            }
            if (
                update.type === "image_attached"
                || update.type === "image_attachment_rejected"
            ) {
                if (settlePromptAttachment(rt, source, update)) continue;
                releaseDroppedImage(rt, update.requestId);
                const draft = mainComposerContext(rt);
                const imageIndex = draft.pendingImages.findIndex(
                    (image) => image.requestId === update.requestId,
                );
                if (imageIndex === -1) continue;
                if (update.type === "image_attached") {
                    draft.pendingImages[imageIndex] = {
                        ...draft.pendingImages[imageIndex],
                        requestId: update.requestId,
                        id: update.attachment.id,
                        name: update.attachment.name,
                    };
                    showStatusNotice(rt,
                        `attached ${update.attachment.name} · ${draft.pendingImages.length} pending`,
                    );
                    if (
                        draft.submitAfterImageAttachment
                        && draft.pendingImages.every((image) => image.id !== undefined)
                    ) {
                        draft.submitAfterImageAttachment = false;
                        queueMicrotask(() => resumePendingImageSubmit(rt, draft));
                    }
                } else {
                    draft.submitAfterImageAttachment = false;
                    const [rejected] = draft.pendingImages.splice(imageIndex, 1);
                    if (rejected !== undefined) {
                        draft.composer.removeImageChip(rejected.requestId);
                    }
                    rt.state = appendTuiError(
                        rt.state,
                        `Could not attach image: ${update.error}`,
                    );
                    renderState(rt);
                }
                continue;
            }
            if (
                update.type === "oneshot_result"
                || update.type === "oneshot_rejected"
            ) {
                const pending = rt.pendingOneshots.get(update.requestId);
                if (pending === undefined) continue;
                if (update.type === "oneshot_result") {
                    pending.resolve({
                        text: update.text,
                        model: update.model,
                        ...(update.provider === undefined
                            ? {}
                            : { provider: update.provider }),
                    });
                } else {
                    pending.reject(new Error(update.reason));
                }
                continue;
            }
            if (
                update.type === "session_name"
                || update.type === "session_name_rejected"
            ) {
                const heldName = update.requestId === rt.homeNameRequestId;
                if (
                    !heldName
                    && update.requestId !== rt.pendingSessionRename?.requestId
                ) {
                    continue;
                }
                const pending = heldName ? undefined : rt.pendingSessionRename;
                if (heldName) {
                    rt.homeNameRequestId = undefined;
                } else {
                    rt.pendingSessionRename = undefined;
                }
                if (update.type === "session_name") {
                    rt.state = appendTuiNotice(
                        rt.state,
                        update.name === null
                            ? "session name cleared"
                            : `session renamed: ${update.name}`,
                    );
                    if (update.name === null) {
                        rt.sessionTitle = undefined;
                        refreshTerminalTitle(rt);
                    } else {
                        rt.sessionTitle = update.name;
                        applyTerminalTitle(rt);
                    }
                } else {
                    if (pending?.commandText !== undefined && pending.origin !== undefined && pending.clearedRevision !== undefined) {
                        restorePromptOrigin(rt, pending.origin, pending.clearedRevision, pending.commandText);
                    }
                    rt.state = appendTuiError(
                        rt.state,
                        update.reason === "invalid"
                            ? "Session name must be 1 to 200 UTF-8 bytes"
                            : "Could not rename this session",
                    );
                }
                if (
                    update.type === "session_name"
                    && rt.settingsPicker?.kind === "session"
                ) {
                    void refreshSessionPicker(rt);
                }
                if (
                    update.type === "session_name"
                    && rt.workspaceSidebar !== undefined
                ) {
                    refreshWorkspaceSidebarRoster(rt);
                }
                renderState(rt);
                if (!anyOverlayOpen(rt)) {
                    rt.composer.focus();
                }
                focusActiveSurface(rt);
                continue;
            }
            if (
                update.type === "ui_request"
                || update.type === "ui_request_closed"
            ) {
                if (update.type === "ui_request") {
                    if (rt.pendingUiRequest === undefined) {
                        rt.followTranscriptAfterUiRequest = rt.transcript.scrollTop
                            >= rt.transcript.scrollHeight
                                - rt.transcript.viewport.height;
                    }
                    if (!(
                        isConfigurationRequiredUiRequestUpdate(update)
                        && rt.activeConfigurationRequest !== undefined
                        && rt.activeConfigurationRequest.requestId
                            !== update.requestId
                    )) {
                        setSidebarFocused(rt, false);
                    }
                    finishThoughtPhase(rt);
                    rt.phaseSince = undefined;
                    rt.activity = update.request.type === "tool_approval"
                        ? "waiting for approval"
                        : update.request.type === "configuration_required"
                        ? "waiting for configuration"
                        : "waiting for answer";
                } else {
                    rt.phaseSince = undefined;
                    rt.activity = "resuming";
                }
                const previousRequest = rt.pendingUiRequest;
                rt.pendingUiRequest = applyTuiUiRequestUpdate(
                    rt.pendingUiRequest,
                    rt.queuedUiRequests,
                    update,
                );
                if (
                    previousRequest === undefined
                    && rt.pendingUiRequest !== undefined
                ) {
                    closeTransientOverlaysForUiRequest(rt);
                }
                if (rt.pendingUiRequest !== previousRequest) {
                    syncConfigurationRequiredRequest(rt, 
                        rt.pendingUiRequest,
                        rt.client,
                    );
                    renderState(rt);
                    if (
                        update.type === "ui_request_closed"
                        && rt.pendingUiRequest === undefined
                        && rt.followTranscriptAfterUiRequest
                        && rt.state.lateSubagentUpdates === undefined
                    ) {
                        clearTranscriptAnchorPadding(rt);
                        rt.transcript.scrollTo(rt.transcript.scrollHeight);
                        rt.followTranscriptAfterUiRequest = false;
                        renderJumpToBottom(rt);
                    }
                    focusActiveSurface(rt);
                }
                continue;
            }
            if (isTimelineReplyUpdate(update)) {
                if (rt.timelinePicker !== undefined) {
                    applyTimelineTransition(rt, 
                        applyTuiTimelineReply(
                            rt.timelinePicker,
                            update,
                            randomUUID,
                        ),
                    );
                }
                continue;
            }
            if (
                update.type === "model_settings"
                || update.type === "model_settings_rejected"
            ) {
                const poolChange = rt.pendingPoolChanges.get(update.requestId);
                rt.pendingPoolChanges.delete(update.requestId);
                if (
                    poolChange !== undefined
                    && update.type === "model_settings"
                ) {
                    rt.poolChangeUndo = poolChange;
                }
                const pendingUndo = rt.pendingPoolUndos.get(update.requestId);
                rt.pendingPoolUndos.delete(update.requestId);
                if (
                    pendingUndo?.completesOnSettings === true
                    && update.type === "model_settings"
                ) {
                    rt.poolChangeUndo = undefined;
                    showStatusNotice(rt, "favorites change undone");
                } else if (
                    pendingUndo !== undefined
                    && update.type === "model_settings_rejected"
                ) {
                    rt.poolChangeUndo = pendingUndo.undo;
                    if (rt.settingsPicker?.kind === "model") {
                        rt.settingsPicker = {
                            ...rt.settingsPicker,
                            canUndoPoolChange: true,
                        };
                    }
                    rt.state = appendTuiError(
                        rt.state,
                        rejectionNotice("undo that favorites change", update.reason),
                    );
                }
                settleExtensionModelSettings(rt, update, rt.client);
                const change = rt.requestedModelChanges.get(
                    update.requestId,
                );
                if (change?.target === rt.client) {
                    rt.requestedModelChanges.delete(update.requestId);
                }
                if (
                    change?.target === rt.client
                    && update.type === "model_settings"
                    && update.updatedDefaults === true
                ) {
                    rt.state = appendTuiNotice(
                        rt.state,
                        defaultModelChangeNotice(
                            change.patch,
                            update.settings,
                        ),
                        "soft",
                    );
                } else if (
                    change?.target === rt.client
                    && update.type === "model_settings_rejected"
                ) {
                    rt.state = appendTuiError(
                        rt.state,
                        rejectionNotice(change.subject, update.reason),
                    );
                }
                if (rt.onboardingPromptRequest === update.requestId) {
                    // A prompt typed before the provider existed. It runs now
                    // that its model is live; a rejection leaves it in the
                    // composer for the user to send or edit.
                    rt.onboardingPromptRequest = undefined;
                    rt.onboardingPromptWaiting = false;
                    if (update.type === "model_settings") {
                        submitPrompt(rt, undefined, undefined, undefined, capturePromptOrigin(rt, mainComposerContext(rt), source));
                    }
                }
            }
            if (update.type === "pool_admission_result") {
                hideVerificationConsole(rt, update.requestId);
            }
            dropSettledVerificationConsole(rt);
            observeActivity(rt, update);
            if (
                update.type === "pool_admission_result"
                && retryPoolAdmission(rt, update.requestId, update.verdict)
            ) {
                renderState(rt);
                continue;
            }
            if (update.type === "skill_catalog") {
                receiveSkillCatalog(rt, update);
                continue;
            }
            if (
                update.type === "skill_invocation_accepted"
                || update.type === "skill_invocation_rejected"
            ) {
                receiveSkillInvocation(rt, update);
                continue;
            }
            if (update.type === "history" && rt.reconnectHistoryPending) {
                rt.reconnectHistoryPending = false;
                rt.state = { ...rt.state, entries: [] };
            }
            if ((update.type === "user_prompt"
                || (update.type === "prompt_queue" && update.queue.prompts.length > 0))
                && rt.state.lateSubagentUpdates !== undefined) {
                resumeLateSubagentFollow(rt);
            }
            holdLateSubagentViewport(rt, update);
            if (rt.state.sessionId !== source.agentId) {
                rt.state = { ...rt.state, sessionId: source.agentId };
            }
            rt.state = applyAgentUpdate(rt.state, update);
            if (isSettingsRetryTrigger(rt, update)) {
                retryMissingAgentSettings(rt, source, rt.state);
            }
            if (
                update.type === "compaction"
                && update.phase === "finished"
                && update.outcome !== "busy"
                && update.stoppedWithTurn !== true
            ) {
                rt.abortRequested = false;
            }
            // A failure with a kind already ends in a Fix line.
            if (
                update.type === "turn_finished"
                && update.outcome === "error"
                && update.modelFailure === undefined
            ) {
                rt.state = noticeRepeatedModelFailure(rt, rt.state);
            }
            if (update.type === "agent_catalog") {
                rt.agentCatalog = {
                    selected: update.selected,
                    agents: update.agents,
                    notices: update.notices,
                };
                rt.pendingAgentCatalogs.get(update.requestId)?.(rt.agentCatalog);
                rt.pendingAgentCatalogs.delete(update.requestId);
            }
            if (update.type === "agent_selected" && rt.agentCatalog !== undefined) {
                rt.agentCatalog = { ...rt.agentCatalog, selected: update.name };
            }
            if (
                source === rt.client
                && (update.type === "agent_selected"
                    || update.type === "turn_finished")
            ) {
                requestSkillCommands(rt);
            }
            if (
                update.type === "pool_admission_result"
                && poolVerifySweepResult(rt, update.requestId, update.verdict)
            ) {
                renderState(rt);
                continue;
            }
            if (
                update.type === "pool_admission_result"
                && settleWizardVerification(rt, update)
            ) {
                renderState(rt);
                continue;
            }
            if (update.type === "pool_admission_result") {
                const pendingUndo = rt.pendingPoolUndos.get(update.requestId);
                if (
                    pendingUndo !== undefined
                    && update.verdict === "added"
                    && pendingUndo.undo.poolName !== undefined
                ) {
                    rt.pendingPoolUndos.delete(update.requestId);
                    const nameRequestId = randomUUID();
                    rt.pendingPoolUndos.set(nameRequestId, {
                        undo: pendingUndo.undo,
                        completesOnSettings: true,
                    });
                    sendCommand(rt, {
                        type: "pool_name",
                        requestId: nameRequestId,
                        provider: update.provider,
                        model: update.model,
                        name: pendingUndo.undo.poolName,
                    });
                } else if (
                    pendingUndo !== undefined
                    && update.verdict !== "added"
                ) {
                    rt.pendingPoolUndos.delete(update.requestId);
                    rt.poolChangeUndo = pendingUndo.undo;
                    if (rt.settingsPicker?.kind === "model") {
                        rt.settingsPicker = {
                            ...rt.settingsPicker,
                            canUndoPoolChange: true,
                        };
                    }
                }
            }
            if (
                update.type === "pool_admission_result"
                && update.verdict !== "added"
                && rt.modelSwitcher?.pending?.favorite === true
                && rt.modelSwitcher.pending.key === modelSwitcherKey(update)
            ) {
                const label = rt.modelSwitcher.allRows.find((row) =>
                    modelSwitcherKey(row) === modelSwitcherKey(update))?.label
                    ?? update.model;
                refreshModelSwitcher(rt, `Couldn't add ${label} to favorites.`);
            }
            if (
                update.type === "pool_admission_result"
                && rt.pendingPoolName?.requestId === update.requestId
            ) {
                const pending = rt.pendingPoolName;
                rt.pendingPoolName = undefined;
                if (update.verdict === "added" && rt.namePrompt === undefined) {
                    openNamePrompt(rt, 
                        {
                            kind: "pool",
                            provider: pending.provider,
                            model: pending.model,
                        },
                        pending.label,
                        rt.settingsPicker?.kind === "model"
                            ? rt.settingsPicker
                            : undefined,
                    );
                }
            }
            if (
                update.type === "model_settings"
                && rt.state.modelSettings !== undefined
                && !rt.sidebar.isFocused()
            ) {
                notifyExtensionSettings(rt, rt.state.modelSettings);
            }
            if (update.type === "model_settings") {
                wizardTookModelSettings(rt, update.requestId);
            }
            if (
                update.type === "model_settings"
                || update.type === "model_settings_rejected"
            ) {
                wizardTookCatalogRefresh(rt, update.requestId);
            }
            if (update.type === "model_settings"
                || update.type === "session_model_settings_history") {
                refreshModelSwitcher(rt);
            }
            if (
                update.type === "model_settings"
                && rt.settingsPicker !== undefined
                && rt.settingsPicker.kind !== "extension"
            ) {
                const pickerSettings = modelSettingsForOpenPicker(rt, 
                    rt.state.modelSettings,
                );
                rt.settingsPicker = syncTuiModelPicker(
                    rt.settingsPicker,
                    {
                        ...(pickerSettings ?? {}),
                        actionOptions: modelPickerActionOptions(rt, 
                            pickerSettings,
                        ),
                    },
                );
                if (
                    rt.poolChangeUndo !== undefined
                    && rt.settingsPicker.kind === "model"
                ) {
                    rt.settingsPicker = {
                        ...rt.settingsPicker,
                        canUndoPoolChange: true,
                    };
                }
            }
            if (update.type === "model_settings_rejected"
                && (rt.catalogRefreshSweep?.requestId === update.requestId
                    || rt.catalogRefreshes.has(update.requestId))) {
                requestAgentSettings(rt, source);
            }
            if (
                (update.type === "model_settings"
                    || update.type === "model_settings_rejected")
                && catalogRefreshSweepResult(rt, 
                    update.requestId,
                    update.type === "model_settings",
                    update.type === "model_settings_rejected" ? update.reason : undefined,
                )
            ) {
            } else if (
                (update.type === "model_settings"
                    || update.type === "model_settings_rejected")
                && rt.catalogRefreshes.has(update.requestId)
            ) {
                const provider = rt.catalogRefreshes.get(update.requestId)!;
                rt.catalogRefreshes.delete(update.requestId);
                if (update.type === "model_settings_rejected") {
                    refreshProviderPicker(rt);
                    showModeToast(rt,
                        `Could not refresh ${provider}; its saved list stands.`,
                    );
                } else {
                    const count = (rt.state.modelSettings?.availableModels ?? [])
                        .filter((entry) => entry.provider === provider)
                        .length;
                    showModeToast(rt, `${provider}: ${count} models`);
                    refreshProviderPicker(rt);
                }
            }
            if (
                update.type === "model_settings"
                && rt.settingsPicker?.kind === "reviewer_settings"
            ) {
                rt.settingsPicker = withTuiPickerParent(
                    startTuiReviewerMenu(rt.state.modelSettings?.reviewerDefault),
                    rt.settingsPicker.parent,
                );
            }
            if (
                update.type === "model_settings"
                && rt.settingsPicker?.kind === "overrides_settings"
            ) {
                // The rows are the same eleven levers either way, so the
                // cursor stays on the one that was just changed.
                const repainted = startTuiOverridesMenu(
                    rt.state.modelSettings?.overrides,
                );
                rt.settingsPicker = withTuiPickerParent(
                    {
                        ...repainted,
                        selectedIndex: Math.min(
                            rt.settingsPicker.selectedIndex,
                            repainted.options.length - 1,
                        ),
                    },
                    rt.settingsPicker.parent,
                );
            }
            if (update.type === "permissions" && rt.preferencesList !== undefined) {
                rt.preferencesList = syncTuiPreferencesList(
                    rt.preferencesList,
                    rt.state.permissionInspection,
                );
            }
            if (update.type === "permissions") {
                rt.requestedPermissionChanges.delete(update.requestId);
                if (rt.dialStrip !== undefined && focusedAgentState(rt) === rt.state) {
                    rt.dialStrip = adoptReportedPermission(rt.dialStrip, update.mode);
                }
            }
            if (update.type === "permissions_rejected") {
                const subject = rt.requestedPermissionChanges.get(
                    update.requestId,
                );
                rt.requestedPermissionChanges.delete(update.requestId);
                if (subject !== undefined) {
                    rt.state = appendTuiError(
                        rt.state,
                        rejectionNotice(subject, update.reason),
                    );
                } else if (rt.preferencesList !== undefined) {
                    rt.state = appendTuiError(
                        rt.state,
                        update.reason === "unavailable"
                            ? "Removing permissions is unavailable on this host"
                            : "That permission could not be removed",
                    );
                }
            }
            if (update.type === "history") {
                const userPrompts = rt.state.knownUserPrompts ?? historyUserPrompts(update.entries);
                const unsent = update.unsentPrompts?.map((prompt) => ({
                    text: prompt.content,
                    ...(prompt.attachmentIds === undefined ? {} : { attachmentIds: prompt.attachmentIds }),
                    ...(prompt.forwarded === undefined ? {} : { forwarded: prompt.forwarded }),
                })) ?? [];
                const draft = mainComposerContext(rt);
                if (unsent.length > 0 && !draft.composer.hasRecoveredPrompts()) {
                    draft.composer.setRecoveredPrompts(unsent);
                    if (draft.composer.plainText.length === 0 && draft.pendingImages.length === 0) {
                        draft.composer.setComposerText(unsent[0]!.text);
                        draft.composer.onHistorySelection?.(unsent[0]!.attachmentIds ?? []);
                    }
                }
                draft.composer.loadSubmittedPrompts(userPrompts);
                const firstText = rt.state.historyWindow === undefined
                    ? userPrompts[0]?.text
                    : historyWindowFirstUserText(rt.state.historyWindow);
                if (firstText !== undefined) {
                    adoptFallbackSessionTitle(rt, firstText);
                }
                rt.pendingTranscriptReseed = true;
                rt.transcriptSeeded = true;
                for (const notice of rt.deferredKeymapNotices.splice(0)) {
                    rt.state = appendTuiNotice(rt.state, notice);
                }
                if (rt.pendingReconnectNotice !== undefined) {
                    rt.state = appendTuiNotice(rt.state, rt.pendingReconnectNotice);
                    rt.pendingReconnectNotice = undefined;
                }
                if (
                    rt.pendingBackNotice !== undefined
                    && update.entries.length > 0
                ) {
                    rt.state = appendTuiNotice(rt.state, rt.pendingBackNotice);
                    rt.pendingBackNotice = undefined;
                }
                if (rt.pendingSessionSwitchNotice !== undefined) {
                    rt.state = appendTuiNotice(
                        rt.state,
                        rt.pendingSessionSwitchNotice,
                    );
                    rt.pendingSessionSwitchNotice = undefined;
                }
            }
            if (update.type === "status" && update.state === "idle") {
                finishStreamingAssistant(rt);
                rt.abortRequested = false;
            }
            if (update.type === "user_prompt") {
                rt.abortRequested = false;
            }
            settleQueueRecall(rt, update, source);
            if (
                update.type === "turn_finished"
                || update.type === "agent_failed"
            ) {
                if (
                    update.type === "turn_finished"
                    && !hostOwnsPromptQueue(rt, rt.client)
                ) {
                    rt.state = beginNextQueuedTuiTurn(rt.state);
                }
                rt.abortRequested = false;
                finishStreamingAssistant(rt);
                if (update.type === "agent_failed") {
                    rt.agentFailedThisAttachment = true;
                    rt.pendingUiRequest = undefined;
                    rt.timelinePicker = undefined;
                    rt.settingsPicker = undefined;
                }
                if (rt.state.working) {
                    rt.workingSince = Date.now();
                    rt.phaseSince = rt.workingSince;
                    rt.quietSince = rt.workingSince;
                    rt.activity = "thinking";
                } else {
                    rt.workingSince = undefined;
                    rt.phaseSince = undefined;
                    rt.quietSince = undefined;
                    rt.activity = "ready";
                }
            }
            // Extension listeners read the state this update produced, and the
            // request below paints them along with it.
            emitExperimentalAgentEvent(rt, update);
            rt.renderCoalescer.request(update.type);

            if (update.type === "agent_failed") {
                failPendingSkillInvocations(rt);
                rejectPendingExtensionSettingsFor(rt, 
                    rt.client,
                    new Error(update.detail),
                );
                focusActiveSurface(rt);
                continue;
            }

            if (
                !rt.state.working
                && rt.pendingUiRequest === undefined
                && rt.timelinePicker === undefined
            ) {
                focusActiveSurface(rt);
            }
        }
    } catch (error) {
        finishRetainedQueueRecall(rt, source);
        if (generation === rt.clientGeneration) {
            const pending = rt.pendingExtensionReveal;
            if (pending !== undefined) {
                if (rt.sessionSwitchPending || (error instanceof Error
                    && (error.message === "Agent attachment is detached"
                        || error.message === "Agent attachment is released"))) {
                    cancelExtensionReveal(rt);
                } else {
                    failExtensionReveal(rt, pending, error);
                }
            }
            failPendingSkillInvocations(rt);
            rejectPendingExtensionSettingsFor(rt, rt.client, error);
            reportConnectionError(
                rt,
                (error instanceof DOMException && error.name === "TimeoutError")
                    || error instanceof HostConnectionClosedError
                    ? new Error("Lost the connection to the host.")
                    : error,
                true,
            );
        }
    }
}
