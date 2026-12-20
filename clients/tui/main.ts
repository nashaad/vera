import { TuiRightPaneState } from "./right-pane-state.ts";
import { clearRightPane, closeRightPanePicker, closeRightPaneTab, hideRightPane, openRightPanePicker, renderRightPaneTabs, resizeRightPanePicker, selectRightPaneTab, updateRightPaneChatTitle } from "./main/right-pane.ts";
import { scheduleRightPaneImageResize } from "./main/right-pane-image.ts";
import { listProvidersThroughHost, loginProviderThroughHost, saveKnownProviderKeyThroughHost, saveProviderThroughHost, selectProviderModelThroughHost } from "../../src/host/provider-sign-in-client.ts";
import { openUrl } from "../../src/url-opener.ts";
import type { SaveProviderInput } from "../../src/providers/save-provider.ts";
import type { ProviderSignInStatus } from "../../src/providers/provider-sign-in.ts";
import { cutStopWaitThroughHost, type CutStopWaitOutcome } from "../../src/host/stop-wait-cut-client.ts";
import {
    requestStopWaitWrapUp,
    type RequestStopWaitWrapUpOutcome,
} from "../../src/host/stop-wait-wrap-up-client.ts";
import { hostRequester } from "../../src/host/requester.ts";
import { installVoiceModelThroughHost, transcribeVoiceThroughHost, voiceModelsThroughHost } from "../../extensions/voice/client.ts";
import { forgetProviderThroughHost } from "../../src/host/provider-forget-client.ts";
import { setProviderEnabledThroughHost, type ProviderEnabledOutcome } from "../../src/host/provider-set-enabled-client.ts";
import { operateModelsThroughHost } from "../../src/host/model-operation-client.ts";
import type { HostModelCatalogSettings } from "../../src/host/model-catalog-settings.ts";
import type { ModelOperation, ModelOperationResult, ModelOperationStep } from "../../src/model/model-operations.ts";
import { BoxRenderable, CliRenderEvents, decodePasteBytes, MarkdownRenderable, ScrollBoxRenderable, stripAnsiSequences, TextRenderable, createCliRenderer, KeyEvent, type PasteEvent, RGBA, type CliRenderer, type Selection, type MouseEvent } from "@opentui/core";
import { randomUUID } from "node:crypto";

import { AsyncLocalStorage } from "node:async_hooks";
import { thisProcessBuildId } from "../../src/release/stamp.ts";
import { assertInstalledBuild, installedBuildId } from "./installed-build.ts";
import {
    launcherKeyFromEnv,
    RELAUNCH_LAUNCHER_ENV,
    takeRelaunchRecord,
    writeRelaunchRecord,
} from "../../src/release/relaunch.ts";
import { launcherRelaunch, type TuiRelaunchRequest } from "./restart-notice.ts";
import { installLiveProcess, postLiveProcess } from "../../src/live-process.ts";
import { readLastGoodConfig } from "./main/last-good-config.ts";
import { requestCustomizationSources } from "./main/customization-sources.ts";
import { openFileInEditor, veraConfigPath } from "../editor.ts";
import { tuiComposerOverlayInset } from "./appearance.ts";
import { jumpMenuLines } from "./jump.ts";
import type { OutriderDriver } from "./main/outrider-ops.ts";
import { registerTuiParsers } from "./parsers.ts";
import {
    createTuiFlightRecorder,
    type TuiFlightRecorder,
} from "./flight-recorder.ts";
import {
    installTerminalRestoreOnExit,
    markKittyKeyboardEnabled,
    markTerminalRestored,
    watchTerminalLoss,
} from "./terminal-restore.ts";

import { APP_PADDING_BOTTOM, APP_PADDING_TOP, DIALOG_BACKGROUND_Z_INDEX, DIALOG_CARD_Z_INDEX, DIALOG_SCRIM_Z_INDEX, TOAST_Z_INDEX, refreshDialogChrome, configureDialogHeaders, configureDialogSearch, registerDialogCard } from "./dialog-chrome.ts";

import { isToolApprovalUiRequestUpdate, isUserQuestionUiRequestUpdate } from "../../src/engine/protocol.ts";
import {
    effectiveContextWindow,
    type OverrideSettingsPatch,
    type ModelSettingsPatch,
    type ModelTurnSettings,
} from "../../src/engine/model-settings.ts";
import { isSessionOnlyEffort } from "../../src/model/effort-ladder.ts";
import type { ModelReasoningEffort, UserMessage } from "../../src/model/types.ts";
import type {
    ReasoningLevel,
    ReasoningLevelId,
} from "../../src/model/catalog-shape.ts";
import { tipsEnabled as configuredTipsEnabled, type VeraExtensionConfig } from "../../src/config.ts";
import { loadOptionalSetupAwareVeraConfig as loadOptionalVeraConfig } from "../../src/config/effective.ts";
import {
    loadPoolFile,
    poolFileIssueNotices,
} from "../../src/model/pool-file-loader.ts";
import type {
    ModelAssignmentId,
    ModelAssignmentRow,
} from "../../src/config/model-assignments.ts";
import { bundledClientExtensions } from "../../src/extensions/bundled-client.ts";
import type {
    VeraClientOneshotRequest,
    VeraClientOneshotResult,
    VeraClientModelSettingsPatch,
    VeraClientModelSettingsUpdateResult,
    VeraClientPickerRequest,
    VeraClientPickerResult,
    VeraClientAgentCreateRequest,
    VeraClientAgentOpenRequest,
    VeraClientAgentMessageRequest,
    VeraExtensionDisposer,
} from "../../src/sdk/extensions.ts";
import type { VeraClientContextSnapshot } from "../../src/sdk/context.ts";
import {
    listExtensions,
    installExtension,
    removeExtension,
    setAnyExtensionEnabled,
} from "../../src/extensions/manager.ts";
import { renderExtensionInstallPreview, renderExtensionList, renderExtensionMutation } from "../../src/extensions/manager-command.ts";
import type {
    TuiTimelinePickerState,
    TuiTimelinePickerTransition,
} from "./timeline-picker.ts";
import { createAgentThroughHost, resumeAgentThroughHost } from
    "../../src/host/agent-start-client.ts";
import {
    closeAgentThroughHost,
    TRASHING_REFUSAL,
    type CloseAgentResult,
} from "../../src/host/agent-close-client.ts";
import { listSessionsForExtension } from "./session-listing-projection.ts";
import type { VeraClientSessionListRequest } from "../../src/sdk/extensions.ts";
import {
    listAgentPageThroughHost,
    listAgentsThroughHost,
    type ListAgentsOptions,
    type ListedAgentsPage,
} from "../../src/host/agent-list-client.ts";
import {
    trashSessionThroughHost,
    type TrashSessionResult,
} from "../../src/host/session-trash-client.ts";
import {
    renameSessionThroughHost,
    type RenameSessionResult,
} from "../../src/host/session-rename-client.ts";
import { importSessionThroughHost, listImportableSessionsThroughHost } from "../../src/host/session-import-client.ts";
import { listExtensionCommandsThroughHost } from "../../src/host/extension-command-list-client.ts";
import type { ImportableSessionListing } from "../../src/host/session-import-service.ts";
import type { SessionImportOutcome } from "../../src/host/session-import-service.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import { HOST_CAPABILITY_HARNESS_MESSAGES } from "../../src/host/capabilities.ts";
import { HistoryPageRequestError } from "../../src/host/attached-client.ts";
import {
    findOrStartResidentHost,
    worktreeRuntimeNotice,
    type FindOrStartHostOptions,
} from "../host/launch.ts";
import { createTuiApprovalView } from "./approval.ts";
import {
    createTuiQuestionView,
} from "./question.ts";
import { createTuiSidebar } from "./sidebar.ts";
import { createTuiExperimentalHost } from "./experimental-tui-host.ts";
import { createTuiHostedAgentSurface } from "./hosted-agent-surface.ts";
import {
    createTuiClientExtensionAgentsAdapter,
} from "./client-extension-agents.ts";
import {
    createConfiguredTuiAgentClients,
    pairedHostSocket,
    refuseOtherHostBuild,
    refuseOtherRunningHostBuild,
} from "./configured-agent-client.ts";
import {
    configuredTuiClientExtensions,
    createTuiClientExtensionHostController,
    createTuiClientExtensionHostStarter,
    readTuiClientExtensionConfiguration,
} from "./client-extension-host.ts";
import { captureTuiExtensionComposeTarget, type TuiExtensionComposeTarget } from "./client-extension-compose.ts";
import { tuiContextStateForAgent } from "./client-extension-context.ts";
import {
    clientExtensionReloadFailed,
    clientExtensionReloadStarted,
    clientExtensionReloadSucceeded,
    reloadTuiClientExtensions,
} from "./client-extension-reload.ts";
import { TuiHostedPanePersistence } from "./hosted-pane-persistence.ts";
import { TuiHostedSidebarAgent } from "./hosted-sidebar-agent.ts";
import {
    hostRestartRecords,
    requireIdentifiedTuiAgentClient,
    type HostRestartRecords,
    type IdentifiedTuiAgentClient,
    type TuiAgentClient,
} from "./agent-client.ts";
import type {
    TuiSessionLeaveDisposition,
    TuiSessionLeaveResult,
} from "./session-lifecycle.ts";
export type { TuiAgentClient } from "./agent-client.ts";
import { renderTuiDiagnostics, type TuiBuildFacts, type TuiDiagnosticsSnapshot } from "./diagnostics.ts";
import { idleProviderHealth, type HealthRung } from "./provider-health.ts";
import { createTuiDiagnosticsDialogView } from "./diagnostics-dialog.ts";
import { type VeraDoctorReport } from "../process-doctor.ts";
import {
    defaultStashRoot,
    summarizeStash,
} from "../../src/store/preimage-stash.ts";
import {
    defaultModelFailureLedgerPath,
    modelFailureNudge,
    readModelFailures,
    summariseModelFailures,
} from "../../src/store/model-failures.ts";
import {
    defaultFailureReportDirectory,
    failureReportOneshotInput,
    failureReportMarkdown,
    writeFailureReport,
} from "../../src/store/failure-report.ts";
import {
    diagnoseProviders,
    renderProviderDoctor,
} from "../provider-doctor.ts";
import { copyTuiText } from "./clipboard.ts";
import { createTuiCommandPaletteView, handleTuiCommandPaletteScroll } from "./command-palette.ts";
import { createTuiModelSwitcherView, handleTuiModelSwitcherScroll } from "./model-switcher.ts";
import { createTuiHelpView, handleTuiHelpScroll, helpPageSearchable, pointedHelpRow } from "./help.ts";
import { createConfiguredBuiltinTuiCommandRegistry, registerExtensionTuiCommands, type TuiPaletteEntry } from "./commands.ts";
import { createTuiComposer, createTuiComposerPanel, TUI_COMPOSER_MIN_TEXT_ROWS } from "./composer.ts";
import {
    fitTuiAppearance,
    resolveTuiAppearance,
    tuiComposerContentIndent,
    type TuiAppearance,
} from "./appearance.ts";
import {
    renderTuiActivityAnimation,
    renderTuiSpokes,
} from "./activity-pulse.ts";
import { TuiBodyFocusController } from "./body-focus.ts";
import { createTuiPermissionsConfirmView } from "./permissions-confirm.ts";
import { createTuiSessionTrashConfirmView } from "./session-trash-confirm.ts";
import { createTuiAnimationsPreviewView } from "./animations-preview.ts";
import { createTuiProviderForgetConfirmView } from "./provider-forget-confirm.ts";
import { createTuiOverridesResetConfirmView } from "./overrides-reset-confirm.ts";
import { createTuiAdmissionDialogView } from "./admission-dialog.ts";
import { searchSessionsThroughHost } from "../../src/host/session-search-client.ts";
import { parseRawInputEvent, tuiInterruptAction } from "./interrupt.ts";
import { createTuiLinesView } from "./lines-view.ts";
import { wheelCursor } from "./list-window.ts";
import { workTabAction } from "./work-tab.ts";
import { isWorkerFreeClient } from "./jsonl-view-client.ts";
import { createHomeClient, isHomeClient } from "./home-client.ts";
import type { ExtensionCommandDescriptor } from "../../src/extensions/commands.ts";
import { refreshHomeRestarts } from "./main/home-restarts.ts";
import {
    readModelSettingsThroughHost,
    refreshCatalogThroughHost,
} from "../../src/host/model-settings-client.ts";
import { requestExtensionThroughHost } from "../../src/host/extension-request-client.ts";
import {
    readExtensionLoadFailuresThroughHost,
    type HostExtensionLoadFailure,
} from "../../src/host/extension-load-failures-client.ts";
import type { ClientExtensionHostRequest } from "../../src/extensions/client-registry.ts";
import {
    readPageServerUrlThroughHost,
    type PageServerUrlResult,
} from "../../src/page-server/host-client.ts";
import type { SubscriptionLimits } from "../../src/providers/subscription-limits.ts";
import { readPageServerSubscriptionLimits, SubscriptionLimitsPoller } from "./subscription-limits.ts";
import { createHomeState, createTuiHomeView } from "./home-screen.ts";
import { collectTuiConfigWarning, createTuiConfigWarning, type TuiConfigWarning } from "./config-warning.ts";
import { createTuiOnboardingView } from "./onboarding-screen.ts";
import { wizardFieldIsOpen } from "./onboarding-wizard.ts";
import { createTuiResumeOverlayView } from "./resume-overlay.ts";
import { openSelected, searchSelectionOf, searchSelections, updateSearchOverlayText } from "./search-overlay.ts";
import { parseTerminalFocusEvent, FOCUS_REPORTING_OFF, FOCUS_REPORTING_ON } from "./attention-notice.ts";
import type {
    SessionSearchQuery,
    SessionSearchResults,
} from "../../src/store/session-search.ts";
import { isTranscriptSelection, selectionSpeaker } from "./selection.ts";
import { createClickCounter, expandClick } from "./multi-click.ts";
import { renderTuiQuote, tuiQuoteMarker } from "./quote.ts";
import {
    needsYouChipColumns,
    renderTuiCompactionHint,
    renderTuiIdleHint,
    tuiPlaceRowModeLine,
    renderTuiFileViewStatusRows,
    renderTuiStatusDetailsRows,
    renderTuiStatusSegments,
    tuiStatusSnapshot,
    statusToneColor,
    type TuiStatusChunk,
} from "./status.ts";
import { watchWorkspaceBranch } from "./workspace-branch.ts";
import { createTuiSettingsPickerView, handleTuiSettingsPickerKey, handleTuiSettingsPickerScroll, switchedModelTab, moveTuiSettingsPickerPointer, sessionPickerLists, type TuiSettingsPickerState, createTuiProviderFormView } from "./settings-picker.ts";
import { createTuiRequestOptionsEditorView } from "./request-options-editor.ts";
import { createTuiSecretPromptView } from "./secret-prompt.ts";
import { createTuiNamePromptView } from "./name-prompt.ts";
import { tuiKeyChordLabel, tuiKeyHint } from "./keymap.ts";

import { modelBrowseScope, modelBrowseSort } from "./model-browse.ts";
import {
    AUTO_MODE_ANIMATION_DURATION_MS,
    paintDialHud,
} from "./dial-paint.ts";
import {
    recordTuiTipShown,
    selectTuiTip,
    TUI_TIPS,
    type TuiTip,
    type TuiTipContext,
} from "./tips.ts";
import { beginTuiTipLaunch } from "./tips-store.ts";
import { createRenderCoalescer } from "./render-coalescer.ts";
import { RENDERER_MAX_FPS } from "./frame-budget.ts";
import {
    createAuthStorage,
    unreadableAuthStoragePath,
    type AuthStorage,
} from "../../src/providers/auth-storage.ts";
import { configuredProviders, findConfiguredProvider } from "../../src/providers/registry.ts";
import { createTuiPreferencesListView, handleTuiPreferencesListScroll } from "./preferences-list.ts";
import { createFooterEditorView } from "./footer-editor-view.ts";
import { footerRowCount } from "./footer-layout.ts";
import { createTuiStandingNudgesView, handleTuiStandingNudgesPaste, handleTuiStandingNudgesScroll } from "./standing-nudges.ts";
import { createTuiExtensionsListView } from "./extensions-list.ts";
import { HostUnresponsiveError, type HostLockfile, type VerifiedHostLock } from "../../src/host/lockfile.ts";
import { veraProfileDirectory } from "../../src/profile-paths.ts";
import {
    loadStandingNudges,
    type StandingNudge,
} from "../../src/standing-nudges.ts";
import {
    renderResumeHint,
    resolveResumeTarget,
    resolveContinueTarget,
    type TuiStartTarget,
} from "./session-target.ts";
export type {
    AttachTuiTarget,
    CreateTuiTarget,
    ResumeTuiTarget,
    TuiStartTarget,
} from "./session-target.ts";
import { createTuiTimelinePickerView } from "./timeline-picker.ts";
import { TUI_HUD, TUI_MUTED, TUI_PANEL, TUI_TEXT, applyTuiTheme, appendTuiExtensionBlock, appendTuiError, appendTuiNotice, createTuiState, setTuiWorkspaceRoot, transcriptMessageId, type TuiState, type TuiTranscriptEntry } from "./state.ts";
import { EMPTY_THREAD_FACTS, threadFactEntries } from "../shared/thread-facts.ts";
import { transcriptEntryHasId } from "./transcript-entry-id.ts";
import { tuiRecessColor } from "./theme.ts";
import { reloadTuiThemeCatalog, resolveTuiTheme } from "./theme-catalog.ts";
import { tuiThemeProperties } from "./theme-bindings.ts";
import { EMPTY_TURN_METER } from "./turn-meter.ts";
import { createDragShield } from "./drag-shield.ts";
import { loadTuiActivityAnimationPreference, loadTuiAnimationLevelPreference, loadTuiLiveReasoningRowsPreference, loadTuiActivityAnimationIntervalPreference, loadTuiActivityAnimationWidthPreference, loadTuiAssistantMarkerPreference, loadTuiFooterLayout, loadTuiSidebarWidth, saveTuiSidebarWidth, loadTuiKeybindingOverlay, loadTuiPinnedSessionIds, loadTuiRecentSessionId, loadTuiThemePreference, loadTuiWorkspaceSidebarWidth, saveTuiRecentSessionId, saveTuiWorkspaceSidebarWidth } from "./theme-preference.ts";
import { createTuiKeysCardView } from "./keys-card.ts";
import { createTuiDiff, repaintTuiDiff } from "./diff.ts";
import { createTuiUserEntry, repaintTuiUserEntry } from "./user-entry.ts";
import { updateTuiToolHeader, updateTuiToolRow } from "./tool-row.ts";
import { type ExtensionInvocation, type PoolChangeUndo, type TuiAgentCatalog, type TuiRuntime } from "./main/runtime.ts";
import { applyTerminalTitle, fallbackSessionTitle, adoptFallbackSessionTitle, refreshTerminalTitle, toggleMainHeader, toggleSidebarHeader, readStandingNudgeRules, adoptStandingNudgesState, isSearchLanding, markSearchLanding, clearSearchLanding, refreshKeymap, coreHelpCommands, registeredPaletteEntries, workerFreeAction, createMarkdownStyle, clearSidebarEntryNodes, closeSidebarPane, composerSlotHeight, setSurfaceBottomInsets, setComposerMargin, positionCommandSuggestions, resizeComposer } from "./main/chrome.ts";
import { closeRetainedQueueRecalls, finishRetainedQueueRecall, isRetainingQueueRecall, recallNewestQueuedPrompt, settleQueueRecall } from "./main/queue-recall.ts";
import { openExtensionAgent, focusedAgentClient, isCurrentExtensionComposeTarget, focusedAgentState, modelSettingsForAgent, modelSettingsForOpenPicker, dialPool, committedDialPair, openDials, openAgentPicker, describeAgentRow, selectAgent, requestAgentCatalog, stopAutoModeAnimation, startAutoModeAnimation, closeDials, closeTransientOverlaysForUiRequest, commitDials, setSidebarFocused, focusedUiRequest, focusedAbortRequested, focusedAgentCanAbort, abortFocusedAgent, releaseFocusedQueuedPrompts, hostOwnsPromptQueue, visibleMentions } from "./main/agents-dials.ts";
import { hostedAgentAddressing, sidebarTranscriptWidth, mainTranscriptWidth, rememberOpenPaneGroup, forgetPersistedAgentPane, createTuiEntryNode, renderSidebarAgent, repaintSidebarForTheme, handleSidebarAgentUpdate, sidebarTheme } from "./main/sidebar-pane.ts";
import { applyTranscriptScroll, handleKeypress } from "./main/keypress.ts";
import { guardInput } from "./main/input-guard.ts";
import { pressKey, rowPointer, requestAgentSettings, retryMissingAgentSettings, isSettingsRetryTrigger, requestSessionSettings, restorePersistedAgentPane, diagnosticsSnapshot, renderDiagnostics, abortProviderHealthCheck, paintDiagnosticsDialog, startProviderHealthCheck, noticeRepeatedModelFailure, writeFailureReportFile } from "./main/diagnostics-ops.ts";
import { submitPrompt } from "./main/submit-prompt.ts";
import { activeComposerContext, disposeComposerContexts, forEachSideComposerContext, initializeComposerContexts, mainComposerContext, markComposerContextChanged, withComposerContext } from "./main/composer-context.ts";
import { leaveJsonlCommandMode, refuseJsonlCommand, availableCommandSuggestions, availableCommandCompletion, routeVisibleAgentPrompt, attachImagesToSidebar, offerMessageToExtensions, attachPastedImage, attachPastedImages, releaseDroppedImage } from "./main/prompt-routing.ts";
import { receiveAgentUpdates } from "./main/agent-updates.ts";
import { applyPendingHistoryScroll, hasEarlierHistory, loadEarlierHistory, maybeRequestEarlierHistory } from "./main/history-paging.ts";
import { createHistoryPaging } from "./history-paging-state.ts";
import { jumpSidebarToBottom } from "./main/sidebar-transcript.ts";
import { invocationIsStale, threadHasEarlierForInvocation, threadLoadEarlierForInvocation } from "./main/extension-invocation.ts";
import { beginExtensionReveal, cancelExtensionReveal, failExtensionReveal, finishExtensionReveal } from "./main/extension-reveal.ts";
import { sendCommand, requestExtensionModelSettingsUpdate, settleExtensionModelSettings, rejectPendingExtensionSettingsFor, notifyExtensionSettings, requireSidebarOwner, resolvePooledModel, requestExtensionOneshot, requestExtensionPicker, loadExtensionCommands, supportsSkillCommands, requestSkillCommands, receiveSkillCatalog, receiveSkillInvocation, failPendingSkillInvocations } from "./main/extension-bridge.ts";
import { activeOverlayFocus, focusActiveSurface, activeFlightSurface, applyTimelineTransition, withSessionSwitchDeadline, recordSessionSwitchOutcome, discardSwitchTarget, leaveSwitchSource, stopClientForShutdown, discardCreatedSwitchTarget, beginFork, beginHostReconnect, settleLostHost, reportConnectionError } from "./main/focus-switch.ts";
import { tipContext, tipPool, takeTip, transcriptEntryText, transcriptEstimatedRows, invalidateMeasuredEntryRows, measureTranscriptEntryNode, measureMaterializedTranscriptEntries, transcriptEntryRows, estimateTranscriptEntryRows, estimatedTranscriptRows, updateTranscriptEntryNode, createTranscriptEntryNode, destroyTranscriptEntryNode, transcriptWindowChildIndex, addTranscriptEntryNode, updateTranscriptSpacers, topmostVisibleTranscriptEntry, applyTranscriptScrollAnchor, captureTranscriptScrollAnchor, clearTranscriptAnchorPadding, transcriptFollowsBottom, trimTranscriptWindow, renderTranscriptEntries, materializeEarlierTranscriptEntries, materializeLaterTranscriptEntries, nodeTranscriptRows, evictTranscriptEntries, maybeEvictTranscriptEntries, setTranscriptWindow, snapTranscriptWindowToTail, setTranscriptWindowAround, shiftTranscriptEntrySlots, settleTranscriptScrollState, maybeMaterializeEarlierTranscriptEntries, maybeMaterializeLaterTranscriptEntries, maybeSnapTranscriptWindowToTail } from "./main/transcript-nodes.ts";
import { renderState, showSearchTarget, drawWorkspaceSidebar, refreshTimedSurfaces, anyOverlayOpen, reseedTranscriptNodes, clearTranscriptNodes } from "./main/render-state.ts";
import { openReviewerMenu, openReviewerPicker, openModelPicker, modelRequestOptionsFacts, modelPickerActionOptions, isModelShortlisted, refreshableProvidersOf, catalogSizeOf, currentModelAssignmentRows, openModelAssignmentPicker, bindModelAssignmentFromPicker, configureDisplayPath, configureFiles, openConfigurePicker, openConfigureEditor, modelLevelFacts, currentModelLevels, openReasoningPicker, openPermissionsPicker, openThemePicker, openPreferencesList, openStandingNudges, providerHasCredential, openProviderEditForm, openProviderPicker, connectProvider, homeNeedsProvider, onboardingInput } from "./main/model-pickers.ts";
import { requestExtensionSecret, forgetProvider, forgetProviderCredential, defaultLoginProvider, openProviderEndpointForm, openRequestOptionsEditor, applyRequestOptionsEditorTransition, applyProviderFormTransition, applySecretPromptTransition, applySessionRenamePromptTransition, performSessionRename, refreshSessionPicker, openSettingsMenu, openSettingsDestination, openConfigurationRequiredRequest, activateConfigurationRequiredRequest, respondToConfigurationRequired, openNextConfigurationRequiredRequest, finishConfigurationPicker, syncConfigurationRequiredRequest } from "./main/provider-forms.ts";
import { openSettingsMenuTarget, runPaletteAction, runStandalonePaletteAction, runBack, jumpMenuContentWidth, closeJumpMenu, renderJumpMenu, runJumpTo } from "./main/palette-jump.ts";
import { openJumpMenuOverlay, openWorkTab, toggleWorkspaceSidebar, openWorkspaceSidebar, cycleLiveSession, refreshWorkspaceSidebarRoster, applyWorkspaceRail, resizeWorkspaceRailAt, closeWorkspaceSidebar, openResumePicker, closeWorkSurfaces, runWorkTabAction, runSearchOverlayAction, beginSearch, openNamePrompt, openSearchOverlay, openCommandPalette, openHelp } from "./main/workspace-ops.ts";
import { applyOverrideCaution, applyOverridesReset, applySettingsPickerTransition, closeSettingsPickerSurface } from "./main/settings-picker-transition.ts";
import { closeOnboardingWizard, openOnboardingWizard, renderOnboardingWizard, runOnboardingWizardAction, settleWizardVerification, updateWizardSession, wizardTookModelSettings } from "./main/onboarding-wizard-ops.ts";
import { switchToClient, destinationIsLive, openSwitchDestination, requestCloseSession, requestFocusedPaneClose, beginParkToJsonl, runHomeAction, returnToHome, refreshHomeSessions, resumeJsonlView, beginCreateSession, requestCreateSession, beginSessionResume, currentDraft, beginSessionTrash, performSessionTrash, requestModelSettingsChange, formatContextLimit, retryPoolAdmission } from "./main/session-ops.ts";
import { requestCatalogRefresh, requestPoolAdmission, dialogAdmission, keptModels, openCatalogRefreshScopePicker, startCatalogRefreshSweep, advanceCatalogRefreshSweep, catalogRefreshSweepResult, catalogRefreshSummary, openPoolVerifyScopePicker, startPoolVerifySweep, advancePoolVerifySweep, poolVerifySweepResult, verifyModelInPicker, closeAdmissionDialog, requestPermissionsChange, applySelectedTheme, scheduleThemePreview } from "./main/pool-admission.ts";
import { pooledModelNames, activeCompletion, renderCommandSuggestions, activeComposeSuggester, overlaysClearOfSuggestions, finishStreamingAssistant, copyTranscriptSelection, announceCopy } from "./main/suggestions.ts";
import { showStatusNotice, showModeToast, hideModeToast, stopModeToastTimers, modeToastTakesEscape, layoutModeToastBand, MODE_TOAST_FILL_ROLE, showVerificationConsole, verificationConsoleRows, hideVerificationConsole, dropSettledVerificationConsole, liveVerificationConsole, renderJumpToBottom, trackTranscriptScroll, renderSidebarJump, renderPendingQuote, renderHeldAddress, paneHeaderText } from "./main/notices.ts";
import { renderStatus } from "./main/render-status.ts";
import { startStatusTimer } from "./main/animation-level.ts";
import { setTerminalFocused, streamRenderIntervalMs } from "./main/terminal-focus.ts";
import { handleSidebarFileTarget, watchSessionShow } from "./main/show-target.ts";
import { startUpdateChecks, stopUpdateChecks } from "./main/update-ops.ts";
import type { TuiUpdateDependencies } from "./update-state.ts";
import { installedTuiUpdates } from "./update-dependencies.ts";
import { watchBackgroundAgents, watchWorkIndex, watchSessionTitle, watchStopWait, applyWorkIndexSnapshot, writeTerminal, applyBackgroundAgents, observeActivity, finishThoughtPhase, elapsedWorkingTime, activityFrame, emitExperimentalAgentEvent } from "./main/watchers.ts";
export { watchBackgroundAgents, watchWorkIndex, watchSessionTitle, watchStopWait, applyWorkIndexSnapshot, writeTerminal, applyBackgroundAgents, observeActivity, finishThoughtPhase, elapsedWorkingTime, activityFrame, emitExperimentalAgentEvent };
export { renderStatus };
export { showStatusNotice, showModeToast, hideModeToast, modeToastTakesEscape, layoutModeToastBand, showVerificationConsole, verificationConsoleRows, hideVerificationConsole, dropSettledVerificationConsole, liveVerificationConsole, renderJumpToBottom, renderSidebarJump, renderPendingQuote, renderHeldAddress, paneHeaderText };
export { pooledModelNames, activeCompletion, renderCommandSuggestions, activeComposeSuggester, overlaysClearOfSuggestions, finishStreamingAssistant, copyTranscriptSelection, announceCopy };
export { requestCatalogRefresh, requestPoolAdmission, dialogAdmission, keptModels, openCatalogRefreshScopePicker, startCatalogRefreshSweep, advanceCatalogRefreshSweep, catalogRefreshSweepResult, catalogRefreshSummary, openPoolVerifyScopePicker, startPoolVerifySweep, advancePoolVerifySweep, poolVerifySweepResult, verifyModelInPicker, closeAdmissionDialog, requestPermissionsChange, applySelectedTheme, scheduleThemePreview };
export { closeOnboardingWizard, openOnboardingWizard, renderOnboardingWizard, runOnboardingWizardAction, settleWizardVerification, updateWizardSession, wizardTookModelSettings };
export { switchToClient, destinationIsLive, openSwitchDestination, requestCloseSession, requestFocusedPaneClose, beginParkToJsonl, runHomeAction, returnToHome, refreshHomeSessions, resumeJsonlView, beginCreateSession, requestCreateSession, beginSessionResume, currentDraft, beginSessionTrash, performSessionTrash, requestModelSettingsChange, formatContextLimit, retryPoolAdmission };
export { applyOverrideCaution, applyOverridesReset, applySettingsPickerTransition, closeSettingsPickerSurface };
export { openJumpMenuOverlay, openWorkTab, toggleWorkspaceSidebar, openWorkspaceSidebar, cycleLiveSession, refreshWorkspaceSidebarRoster, applyWorkspaceRail, resizeWorkspaceRailAt, closeWorkspaceSidebar, openResumePicker, closeWorkSurfaces, runWorkTabAction, runSearchOverlayAction, beginSearch, openNamePrompt, openSearchOverlay, openCommandPalette, openHelp };
export { openSettingsMenuTarget, runPaletteAction, runStandalonePaletteAction, runBack, jumpMenuContentWidth, closeJumpMenu, renderJumpMenu, runJumpTo };
export { forgetProvider, forgetProviderCredential, defaultLoginProvider, openProviderEndpointForm, openRequestOptionsEditor, applyRequestOptionsEditorTransition, applyProviderFormTransition, applySecretPromptTransition, applySessionRenamePromptTransition, performSessionRename, refreshSessionPicker, openSettingsMenu, openSettingsDestination, openConfigurationRequiredRequest, activateConfigurationRequiredRequest, respondToConfigurationRequired, openNextConfigurationRequiredRequest, finishConfigurationPicker, syncConfigurationRequiredRequest };
export { openReviewerMenu, openReviewerPicker, openModelPicker, modelRequestOptionsFacts, modelPickerActionOptions, isModelShortlisted, refreshableProvidersOf, catalogSizeOf, currentModelAssignmentRows, openModelAssignmentPicker, bindModelAssignmentFromPicker, configureDisplayPath, configureFiles, openConfigurePicker, openConfigureEditor, modelLevelFacts, currentModelLevels, openReasoningPicker, openPermissionsPicker, openThemePicker, openPreferencesList, openStandingNudges, providerHasCredential, openProviderEditForm, openProviderPicker, connectProvider, homeNeedsProvider };
export { renderState, showSearchTarget, drawWorkspaceSidebar, refreshTimedSurfaces, anyOverlayOpen, reseedTranscriptNodes, clearTranscriptNodes };
export { tipContext, tipPool, takeTip, transcriptEntryText, transcriptEstimatedRows, invalidateMeasuredEntryRows, measureTranscriptEntryNode, measureMaterializedTranscriptEntries, transcriptEntryRows, estimateTranscriptEntryRows, estimatedTranscriptRows, updateTranscriptEntryNode, createTranscriptEntryNode, destroyTranscriptEntryNode, transcriptWindowChildIndex, addTranscriptEntryNode, updateTranscriptSpacers, topmostVisibleTranscriptEntry, applyTranscriptScrollAnchor, captureTranscriptScrollAnchor, transcriptFollowsBottom, trimTranscriptWindow, renderTranscriptEntries, materializeEarlierTranscriptEntries, materializeLaterTranscriptEntries, nodeTranscriptRows, evictTranscriptEntries, maybeEvictTranscriptEntries, setTranscriptWindow, snapTranscriptWindowToTail, setTranscriptWindowAround, settleTranscriptScrollState, maybeMaterializeEarlierTranscriptEntries, maybeMaterializeLaterTranscriptEntries, maybeSnapTranscriptWindowToTail };
export { activeOverlayFocus, focusActiveSurface, activeFlightSurface, applyTimelineTransition, withSessionSwitchDeadline, recordSessionSwitchOutcome, discardSwitchTarget, leaveSwitchSource, stopClientForShutdown, discardCreatedSwitchTarget, beginFork, beginHostReconnect, settleLostHost, reportConnectionError };
export { sendCommand, requestExtensionModelSettingsUpdate, settleExtensionModelSettings, rejectPendingExtensionSettingsFor, notifyExtensionSettings, requireSidebarOwner, resolvePooledModel, requestExtensionOneshot, requestExtensionPicker, loadExtensionCommands, supportsSkillCommands, requestSkillCommands, receiveSkillCatalog, receiveSkillInvocation, failPendingSkillInvocations };
export { receiveAgentUpdates };
export { leaveJsonlCommandMode, refuseJsonlCommand, availableCommandSuggestions, availableCommandCompletion, routeVisibleAgentPrompt, attachImagesToSidebar, offerMessageToExtensions, attachPastedImage, attachPastedImages, releaseDroppedImage };
export { submitPrompt };
export { pressKey, rowPointer, requestAgentSettings, retryMissingAgentSettings, isSettingsRetryTrigger, requestSessionSettings, restorePersistedAgentPane, diagnosticsSnapshot, renderDiagnostics, abortProviderHealthCheck, paintDiagnosticsDialog, startProviderHealthCheck, noticeRepeatedModelFailure, writeFailureReportFile };
export { applyTranscriptScroll, handleKeypress };
export { hostedAgentAddressing, sidebarTranscriptWidth, mainTranscriptWidth, rememberOpenPaneGroup, forgetPersistedAgentPane, createTuiEntryNode, renderSidebarAgent, repaintSidebarForTheme, handleSidebarAgentUpdate, sidebarTheme };
export { openExtensionAgent, focusedAgentClient, isCurrentExtensionComposeTarget, focusedAgentState, modelSettingsForAgent, modelSettingsForOpenPicker, dialPool, committedDialPair, openDials, openAgentPicker, describeAgentRow, selectAgent, requestAgentCatalog, stopAutoModeAnimation, startAutoModeAnimation, closeDials, closeTransientOverlaysForUiRequest, commitDials, setSidebarFocused, focusedUiRequest, focusedAbortRequested, focusedAgentCanAbort, abortFocusedAgent, releaseFocusedQueuedPrompts, hostOwnsPromptQueue, visibleMentions };
export { applyTerminalTitle, fallbackSessionTitle, adoptFallbackSessionTitle, refreshTerminalTitle, toggleMainHeader, toggleSidebarHeader, readStandingNudgeRules, adoptStandingNudgesState, isSearchLanding, markSearchLanding, clearSearchLanding, refreshKeymap, coreHelpCommands, registeredPaletteEntries, workerFreeAction, createMarkdownStyle, clearSidebarEntryNodes, closeSidebarPane, composerSlotHeight, setSurfaceBottomInsets, setComposerMargin, positionCommandSuggestions, resizeComposer };

registerTuiParsers();

export const RESUME_VIEWED_PALETTE_ENTRY: TuiPaletteEntry = {
    name: "resume-this",
    label: "Resume this conversation",
    description: "start its worker and keep reading here",
    group: "Session",
    keyHint: "enter",
    action: { type: "resume_viewed_session" },
};

export const READY_HINT = "ready";
export const IDLE_KEYS_HINT = `${tuiKeyHint("open_palette")} · ${tuiKeyHint("dictate")} · ${keysCardHint()}`;

export function tuiDevInstancePrefix(): string {
    const marker = process.env.VERA_DEV_INSTANCE?.trim();
    return marker === undefined || marker.length === 0
        ? ""
        : `[DEV ${marker}]`;
}

export function reconnectBusyMessage(): string {
    return "Could not restart the host: other work is still using it. "
        + "This session is still connected. Choose Reconnect host again once that work finishes.";
}

// Shared by the conversation notice reportConnectionError appends and the
// disconnected-submit refusal in submit-prompt.ts.
export function disconnectedRecoveryHint(): string {
    return `Press ${tuiKeyChordLabel("restart_host")} to restart the host into this conversation,`
        + " or Ctrl+C to quit; Vera prints the command to resume this session."
        + " Or choose Reconnect host from Ctrl+P.";
}

/** Manual reconnect force-stops a wedge. It does not kill a busy answering host. */
export function confirmManualReconnectUpgrade(error: Error): boolean {
    return error instanceof HostUnresponsiveError;
}

export const WORKING_HINT = keysCardHint();

export function keysCardHint(): string {
    return `${tuiKeyChordLabel("open_model_prefix")} ${tuiKeyChordLabel("model_prefix_keys")} keys`;
}
export const STOPPING_HINT = "stopping…";
const CONNECTION_FAILURE_HINT_LIMIT = 44;

export const raisedModelFailureSignatures = new Set<string>();

export const FAILURE_REPORT_SUMMARY_TOKENS = 600;

export const FAILURE_REPORT_PROMPT =
    "You are reading a list of model failures recorded by a coding tool."
    + " Write a short plain summary for someone filing a bug report: what is"
    + " failing, how often, and what it looks like. State only what the list"
    + " shows.";

export function shortConnectionFailure(message: string): string {
    const line = message.split("\n")[0]?.trim() ?? "";
    return line.length > CONNECTION_FAILURE_HINT_LIMIT
        ? `${line.slice(0, CONNECTION_FAILURE_HINT_LIMIT - 1)}…`
        : line;
}
export const QUESTION_HINT = `question waiting · ${tuiKeyHint("interrupt")}`;
export const COPY_NOTICE_DURATION_MS = 1_500;
export const DIRECT_EXTENSION_COMMAND_TIMEOUT_MS = 2_000;
export const SYMMETRIC_WAVE_FRAME_INTERVAL_MS = 360;
export const SHIMMER_FRAME_INTERVAL_MS = 40;
export const DEFAULT_ACTIVITY_FRAME_INTERVAL_MS = 160;
export const SESSION_SWITCH_TIMEOUT_MS = 15_000;
export const POINTER_HOVER_DELAY_MS = 25;
export const DOUBLE_ESCAPE_REWIND_WINDOW_MS = 500;
export const SUGGESTIONS_RESERVED_ROWS = 12;

export function assistantFollowsTools(
    entries: readonly TuiTranscriptEntry[],
    index: number,
): boolean {
    if (entries[index]?.kind !== "assistant") return false;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        const kind = entries[cursor]?.kind;
        if (kind === "user" || kind === "assistant") return false;
        if (kind === "tool" || kind === "tool_header" || kind === "diff") {
            return true;
        }
    }
    return false;
}

export function truncateFooterLine(text: string, width: number): string {
    const characters = Array.from(text);
    const limit = Math.max(1, width);
    return characters.length <= limit
        ? text
        : `${characters.slice(0, limit - 1).join("").trimEnd()}…`;
}

export function displayModeLabel(label: string): string {
    return `${label.slice(0, 1).toUpperCase()}${label.slice(1)}`;
}

function tuiContextSnapshot(
    measurement: TuiState["context"],
    settings: TuiState["modelSettings"],
): VeraClientContextSnapshot {
    if (measurement === undefined) {
        return { availability: "unavailable" };
    }
    const capacity = effectiveContextWindow(
        settings?.contextWindow,
        settings?.contextLimit,
    );
    const model = settings?.model === undefined
        ? undefined
        : {
            model: settings.model,
            ...(settings.provider === undefined
                ? {}
                : { provider: settings.provider }),
            ...(capacity === undefined ? {} : { capacity }),
        };
    const projection = measurement.projection === undefined
        ? undefined
        : {
            estimatedTokens: measurement.projection.estimatedTokens,
            components: measurement.projection.components.map((component) => ({
                kind: component.kind,
                id: component.id,
                owner: component.owner,
                source: component.source,
                displayName: component.displayName,
                count: component.count,
                estimatedTokens: component.estimatedTokens,
                ...(component.parts === undefined
                    ? {}
                    : {
                        parts: component.parts.map((part) => ({
                            id: part.id,
                            displayName: part.displayName,
                            scope: part.scope,
                            bytes: part.bytes,
                            estimatedTokens: part.estimatedTokens,
                            ...(part.imported === true ? { imported: true } : {}),
                        })),
                    }),
            })),
        };
    return {
        availability: model !== undefined
                && capacity !== undefined
                && projection !== undefined
            ? "available"
            : "partial",
        ...(model === undefined ? {} : { model }),
        headline: {
            tokens: measurement.tokens,
            estimated: measurement.estimated,
        },
        ...(projection === undefined ? {} : { projection }),
        ...(measurement.compaction === undefined
            ? {}
            : { compaction: measurement.compaction }),
    };
}

export interface TuiReconnectOptions {
    readonly replaceExisting?: boolean;
    readonly confirmWedge?: boolean;
    readonly attachOnly?: boolean;
    readonly boot?: FindOrStartHostOptions["boot"];
}

export interface TuiDependencies {
    readonly client: TuiAgentClient;
    /** How Outrider is found and run. Supplied by a test that has no binary on the machine. */
    readonly outrider?: OutriderDriver;
    readonly appearance?: TuiAppearance;
    readonly copyText?: (text: string) => Promise<void>;
    readonly openConfigurationFile?: (path: string) => Promise<void>;
    readonly openConfigure?: () => Promise<void>;
    readonly listAgents?: () => Promise<readonly RegisteredAgentSummary[]>;
    readonly restartRecords?: HostRestartRecords;
    readonly requestExtension?: ClientExtensionHostRequest;
    readonly listProviders?: () => Promise<readonly ProviderSignInStatus[]>;
    readonly saveProvider?: (input: SaveProviderInput & { readonly custom: boolean }) => Promise<ProviderSignInStatus>;
    readonly saveProviderKey?: (provider: string, key: string) => Promise<void>;
    readonly selectProviderModel?: (provider: string, model: string, signal?: AbortSignal) => Promise<void>;
    readonly forgetProvider?: (provider: string, workspace?: string) => Promise<ModelTurnSettings | undefined>;
    readonly setProviderEnabled?: (provider: string, enabled: boolean, workspace?: string) => Promise<ProviderEnabledOutcome>;
    /** Ends one session's turn through the host. Used by the stop-now action. */
    readonly cutStopWait?: (sessionId?: string) => Promise<CutStopWaitOutcome>;
    readonly askStopWaitWrapUp?: (notes?: string) => Promise<RequestStopWaitWrapUpOutcome>;
    /** Set only under a relaunch-capable launcher; leaves the TUI for the launcher to restart. */
    readonly relaunchTui?: (request: TuiRelaunchRequest) => Promise<void>;
    readonly clientBuildId?: string;
    readonly installedBuildId?: () => string | undefined;
    /** Absent for a source checkout: the footer shows no notice and /update says there is nothing to update. */
    readonly updates?: TuiUpdateDependencies;
    readonly refuseOtherHostBuild?: () => Promise<void>;
    readonly operateModels?: (operation: ModelOperation, onResult: (result: ModelOperationResult) => void, workspace?: string, onStep?: (step: ModelOperationStep) => void) => Promise<ModelTurnSettings | undefined>;
    readonly readHostModelSettings?: (
        workspace: string,
        sessionId?: string,
    ) => Promise<HostModelCatalogSettings | undefined>;
    readonly refreshHostCatalog?: (
        provider: string,
        workspace: string,
    ) => Promise<ModelTurnSettings | undefined>;
    readonly listHostExtensionCommands?: () =>
        Promise<readonly ExtensionCommandDescriptor[]>;
    readonly homeHasSessions?: boolean;
    readonly listSessionPage?: (
        options: ListAgentsOptions,
    ) => Promise<ListedAgentsPage>;
    readonly createSession?: (workspace: string) => Promise<TuiAgentClient>;
    readonly createAgent?: (
        workspace: string,
        approvalMode?: string,
        lifetime?: "ephemeral" | "durable",
    ) => Promise<TuiAgentClient>;
    readonly branchAgent?: (
        agentId: string,
        approvalMode?: string,
        lifetime?: "ephemeral" | "durable",
        initialMessages?: readonly UserMessage[],
        hideInheritedMessages?: boolean,
        signal?: AbortSignal,
    ) => Promise<TuiAgentClient>;
    readonly syncAgentContext?: (
        agentId: string,
        signal?: AbortSignal,
    ) => Promise<{
        readonly outcome:
            | "synced"
            | "unchanged"
            | "busy"
            | "stale_cursor"
            | "not_found"
            | "failed";
        readonly turns: number;
    }>;
    readonly attachAgent?: (agentId: string) => Promise<TuiAgentClient>;
    readonly cloneSession?: (agentId: string) => Promise<TuiAgentClient>;
    readonly forkSession?: (
        agentId: string,
        boundaryId: string,
    ) => Promise<{ readonly client: TuiAgentClient; readonly prompt: UserMessage }>;
    readonly resumeSession?: (sessionPath: string) => Promise<TuiAgentClient>;
    readonly closeSession?: (agentId: string) => Promise<CloseAgentResult>;
    readonly searchSessions?: (
        query: SessionSearchQuery,
    ) => Promise<SessionSearchResults>;
    readonly voiceModels?: () => Promise<
        | { readonly ok: true; readonly models: readonly { readonly id: string; readonly installed: boolean }[] }
        | { readonly ok: false; readonly reason: string }
    >;
    readonly installVoiceModel?: (modelId: string, onProgress?: (percent: number) => void) => Promise<
        { readonly ok: true } | { readonly ok: false; readonly reason: string }
    >;
    readonly transcribeVoice?: (audio: Uint8Array) => Promise<
        | { readonly ok: true; readonly text: string }
        | { readonly ok: false; readonly reason: string }
    >;
    readonly reconnectSession?: (
        agentId: string,
        options?: TuiReconnectOptions,
    ) => Promise<TuiAgentClient>;
    readonly reconnectHome?: (options?: TuiReconnectOptions) => Promise<void>;
    // Automatic recovery only: never replaces a healthy host or kills a wedged one.
    readonly startMissingHost?: (currentAgentId: string, options?: TuiReconnectOptions) => Promise<void>;
    readonly onSessionEntered?: (agentId: string) => void;
    readonly initialDraft?: TuiDraft;
    readonly startupNotices?: readonly string[];
    readonly startupConfigWarning?: TuiConfigWarning;
    readonly sessionSwitchTimeoutMs?: number;
    readonly shutdownTimeoutMs?: number;
    readonly trashSession?: (sessionId: string, force?: boolean) => Promise<TrashSessionResult>;
    readonly renameSession?: (
        sessionId: string,
        name: string | null,
    ) => Promise<RenameSessionResult>;
    readonly importSession?: (path: string) => Promise<SessionImportOutcome>;
    readonly listImportableSessions?: (
        workspace: string | undefined,
    ) => Promise<ImportableSessionListing | undefined>;
    readonly disabledIncludedExtensions?: readonly string[];
    readonly clientExtensions?: readonly VeraExtensionConfig[];
    readonly loadClientExtensionConfiguration?: () => {
        readonly disabledIncludedExtensions: readonly string[];
        readonly clientExtensions: readonly VeraExtensionConfig[];
    };
    readonly build?: TuiBuildFacts;
    readonly doctor?: () => Promise<VeraDoctorReport>;
    readonly openUsagePage?: () => Promise<PageServerUrlResult>;
    readonly readHostExtensionLoadFailures?: () => Promise<readonly HostExtensionLoadFailure[]>;
    readonly readSubscriptionLimits?: (signal: AbortSignal) => Promise<readonly SubscriptionLimits[]>;
    /** Test override for `~/.vera/auth.json`. */
    readonly authStorage?: AuthStorage;
    readonly probeHealthRung?: (
        rung: HealthRung,
        signal: AbortSignal,
    ) => Promise<boolean>;
    readonly healthEnv?: Readonly<Record<string, string | undefined>>;
    readonly loginProvider?: (
        providerId: string,
        onBrowserUnavailable: (url: string) => void,
        onAuthorizationUrl?: (url: string) => void,
    ) => Promise<void>;
    readonly flightRecorder?: TuiFlightRecorder;
    readonly createRenderer?: () => Promise<CliRenderer>;
}

export interface TuiDraft {
    readonly text: string;
    readonly attachmentIds: readonly string[];
}

export interface TuiExit {
    readonly agentId?: string;
}

export function requireIdentifiedClient(
    client: TuiAgentClient,
): IdentifiedTuiAgentClient {
    return requireIdentifiedTuiAgentClient(client);
}

export interface TuiStartOptions {
    readonly confirmBusyUpgrade?: (error: Error) => boolean | Promise<boolean>;
    readonly dispatchedHost?: VerifiedHostLock;
    readonly hostLockfile?: HostLockfile;
}

export function removeSessionPickerOption(
    picker: TuiSettingsPickerState | undefined,
    sessionId: string,
): TuiSettingsPickerState | undefined {
    if (picker?.kind !== "session") return picker;
    const allOptions = picker.allOptions.filter(
        (option) => option.sessionId !== sessionId,
    );
    const options = picker.options.filter(
        (option) => option.sessionId !== sessionId,
    );
    return {
        ...picker,
        allOptions,
        options,
        selectedIndex: Math.min(
            picker.selectedIndex,
            Math.max(0, options.length - 1),
        ),
    };
}

if (import.meta.main) {
    await startConfiguredTui({
        type: "home",
        workspace: process.cwd(),
    });
}

async function hostHasSessions(socketPath: string): Promise<boolean> {
    try {
        let cursor: string | undefined;
        for (let page = 0; page < HOME_SESSION_PROBE_PAGES; page += 1) {
            const listed = await listAgentPageThroughHost(socketPath, {
                limit: 50,
                order: "recent",
                ...(cursor === undefined ? {} : { cursor }),
            });
            if (listed.agents.some((agent) => sessionPickerLists(agent))) {
                return true;
            }
            cursor = listed.nextCursor;
            if (cursor === undefined) return false;
        }
        return false;
    } catch {
        // A listing this client could not read is not proof of a new machine.
        return true;
    }
}

const HOME_SESSION_PROBE_PAGES = 4;

export function relaunchAfterRecorderShutdown(
    recorder: Pick<TuiFlightRecorder, "close">,
    relaunch: TuiDependencies["relaunchTui"],
): TuiDependencies["relaunchTui"] {
    if (relaunch === undefined) return undefined;
    return async (request) => {
        await recorder.close("relaunch");
        await relaunch(request);
    };
}

export async function startConfiguredTui(
    requestedTarget: TuiStartTarget,
    options: TuiStartOptions = {},
): Promise<void> {
    installTerminalRestoreOnExit();
    const removeLiveProcess = installLiveProcess("tui");
    const launcherKey = launcherKeyFromEnv();
    delete process.env[RELAUNCH_LAUNCHER_ENV];
    const restored = launcherKey === undefined ? undefined : takeRelaunchRecord(launcherKey);
    const target: TuiStartTarget = restored === undefined
        ? requestedTarget
        : restored.sessionId === undefined
        ? { type: "home", workspace: process.cwd() }
        : { type: "attach", agentId: restored.sessionId };
    // Read once: the stamp on disk can change while this TUI runs.
    const clientBuildId = thisProcessBuildId();
    // Optional: requiring config made attach fail against an already-running host.
    const config = loadOptionalVeraConfig();
    let startupConfigWarning: TuiConfigWarning | undefined;
    let host = await findOrStartResidentHost({
        dispatchedHost: options.dispatchedHost,
        lockfile: options.hostLockfile,
        requester: hostRequester("tui", "startup", target.type === "attach" ? { id: target.agentId } : undefined),
        boot: { onCheck: (check) => { startupConfigWarning = collectTuiConfigWarning(startupConfigWarning, check); } },
        ...(options.confirmBusyUpgrade === undefined
            ? {}
            : { confirmBusyUpgrade: options.confirmBusyUpgrade }),
    });
    const pairedSocket = (): Promise<string> => pairedHostSocket(host.socket_path, clientBuildId);
    const resolvedTarget = target.type === "continue"
        ? resolveContinueTarget(
            await listAgentsThroughHost(await pairedSocket()),
            loadTuiRecentSessionId(),
        )
        : target.type === "resume"
        ? resolveResumeTarget(
            await listAgentsThroughHost(await pairedSocket()),
            target.sessionPath,
        )
        : target;
    let agentId = resolvedTarget.type === "home"
        ? undefined
        : resolvedTarget.type === "create"
        ? (await createAgentThroughHost(
            await pairedSocket(),
            resolvedTarget.workspace,
            undefined,
            undefined,
            resolvedTarget.startupProfile,
            undefined,
            {
                writeRoots: resolvedTarget.writeRoots,
                readRoots: resolvedTarget.readRoots,
            },
        )).id
        : resolvedTarget.type === "resume"
            ? (await resumeAgentThroughHost(
                await pairedSocket(),
                resolvedTarget.sessionPath,
            )).id
            : resolvedTarget.agentId;
    const agentClients = createConfiguredTuiAgentClients(() => host.socket_path, clientBuildId);
    const homeHasSessions = resolvedTarget.type !== "home"
        ? undefined
        : await hostHasSessions(await pairedSocket());
    const listExtensionCommands = async () =>
        listExtensionCommandsThroughHost(await pairedSocket());
    const client = agentId === undefined
        ? createHomeClient(process.cwd(), {
            readModelSettings: async (workspace) =>
                readModelSettingsThroughHost(await pairedSocket(), workspace),
            refreshCatalog: async (provider, workspace) =>
                refreshCatalogThroughHost(await pairedSocket(), provider, workspace),
            listExtensionCommands,
        })
        : await agentClients.attachPaged(agentId);
    const flightRecorder = createTuiFlightRecorder();
    postLiveProcess("tui", { clientInstanceId: flightRecorder.instanceId });
    const updates = installedTuiUpdates();
    if (agentId !== undefined) flightRecorder.sessionEntered(agentId);
    const rememberSession = (enteredAgentId: string): void => {
        saveTuiRecentSessionId(enteredAgentId);
    };
    try {
        if (agentId !== undefined) rememberSession(agentId);
    } catch (error) {
        process.stderr.write(`${recentSessionSaveFailure(error)}\n`);
    }
    const attach = (id: string) => agentClients.attachPaged(id);
    try {
        const listAgents = async () => listAgentsThroughHost(await pairedSocket());
        const listSessionPage = async (options: ListAgentsOptions) =>
            listAgentPageThroughHost(await pairedSocket(), options);
        const worktreeNotice = worktreeRuntimeNotice();
        const startupNotices = [
            ...(worktreeNotice === undefined ? [] : [worktreeNotice]),
            ...poolFileIssueNotices(
                loadPoolFile({ repoRoot: process.cwd() }).issues,
            ),
        ];
        const reconnectHost = async (options?: TuiReconnectOptions, home = false, currentAgentId?: string): Promise<void> => {
            const replaceExisting = options?.replaceExisting === true;
            const confirmWedge = options?.confirmWedge === true;
            await refuseOtherHostBuild(clientBuildId);
            if (options?.attachOnly === true) return;
            assertInstalledBuild(clientBuildId, installedBuildId());
            host = await findOrStartResidentHost({
                requester: hostRequester(
                    "tui",
                    replaceExisting ? "reconnect host" : "automatic reconnect",
                    currentAgentId === undefined ? undefined : { id: currentAgentId },
                ),
                confirmBusyUpgrade: confirmWedge
                    ? confirmManualReconnectUpgrade
                    : () => false,
                ...(replaceExisting ? { replaceExisting: true } : {}),
                ...(options?.boot === undefined ? {} : { boot: options.boot }),
                ...(home && replaceExisting
                    ? { replaceOnlyHost: { pid: host.pid, started_at: host.started_at } }
                    : {}),
            });
        };
        const exit = await startTui({
            client,
            initialDraft: restored?.draft,
            relaunchTui: relaunchAfterRecorderShutdown(flightRecorder, launcherRelaunch(launcherKey, {
                writeRecord: writeRelaunchRecord,
                markTerminalRestored,
                exit: (code) => process.exit(code),
            })),
            clientBuildId,
            installedBuildId,
            ...(updates === undefined ? {} : { updates }),
            refuseOtherHostBuild: () => refuseOtherRunningHostBuild(clientBuildId),
            listProviders: async () => (await listProvidersThroughHost(await pairedSocket())).providers,
            saveProvider: async (input) => saveProviderThroughHost(await pairedSocket(), input),
            saveProviderKey: async (provider, key) => saveKnownProviderKeyThroughHost(await pairedSocket(), provider, key),
            selectProviderModel: async (provider, model, signal) => selectProviderModelThroughHost(await pairedSocket(), provider, model, signal),
            loginProvider: async (provider, onBrowserUnavailable, onAuthorizationUrl) => {
                await loginProviderThroughHost(await pairedSocket(), provider, (url) => {
                    onAuthorizationUrl?.(url);
                    void openUrl(url).then((opened) => { if (!opened) onBrowserUnavailable(url); });
                });
            },
            forgetProvider: async (provider, workspace) => forgetProviderThroughHost(await pairedSocket(), provider, workspace),
            setProviderEnabled: async (provider, enabled, workspace) => setProviderEnabledThroughHost(await pairedSocket(), provider, enabled, workspace),
            cutStopWait: async (sessionId) => cutStopWaitThroughHost(
                await pairedSocket(), hostRequester("tui", "cut stop wait", { id: sessionId }),
            ),
            askStopWaitWrapUp: async (notes) => requestStopWaitWrapUp(
                await pairedSocket(), notes, hostRequester("tui", "ask stop wait wrap up"),
            ),
            operateModels: async (operation, onResult, workspace, onStep) => operateModelsThroughHost(await pairedSocket(), operation, onResult, workspace, onStep),
            readHostModelSettings: async (workspace, sessionId) =>
                readModelSettingsThroughHost(await pairedSocket(), workspace, sessionId),
            refreshHostCatalog: async (provider, workspace) =>
                refreshCatalogThroughHost(await pairedSocket(), provider, workspace),
            listHostExtensionCommands: listExtensionCommands,
            requestExtension: async (extensionId, name, payload, signal) =>
                requestExtensionThroughHost(await pairedSocket(), extensionId, name, payload, signal),
            ...(homeHasSessions === undefined ? {} : { homeHasSessions }),
            appearance: resolveTuiAppearance(config?.tui),
            ...(startupNotices.length === 0 ? {} : { startupNotices }),
            ...(startupConfigWarning === undefined ? {} : { startupConfigWarning }),
            listAgents,
            restartRecords: hostRestartRecords(pairedSocket),
            listSessionPage,
            createSession: async (workspace) => {
                const createStartedAt = performance.now();
                const created = await createAgentThroughHost(
                    await pairedSocket(),
                    workspace,
                );
                flightRecorder.record({
                    type: "session_switch_phase_completed",
                    operation: "clear",
                    phase: "create",
                    durationMs: Math.round(performance.now() - createStartedAt),
                });
                const attachStartedAt = performance.now();
                const attached = await attach(created.id);
                flightRecorder.record({
                    type: "session_switch_phase_completed",
                    operation: "clear",
                    phase: "attach",
                    durationMs: Math.round(performance.now() - attachStartedAt),
                });
                return attached;
            },
            createAgent: agentClients.create,
            branchAgent: agentClients.branch,
            syncAgentContext: agentClients.sync,
            attachAgent: agentClients.attach,
            cloneSession: agentClients.clone,
            forkSession: agentClients.fork,
            resumeSession: agentClients.resume,
            closeSession: async (targetAgentId) =>
                closeAgentThroughHost(await pairedSocket(), targetAgentId),
            // Search through the host; a client-resolved path can miss the attached profile.
            searchSessions: async (query) =>
                searchSessionsThroughHost(await pairedSocket(), query),
            voiceModels: async () => {
                try {
                    const models = await voiceModelsThroughHost(await pairedSocket());
                    return { ok: true as const, models: models.map((model) => ({ id: model.id, installed: model.installed })) };
                } catch {
                    return { ok: false as const, reason: "Could not read the voice models." };
                }
            },
            installVoiceModel: async (modelId, onProgress) => {
                try {
                    const result = await installVoiceModelThroughHost(
                        await pairedSocket(),
                        modelId,
                        onProgress === undefined ? {} : { onProgress: (progress) => onProgress(progress.percent) },
                    );
                    return result.ok ? { ok: true as const } : { ok: false as const, reason: result.reason };
                } catch {
                    return { ok: false as const, reason: "download_failed" };
                }
            },
            transcribeVoice: async (audio) => {
                try {
                    const socket = await pairedSocket();
                    const models = await voiceModelsThroughHost(socket);
                    const modelId = models.find((model) => model.installed)?.id ?? models[0]?.id ?? "";
                    const result = await transcribeVoiceThroughHost(socket, { modelId, audio });
                    return result.ok
                        ? { ok: true as const, text: result.text }
                        : { ok: false as const, reason: result.reason };
                } catch {
                    return { ok: false as const, reason: "transcription_failed" };
                }
            },
            reconnectSession: async (currentAgentId, options) => {
                await reconnectHost(options, false, currentAgentId);
                return attach(currentAgentId);
            },
            reconnectHome: (options) => reconnectHost(options, true),
            startMissingHost: (currentAgentId, options) =>
                reconnectHost({ boot: options?.boot }, false, currentAgentId),
            onSessionEntered: rememberSession,
            trashSession: async (sessionId, force) =>
                trashSessionThroughHost(await pairedSocket(), sessionId, force),
            renameSession: async (sessionId, name) =>
                renameSessionThroughHost(await pairedSocket(), sessionId, name),
            importSession: async (path) =>
                importSessionThroughHost(await pairedSocket(), path),
            listImportableSessions: async (workspace) =>
                listImportableSessionsThroughHost(await pairedSocket(), workspace),
            ...readTuiClientExtensionConfiguration(),
            loadClientExtensionConfiguration: readTuiClientExtensionConfiguration,
            build: {
                clientVersion: clientBuildId,
                // Getters: Reconnect host replaces `host`, and diagnostics must show the one attached now.
                get hostBuildId() { return host.build_id; },
                get hostPid() { return host.pid; },
                get hostStartedAt() { return host.started_at; },
            },
            openUsagePage: async () => readPageServerUrlThroughHost(await pairedSocket()),
            readHostExtensionLoadFailures: async () => readExtensionLoadFailuresThroughHost(await pairedSocket()),
            readSubscriptionLimits: (signal) => readPageServerSubscriptionLimits(
                async () => readPageServerUrlThroughHost(await pairedSocket()), signal,
            ),
            flightRecorder,
        });
        markTerminalRestored();
        process.stdout.write(renderResumeHint(exit.agentId));
    } catch (error) {
        flightRecorder.record({
            type: "client_failed",
            error: error instanceof Error ? error.message : String(error),
        });
        client.close();
        throw error;
    } finally {
        try {
            await flightRecorder.close("tui_returned");
        } finally {
            removeLiveProcess();
        }
    }
}

export async function startTui(
    dependencies: TuiDependencies,
): Promise<TuiExit> {
    const rt = { dependencies } as TuiRuntime;

    rt.client = rt.dependencies.client;
    rt.homeClientOptions = {
        ...(rt.dependencies.readHostModelSettings === undefined
            ? {}
            : { readModelSettings: rt.dependencies.readHostModelSettings }),
        ...(rt.dependencies.refreshHostCatalog === undefined
            ? {}
            : { refreshCatalog: rt.dependencies.refreshHostCatalog }),
        ...(rt.dependencies.listHostExtensionCommands === undefined
            ? {}
            : { listExtensionCommands: rt.dependencies.listHostExtensionCommands }),
    };
    rt.flightRecorder = rt.dependencies.flightRecorder;
    rt.flightRecorder?.sessionEntered(rt.client.agentId ?? "unknown");
    rt.configuredAppearance = rt.dependencies.appearance
        ?? resolveTuiAppearance();
    const assistantMarker = loadTuiAssistantMarkerPreference();
    if (assistantMarker !== undefined) {
        rt.configuredAppearance = {
            ...rt.configuredAppearance,
            assistantMarker,
        };
    }
    setTuiWorkspaceRoot(rt.client.workspace ?? process.cwd());
    rt.renderer = await (rt.dependencies.createRenderer?.()
        ?? createCliRenderer({
            exitOnCtrlC: false,
            targetFps: 30,
            maxFps: RENDERER_MAX_FPS,
            debounceDelay: 33,
        }));
    rt.renderer.setMaxListeners(32);
    // Request the kitty keyboard protocol so ctrl+shift chords actually arrive.
    rt.renderer.enableKittyKeyboard();
    markKittyKeyboardEnabled();
    rt.appearance = fitTuiAppearance(rt.configuredAppearance, rt.renderer.width);
    configureDialogHeaders(rt.renderer, rt.appearance.dialogHeaderStyle);
    configureDialogSearch(rt.renderer, rt.appearance.dialogSearchStyle);
    rt.composerContentIndent = tuiComposerContentIndent(rt.appearance);
    rt.composerHorizontalInset = rt.composerContentIndent * 2;
    rt.entrySpacing = {
        message: rt.appearance.messageSpacing,
        toolGroup: rt.appearance.toolGroupSpacing,
    };
    rt.copyText = rt.dependencies.copyText
        ?? ((text: string) => copyTuiText(text, rt.renderer));
    rt.mainHeaderVisible = true;
    rt.sidebarHeaderVisible = true;
    applyTerminalTitle(rt);
    refreshTerminalTitle(rt);
    rt.themeName = loadTuiThemePreference();
    rt.activityAnimation = loadTuiActivityAnimationPreference();
    rt.animationLevel = loadTuiAnimationLevelPreference();
    rt.liveReasoningRows = loadTuiLiveReasoningRowsPreference();
    rt.turnMeter = EMPTY_TURN_METER;
    rt.activityAnimationInterval =
        loadTuiActivityAnimationIntervalPreference();
    rt.activityAnimationWidth = loadTuiActivityAnimationWidthPreference();
    rt.sidebarWidth = loadTuiSidebarWidth();
    rt.hostedPanePersistence = new TuiHostedPanePersistence();
    const themeCatalog = reloadTuiThemeCatalog();
    rt.theme = await resolveTuiTheme(rt.renderer, rt.themeName);
    applyTuiTheme(rt.theme);

    rt.state = createTuiState();
    rt.appendTranscriptRenderable = () => {
        throw new Error("Native transcript is not ready");
    };
    rt.openInspectDocument = () => {};
    for (const notice of rt.dependencies.startupNotices ?? []) {
        rt.state = appendTuiNotice(rt.state, notice);
    }
    for (const problem of themeCatalog.problems) {
        rt.state = appendTuiError(rt.state, problem);
    }
    rt.shuttingDown = false;
    rt.hostLost = false;
    rt.hostRecoveryInFlight = false;
    rt.clientSurfaceReady = false;
    rt.transcriptSeeded = false;
    rt.pendingTranscriptReseed = false;
    rt.reconnectHistoryPending = false;
    rt.deferredKeymapNotices = [];
    rt.experimentalTuiHost = createTuiExperimentalHost({
        renderer: rt.renderer,
        theme: rt.theme,
        workspace: () => rt.client.workspace ?? process.cwd(),
        transcript: () => rt.state.entries.flatMap((entry) =>
            (entry.kind === "user" || entry.kind === "assistant")
                && entry.text.length > 0
                ? [{ role: entry.kind, text: entry.text }]
                : []
        ),
        onFailure: (extensionId, message) => {
            if (rt.shuttingDown) return;
            rt.state = appendTuiNotice(
                rt.state,
                `${extensionId}: experimental TUI view failed: ${message}`,
            );
        },
        onRenderRequested: () => {
            if (rt.clientSurfaceReady) renderState(rt);
        },
        requestUpdateRender: (updateType) => {
            if (rt.clientSurfaceReady) rt.renderCoalescer.request(updateType);
        },
        appendTranscriptRenderable: (node) => rt.appendTranscriptRenderable(node),
        openDocument: (document) => rt.openInspectDocument(document),
        requestSecret: (request, signal) => requestExtensionSecret(rt, request, signal),
    });
    rt.connectionFailed = false;
    rt.hostBuildRefusal = undefined;
    // The restart notice ends once this TUI is attached to a host again.
    rt.relaunching = undefined;
    rt.plannedHostStop = undefined;
    rt.hostReconnectAttempted = false;
    // agent_failed already arrived; the later stream close is not a dropped host.
    rt.agentFailedThisAttachment = false;
    rt.statusNoticeVersion = 0;
    rt.requestedModelChanges = new Map<string, {
        readonly subject: string;
        readonly patch: ModelSettingsPatch;
        readonly target: TuiAgentClient;
    }>();
    rt.requestedPermissionChanges = new Map<string, string>();
    rt.abortRequested = false;

    rt.queuedUiRequests = [];
    rt.queuedConfigurationRequests = [];
    rt.followTranscriptAfterUiRequest = false;
    rt.pendingExtensionSettings = new Map<
        string,
        {
            readonly target: TuiAgentClient;
            readonly resolve: (
                result: VeraClientModelSettingsUpdateResult,
            ) => void;
            readonly reject: (error: unknown) => void;
            readonly removeAbortListener: () => void;
        }
    >();
    rt.extensionSettingsListeners = new Set<
        (settings: NonNullable<typeof rt.state.modelSettings>) => void
    >();
    rt.extensionAgentTarget = new AsyncLocalStorage<ExtensionInvocation>();
    rt.keybindingOverlay = loadTuiKeybindingOverlay();
    rt.announcedKeymapNotices = new Set<string>();
    rt.dismissedComposeSuggesters = new Set<string>();

    rt.pendingAgentCatalogs = new Map<
        string,
        (catalog: TuiAgentCatalog | undefined) => void
    >();
    rt.pendingSkillInvocations = new Map();
    rt.messageInterceptPending = false;
    rt.standingNudgesProfileDirectory = veraProfileDirectory();
    rt.standingNudgeRules = readStandingNudgeRules(rt);

    rt.workspaceRailPreferred = loadTuiWorkspaceSidebarWidth();
    rt.workspaceRailDragging = false;
    rt.workspacePinnedIds = loadTuiPinnedSessionIds();
    // /back is a single origin, not a stack. Hold the id; resolve path and title from the listing.
    rt.terminalFocused = true;
    rt.searchInFlight = false;

    rt.diagnosticsScope = "session";
    rt.diagnosticsMenu = true;
    rt.diagnosticsProcessMemory = new Map();
    rt.diagnosticsSessionPathResolved = false;
    rt.diagnosticsGeneration = 0;
    rt.providerHealth = idleProviderHealth();
    rt.providerHealthGeneration = 0;
    rt.doctorInspectionGeneration = 0;
    rt.hostExtensionCommands = [];
    rt.disposeHostExtensionCommands = (): void => {};
    rt.extensionCommandsGeneration = 0;
    rt.extensionCommandsLoaded = false;
    rt.extensionCommandsLoadClient = undefined;
    rt.extensionCommandsLoadPromise = undefined;
    rt.disposeSkillCommands = (): void => {};
    rt.announcedSkillCommandNotices = new Set<string>();
    rt.confirmingFullAccess = false;
    rt.pendingPoolChanges = new Map<string, PoolChangeUndo>();
    rt.pendingPoolUndos = new Map<string, {
        readonly undo: PoolChangeUndo;
        readonly completesOnSettings: boolean;
    }>();
    rt.catalogRefreshes = new Map<string, string>();
    /** The settings change each in-flight admission was meant to end in, applied when its "added" verdict lands. */
    rt.sessionTrashPending = false;
    rt.sessionCloseConfirm = undefined;
    rt.animationsPreviewOpen = false;
    rt.footerEditor = undefined;
    rt.footerEditorParent = undefined;
    rt.commandSuggestionIndex = 0;
    rt.commandSuggestionMoved = false;
    rt.argumentSuggestions = [];
    rt.extensionMentions = [];
    rt.activity = "thinking";
    rt.reasoning = false;
    rt.themeApplicationVersion = 0;
    rt.clientGeneration = 0;
    rt.conversationGeneration = 0;
    rt.pendingExtensionReveal = undefined;
    rt.historyPaging = createHistoryPaging();
    rt.composeSurfaceGeneration = 0;
    rt.resumeListVersion = 0;
    rt.importListVersion = 0;
    rt.promptSubmitting = false;
    rt.sessionSwitchPending = false;
    rt.sessionSwitchActivity = "starting new session…";
    rt.sessionSwitchBufferedUpdates = [];
    rt.sessionSwitchClearingMain = false;
    rt.extensionCommandPending = false;
    rt.clientExtensionReloadPending = false;
    rt.hostExtensionLoadFailures = [];
    rt.clientExtensionReload = {
        status: "never",
        loadedExtensionIds: [],
        failures: [],
    };
    rt.sidebarPromptSubmitting = false;
    rt.extensionCommandsLoading =
        rt.dependencies.client.listExtensionCommands !== undefined
        && rt.dependencies.client.failed !== true
        && (rt.dependencies.client.viewOnly !== true
            || isHomeClient(rt.dependencies.client));
    rt.skillCommandsLoading = supportsSkillCommands(rt, rt.dependencies.client);
    rt.runningBackgroundAgents = 0;
    rt.hostRunningBackgroundAgents = 0;
    rt.runningBackgroundAgentNames = [];
    rt.currentAgentHasParent = false;
    rt.pendingOneshots = new Map<string, {
        readonly resolve: (result: VeraClientOneshotResult) => void;
        readonly reject: (reason: Error) => void;
    }>();
    rt.rightPane = new TuiRightPaneState();
    rt.rightPaneDocumentNode = undefined;
    rt.hostedSidebar = new TuiHostedSidebarAgent({
        onTitle: (client, title) => updateRightPaneChatTitle(rt, client, title),
        onShow: (source, target, confirm) => { handleSidebarFileTarget(rt, source, target, confirm); },
        onUpdate(update, current) {
            if (isRetainingQueueRecall(rt, current.client)) {
                settleQueueRecall(rt, update, current.client);
                return;
            }
            handleSidebarAgentUpdate(rt, update, current);
            if (!rt.sidebar.isShown() || rt.rightPane.selected?.kind !== "chat" || rt.rightPane.selected.agentId !== current.agentId) {
                if (update.type === "ui_request" || update.type === "ui_request_closed") renderRightPaneTabs(rt);
                return;
            }
            renderSidebarAgent(rt, current);
            if (
                update.type === "ui_request"
                || update.type === "ui_request_closed"
            ) {
                focusActiveSurface(rt);
            }
        },
        onFailure(error, current) {
            if (isRetainingQueueRecall(rt, current.client)) {
                finishRetainedQueueRecall(rt, current.client);
                return;
            }
            rejectPendingExtensionSettingsFor(rt, current.client, error);
            current.state.state = appendTuiError(current.state.state, `Connection failed: ${error.message}`);
            if (current === rt.hostedSidebar.pane
                && rt.rightPane.selected?.kind === "chat"
                && rt.rightPane.selected.agentId === current.agentId) {
                renderSidebarAgent(rt, current);
            } else {
                renderRightPaneTabs(rt);
            }
        },
        renderNotice: (extensionId, notice) => rt.clientExtensionRegistry?.renderNotice(extensionId, notice),
    });
    rt.submitAfterImageAttachment = false;
    rt.pendingQueueRecall = undefined;
    rt.pendingImages = [];
    rt.droppedImageReleases = new Map<string, () => Promise<void>>();
    if (rt.dependencies.initialDraft !== undefined) {
        rt.pendingImages = rt.dependencies.initialDraft.attachmentIds.map((id) => ({
            requestId: randomUUID(),
            id,
        }));
    }
    rt.finished = Promise.withResolvers<TuiExit>();
    rt.disabledIncludedExtensions =
        rt.dependencies.disabledIncludedExtensions ?? [];
    rt.commandRegistry = createConfiguredBuiltinTuiCommandRegistry(
        rt.disabledIncludedExtensions,
    );
    rt.configuredClientExtensions = configuredTuiClientExtensions(
        rt.disabledIncludedExtensions,
        rt.dependencies.clientExtensions,
    );
    rt.hostedAgentSurface = createTuiHostedAgentSurface({
        owner: () => rt.hostedSidebar.owner,
        hasAgent: () => rt.hostedSidebar.pane !== undefined,
        layout: () => rt.sidebar.layout(),
        isFocused: () => rt.sidebar.isFocused(),
        cycleSidebarLayout: () => {
            const layout = rt.sidebar.cycleLayout();
            if (rt.rightPane.selected?.kind === "document") {
                rt.rightPane.documentFocused = layout === "sidebar";
                setSidebarFocused(rt, false);
                rt.sidebar.setDocumentFocused(rt.rightPane.documentFocused);
            }
            return layout;
        },
        setSidebarFocused: ((focused: boolean) => setSidebarFocused(rt, focused)),
        focusComposer: () => rt.composer.focus(),
        renderState: (() => renderState(rt)),
        renderStatus: (() => renderStatus(rt)),
        requestRender: () => rt.renderer.requestRender(),
    });
    rt.startConfiguredClientExtensionHost =
        createTuiClientExtensionHostStarter({
            extensions: () => rt.configuredClientExtensions,
            currentModelSettings: () => focusedAgentState(rt).modelSettings,
            readSources: (signal) => requestCustomizationSources(rt, signal),
            requestExtension: rt.dependencies.requestExtension === undefined ? undefined : (extensionId, name, payload, signal) => {
                const sessionId = focusedAgentClient(rt).agentId;
                if (extensionId === "vera.feedback" && name === "save" && payload !== null && typeof payload === "object" && !Array.isArray(payload) && sessionId !== undefined) {
                    return rt.dependencies.requestExtension!(extensionId, name, { ...payload, session_id: sessionId }, signal);
                }
                return rt.dependencies.requestExtension!(extensionId, name, payload, signal);
            },
            currentContext: (agent) => {
                const sidebar = rt.hostedSidebar.pane;
                const state = agent === undefined
                    ? focusedAgentState(rt)
                    : tuiContextStateForAgent(
                        agent,
                        { agentId: rt.client.agentId, state: rt.state },
                        sidebar === undefined
                            ? undefined
                            : { agentId: sidebar.agentId, state: sidebar.state.state },
                    );
                return state === undefined
                    ? { availability: "unavailable" }
                    : tuiContextSnapshot(state.context, state.modelSettings);
            },
            compose: {
                capture(): TuiExtensionComposeTarget | undefined {
                    const target = rt.extensionAgentTarget.getStore()?.target;
                    return target === undefined ? undefined
                        : captureTuiExtensionComposeTarget({
                            client: target,
                            clientGeneration: rt.clientGeneration,
                            surfaceGeneration: rt.composeSurfaceGeneration,
                        });
                },
                insert(_extensionId, opaqueTarget, text) {
                    const target = opaqueTarget as TuiExtensionComposeTarget;
                    if (!isCurrentExtensionComposeTarget(rt, target)) {
                        return { status: "stale" };
                    }
                    rt.composer.insertComposerText(text);
                    renderCommandSuggestions(rt);
                    renderState(rt);
                    return { status: "accepted" };
                },
                focus(_extensionId, opaqueTarget) {
                    const target = opaqueTarget as TuiExtensionComposeTarget;
                    if (!isCurrentExtensionComposeTarget(rt, target)) {
                        return { status: "stale" };
                    }
                    if (
                        !rt.clientSurfaceReady
                        || !rt.composerBox.visible
                        || activeOverlayFocus(rt) !== undefined
                    ) {
                        return { status: "ineligible" };
                    }
                    rt.composer.focus();
                    rt.flightRecorder?.record({
                        type: "focus_changed",
                        surface: rt.sidebar.isFocused()
                            ? "sidebar_composer"
                            : "main_composer",
                    });
                    return { status: "accepted" };
                },
            },
            updateModelSettings: ((patch: VeraClientModelSettingsPatch, signal: AbortSignal) => requestExtensionModelSettingsUpdate(rt, patch, signal)),
            subscribeModelSettings(listener) {
                rt.extensionSettingsListeners.add(listener);
                return () => {
                    rt.extensionSettingsListeners.delete(listener);
                };
            },
            requestPicker: (request, signal) =>
                requestExtensionPicker(rt, request, signal),
            requestOneshot: (request, signal) =>
                requestExtensionOneshot(rt, request, signal),
            openSidebar(extensionId) {
                if (rt.hostedSidebar.target(extensionId) !== undefined) return;
                if (rt.rightPane.selected !== undefined) throw new Error("The sidebar is already in use");
                rt.hostedSidebar.claim(extensionId);
                rt.sidebar.setHeader(undefined);
                rt.sidebarHeaderVisible = true;
                rt.sidebar.open();
                renderState(rt);
            },
            appendSidebar(extensionId, block) {
                const target = rt.hostedSidebar.target(extensionId);
                if (target === undefined) {
                    requireSidebarOwner(rt, extensionId);
                    if (rt.rightPane.selected !== undefined) throw new Error(`${extensionId} does not own the selected sidebar`);
                    rt.sidebar.append(block.label, block.text, block.speaker);
                    renderSidebarJump(rt);
                    return;
                }
                rt.hostedSidebar.appendContent(target.pane.agentId, block);
                if (rt.rightPane.selectedId === `chat:${target.pane.agentId}`) {
                    rt.sidebar.append(block.label, block.text, block.speaker);
                    renderSidebarJump(rt);
                }
            },
            clearSidebar(extensionId) {
                const target = rt.hostedSidebar.target(extensionId);
                if (target === undefined) {
                    requireSidebarOwner(rt, extensionId);
                    if (rt.rightPane.selected !== undefined) throw new Error(`${extensionId} does not own the selected sidebar`);
                    rt.sidebar.clear();
                } else {
                    rt.hostedSidebar.clearContent(target.pane.agentId);
                    if (rt.rightPane.selectedId === `chat:${target.pane.agentId}`) rt.sidebar.clear();
                }
            },
            closeSidebar(extensionId) {
                const target = rt.hostedSidebar.target(extensionId);
                if (target !== undefined) {
                    closeRightPaneTab(rt, `chat:${target.pane.agentId}`);
                    return;
                }
                requireSidebarOwner(rt, extensionId);
                if (rt.rightPane.selected !== undefined) throw new Error(`${extensionId} does not own the selected sidebar`);
                closeSidebarPane(rt, extensionId);
            },
            setMentions(names) {
                rt.extensionMentions = names;
                if (rt.clientSurfaceReady) {
                    renderCommandSuggestions(rt);
                }
            },
            setAddressing(name) {
                rt.extensionAddressee = name;
                renderState(rt);
            },
            agents: createTuiClientExtensionAgentsAdapter({
                primary: () => rt.client,
                sidebar: () => rt.sidebar?.isShown() === true && rt.rightPane.selected?.kind === "chat"
                    && rt.rightPane.selected.agentId === rt.hostedSidebar.pane?.agentId
                    ? rt.hostedSidebar.pane : undefined,
                sidebarMention: () => rt.sidebar?.isShown() === true && rt.rightPane.selected?.kind === "chat"
                    && rt.rightPane.selected.agentId === rt.hostedSidebar.pane?.agentId
                    ? rt.hostedSidebar.mention : undefined,
                attachments: () => rt.hostedSidebar.attachments.map((attachment) => ({
                    owner: attachment.owner,
                    agentId: attachment.pane.agentId,
                    mention: attachment.mention,
                })),
                createAgent: rt.dependencies.createAgent,
                branchAgent: rt.dependencies.branchAgent,
            syncAgentContext: rt.dependencies.syncAgentContext,
                attachAgent: rt.dependencies.attachAgent,
                adoptAgent: (
                    extensionId,
                    next,
                    pane,
                    mention,
                    attachmentLifetime,
                    initialApprovalMode,
                    statusLabel,
                    signal,
                ) => openExtensionAgent(rt, 
                    extensionId,
                    next,
                    pane,
                    false,
                    mention,
                    attachmentLifetime,
                    initialApprovalMode,
                    statusLabel,
                    signal,
                ),
            }),
            experimentalTui: {
                ...rt.experimentalTuiHost.adapter,
                agentSurface: rt.hostedAgentSurface,
            },
            ...(rt.dependencies.listSessionPage === undefined ? {} : {
                listSessions: (request: VeraClientSessionListRequest) =>
                    listSessionsForExtension(
                        rt.dependencies.listSessionPage!,
                        request,
                    ),
            }),
            readThread() {
                return rt.state.entries
                    .filter((entry) =>
                        (entry.kind === "user" || entry.kind === "assistant")
                        && entry.text.length > 0)
                    .map((entry) => ({
                        role: entry.kind as "user" | "assistant",
                        text: entry.text,
                    }));
            },
            readThreadEntries() {
                return threadFactEntries(rt.state.threadFacts ?? EMPTY_THREAD_FACTS);
            },
            readThreadHasEarlier() {
                return threadHasEarlierForInvocation(rt);
            },
            loadThreadEarlier(signal) {
                return threadLoadEarlierForInvocation(rt, signal);
            },
            reveal(target) {
                if (rt.shuttingDown || invocationIsStale(rt)) return Promise.resolve(false);
                const pending = beginExtensionReveal(rt);
                const generation = rt.clientGeneration;
                rt.pendingSearchTarget = undefined;
                if ("end" in target) {
                    try {
                        clearSearchLanding(rt);
                        applyTranscriptScroll(rt, "jump_to_bottom");
                        finishExtensionReveal(rt, pending, true);
                    } catch (error) {
                        failExtensionReveal(rt, pending, error);
                    }
                    return pending.result.promise;
                }
                const messageId = transcriptMessageId(target.entryId);
                const sessionId = rt.client.agentId;
                if (messageId === undefined || sessionId === undefined) {
                    finishExtensionReveal(rt, pending, false);
                    return pending.result.promise;
                }
                void (async () => {
                    const loaded = (): boolean =>
                        rt.state.historyWindow?.entries.some((entry) => entry.id === target.entryId) === true
                        || rt.state.entries.some((entry) => transcriptEntryHasId(entry, target.entryId));
                    while (!loaded()) {
                        if (!hasEarlierHistory(rt)) {
                            if (rt.state.historyWindow?.hasEarlier === true) {
                                throw new HistoryPageRequestError("unavailable");
                            }
                            finishExtensionReveal(rt, pending, false);
                            return;
                        }
                        await loadEarlierHistory(rt, pending.controller.signal);
                    }
                    if (pending.controller.signal.aborted || rt.clientGeneration !== generation) {
                        finishExtensionReveal(rt, pending, false);
                        return;
                    }
                    const shown = rt.state.entries.some((entry) =>
                        transcriptEntryHasId(entry, target.entryId) || transcriptMessageId(entry.entryId) === messageId);
                    if (!shown) {
                        finishExtensionReveal(rt, pending, false);
                        return;
                    }
                    clearSearchLanding(rt);
                    const searchTarget = {
                        sessionId,
                        entryId: messageId,
                        exactEntryId: target.entryId,
                        onRevealed: (revealed: boolean) => finishExtensionReveal(rt, pending, revealed),
                    };
                    pending.searchTarget = searchTarget;
                    rt.pendingSearchTarget = searchTarget;
                    showSearchTarget(rt);
                    rt.renderCoalescer.request("extension_reveal");
                })().catch((error: unknown) => {
                    if (pending.controller.signal.aborted || rt.shuttingDown
                        || rt.clientGeneration !== generation
                        || (error instanceof Error && error.name === "AbortError")) {
                        finishExtensionReveal(rt, pending, false);
                    } else {
                        failExtensionReveal(rt, pending, error);
                    }
                });
                return pending.result.promise;
            },
            appendTranscript(block) {
                rt.state = appendTuiExtensionBlock(rt.state, block.label, block.text);
                renderState(rt);
            },
            postNotice(text, noticeOptions) {
                rt.state = appendTuiNotice(rt.state, text, noticeOptions?.tone);
                if (rt.clientSurfaceReady) {
                    showModeToast(rt, text, noticeOptions?.tone);
                    renderState(rt);
                }
                if (
                    noticeOptions?.replay === true
                    && rt.client.supportsHostCapability?.(
                        HOST_CAPABILITY_HARNESS_MESSAGES,
                    ) === true
                ) {
                    void rt.client.send({
                        type: "append_harness_message",
                        text,
                        tone: noticeOptions.tone ?? "primary",
                    });
                }
            },
            commandRegistry: rt.commandRegistry,
            onFailure(failure, failureSink) {
                const summary = `${failure.extensionId ?? failure.path}: ${failure.message}`;
                if (failureSink !== undefined) {
                    failureSink.push(summary);
                } else {
                    rt.state = appendTuiNotice(rt.state, summary);
                }
            },
        });
    rt.clientExtensionHost = createTuiClientExtensionHostController(
        rt.startConfiguredClientExtensionHost,
        (registry) => {
            rt.clientExtensionRegistry = registry;
            if (rt.shuttingDown) return;
            refreshKeymap(rt);
            if (registry === undefined) {
                rt.extensionMentions = [];
                rt.extensionAddressee = undefined;
                rt.commandPalette = undefined;
                rt.help = undefined;

            }
            if (rt.clientSurfaceReady) {
                renderCommandSuggestions(rt);
                renderState(rt);
            }
        },
    );
    await rt.clientExtensionHost.reload();
    refreshKeymap(rt);
    rt.directClientExtensions = bundledClientExtensions();
    for (const extension of rt.directClientExtensions) {
        if (
            extension.commands.some(
                (command) => command.source !== extension.id,
            )
        ) {
            throw new Error(
                `Direct extension ${extension.id} returned a command for another source`,
            );
        }
        registerExtensionTuiCommands(
            rt.commandRegistry,
            extension.commands,
            "direct",
        );
    }

    rt.markdownStyle = createMarkdownStyle(rt.theme);

    rt.transcript = new ScrollBoxRenderable(rt.renderer, {
        id: "transcript",
        flexGrow: 1,
        width: "100%",
        stickyScroll: true,
        stickyStart: "bottom",
        scrollY: true,
        wrapperOptions: {
            paddingRight: rt.appearance.transcriptPaddingRight,
        },
        contentOptions: {
            flexDirection: "column",
            gap: 0,
            paddingTop: 0,
            paddingBottom: 1,
            paddingLeft: rt.appearance.transcriptPaddingLeft,
        },
    });
    rt.transcriptAnchorPadding = 0;
    rt.pendingTranscriptAnchorPaddingClear = false;
    rt.transcriptResizeAnchor = undefined;
    rt.transcript.onMouseScroll = (event) => {
        if (!event.modifiers.shift && (event.scroll?.direction === "up" || event.scroll?.direction === "down")) {
            rt.transcriptResizeAnchor = undefined;
            if (event.scroll.direction === "up") {
                rt.historyPaging.needsScroll = false;
                rt.renderer.requestRender();
            }
            if (event.scroll.direction === "down") clearTranscriptAnchorPadding(rt);
            trackTranscriptScroll(rt, event.scroll.direction);
        }
    };
    rt.transcript.verticalScrollBar.onMouseDown = () => { rt.transcriptResizeAnchor = undefined; trackTranscriptScroll(rt); };
    rt.transcript.verticalScrollBar.onMouseDrag = () => { rt.transcriptResizeAnchor = undefined; trackTranscriptScroll(rt); };
    rt.appendTranscriptRenderable = (node) => {
        rt.transcriptResizeAnchor = undefined;
        const container = new BoxRenderable(rt.renderer, {
            id: `extension-transcript-${randomUUID()}`,
            width: "100%",
        });
        container.add(node);
        let active = true;
        if (rt.transcriptAnchorSpacer === undefined) {
            rt.transcript.add(container);
        } else {
            rt.transcript.insertBefore(container, rt.transcriptAnchorSpacer);
        }
        return async () => {
            if (!active) return;
            active = false;
            rt.transcriptResizeAnchor = undefined;
            rt.transcript.remove(container);
            container.remove(node);
            container.destroy();
        };
    };

    rt.JUMP_TO_BOTTOM_LABEL =
        ` ↓ Jump to bottom · ${tuiKeyHint("jump_to_bottom")} `;
    rt.jumpToBottomText = new TextRenderable(rt.renderer, {
        id: "jump-to-bottom-text",
        content: rt.JUMP_TO_BOTTOM_LABEL,
        fg: rt.theme.background,
        bg: rt.theme.accent,
        width: "100%",
        height: 1,
    });
    rt.jumpToBottom = new BoxRenderable(rt.renderer, {
        id: "jump-to-bottom",
        position: "absolute",
        width: rt.JUMP_TO_BOTTOM_LABEL.length,
        height: 1,
        backgroundColor: rt.theme.accent,
        zIndex: 4,
        visible: false,
        onMouseDown: () => {
            applyTranscriptScroll(rt, "jump_to_bottom");
        },
    });
    rt.jumpToBottom.add(rt.jumpToBottomText);

    rt.SIDEBAR_JUMP_LABEL = " \u2193 Jump to bottom ";
    rt.sidebarJumpText = new TextRenderable(rt.renderer, {
        id: "sidebar-jump-text",
        content: rt.SIDEBAR_JUMP_LABEL,
        fg: rt.theme.background,
        bg: rt.theme.accent,
        width: "100%",
        height: 1,
    });
    rt.sidebarJump = new BoxRenderable(rt.renderer, {
        id: "sidebar-jump",
        position: "absolute",
        width: rt.SIDEBAR_JUMP_LABEL.length,
        height: 1,
        backgroundColor: rt.theme.accent,
        zIndex: 4,
        visible: false,
        onMouseDown: () => {
            jumpSidebarToBottom(rt);
            renderSidebarJump(rt);
            renderJumpToBottom(rt);
        },
    });
    rt.sidebarJump.add(rt.sidebarJumpText);

    rt.placeholder = new TextRenderable(rt.renderer, {
        id: "placeholder",
        content: "Start a conversation with Vera.",
        fg: TUI_MUTED,
        width: "100%",
        marginLeft: rt.appearance.activityIndent,
    });
    rt.transcript.add(rt.placeholder);

    // Entries and their spacers are direct children of the scroll content, so
    // OpenTUI's viewport culling can skip the rows outside the viewport.
    rt.transcriptWindowTopSpacer = new BoxRenderable(rt.renderer, {
        id: "transcript-window-top-spacer",
        width: "100%",
        height: 0,
        flexShrink: 0,
    });
    rt.transcriptWindowBottomSpacer = new BoxRenderable(rt.renderer, {
        id: "transcript-window-bottom-spacer",
        width: "100%",
        height: 0,
        visible: false,
        flexShrink: 0,
    });
    rt.transcript.add(rt.transcriptWindowTopSpacer);
    rt.transcript.add(rt.transcriptWindowBottomSpacer);
    rt.transcriptWorking = new TextRenderable(rt.renderer, {
        id: "transcript-working",
        width: "100%",
        height: 1,
        flexShrink: 0,
        marginTop: 1,
        marginLeft: rt.appearance.activityIndent,
        visible: false,
    });
    rt.transcript.add(rt.transcriptWorking);
    rt.transcriptAnchorSpacer = new BoxRenderable(rt.renderer, {
        id: "transcript-anchor-spacer",
        width: "100%",
        height: 0,
        visible: false,
        flexShrink: 0,
    });
    rt.transcript.add(rt.transcriptAnchorSpacer);

    // Parallel sparse arrays keyed by reduced transcript index; assign or delete node and kind together.
    rt.entryNodes = [];
    rt.entryNodeKinds = [];
    rt.entryNodeSources = new WeakMap<
        TextRenderable | MarkdownRenderable | BoxRenderable,
        TuiTranscriptEntry
    >();
    rt.materializedEntryStart = 0;
    rt.materializedEntryEnd = 0;
    rt.measuredEntryRows = [];
    rt.measuredEntryRowsWidth = 0;
    rt.sidebarEntryNodes = [];
    rt.sidebarEntryNodeKinds = [];
    rt.sidebarEntryGeneration = 0;

    rt.dialCardTitle = new TextRenderable(rt.renderer, {
        id: "dial-card-title",
        content: "",
        fg: TUI_TEXT,
        width: "100%",
        height: 3,
        flexShrink: 0,
    });
    rt.dialCardHint = new TextRenderable(rt.renderer, {
        id: "dial-card-hint",
        content: "",
        fg: TUI_MUTED,
        width: "100%",
        height: 1,
        flexShrink: 0,
    });
    rt.dialCard = new BoxRenderable(rt.renderer, {
        id: "dial-card",
        // No borderColor either: OpenTUI treats any border* option as wanting a border and overrides border: false.
        border: false,
        backgroundColor: TUI_HUD?.background ?? TUI_PANEL,
        height: 6,
        marginLeft: rt.appearance.composerMarginHorizontal,
        marginRight: rt.appearance.composerMarginHorizontal,
        marginBottom: 1,
        paddingTop: 1,
        paddingBottom: 1,
        paddingLeft: rt.appearance.composerPaddingHorizontal + 1,
        paddingRight: rt.appearance.composerPaddingHorizontal + 1,
        flexDirection: "column",
        zIndex: DIALOG_CARD_Z_INDEX,
        focusable: true,
        visible: false,
    });
    rt.dialCard.add(rt.dialCardTitle);
    rt.dialCard.add(rt.dialCardHint);
    rt.keysCardOpen = false;
    rt.keysCardView = createTuiKeysCardView(rt.renderer);
    rt.keysCardView.box.marginLeft = rt.appearance.composerMarginHorizontal;
    rt.keysCardView.box.marginRight = rt.appearance.composerMarginHorizontal;
    rt.keysCardView.box.paddingLeft = rt.appearance.composerPaddingHorizontal + 1;
    rt.keysCardView.box.paddingRight = rt.appearance.composerPaddingHorizontal + 1;
    rt.workspaceBranch = watchWorkspaceBranch(
        process.cwd(),
        () => rt.renderer.requestRender(),
    );
    // Status glyphs do not fill the row; the band must be the same box so hiding a row also hides the paint.
    rt.statusBand = new BoxRenderable(rt.renderer, {
        id: "status-band",
        position: "absolute",
        left: 0,
        bottom: APP_PADDING_BOTTOM,
        width: "100%",
        height: "auto",
        flexDirection: "column",
        // Indent lives on the band: a flex text child does not carry its own padding.
        paddingLeft: rt.composerContentIndent,
        paddingRight: rt.composerContentIndent,
        zIndex: DIALOG_BACKGROUND_Z_INDEX,
    });
    rt.footerLayout = loadTuiFooterLayout();
    rt.footerRows = [1, 2, 3].map((row) => new TextRenderable(rt.renderer, {
        id: `footer-row-${row}`,
        content: "",
        fg: TUI_MUTED,
        width: "100%",
        height: 1,
        wrapMode: "none",
        visible: row <= footerRowCount(rt.footerLayout),
    }));

    rt.tipsConfig = loadOptionalVeraConfig();
    // Model pages fall back to this copy if config.json breaks before they first open.
    readLastGoodConfig(rt);
    rt.tipsEnabled = rt.tipsConfig === undefined
        || configuredTipsEnabled(rt.tipsConfig);
    rt.tipState = rt.tipsEnabled
        ? beginTuiTipLaunch()
        : { launches: 0, history: {} };
    rt.workingLastRender = false;
    // Seeded from the launch count so a session does not always open on the
    // same tip.
    rt.switchTipTurn = rt.tipState.launches;
    rt.switchTipShown = false;

    rt.composerTipText = new TextRenderable(rt.renderer, {
        id: "composer-tip",
        content: "",
        fg: TUI_MUTED,
        width: "100%",
        height: 1,
        paddingLeft: 0,
        visible: false,
    });

    rt.statusBand.add(rt.composerTipText);
    for (const row of rt.footerRows) rt.statusBand.add(row);

    rt.quoteText = new TextRenderable(rt.renderer, {
        id: "pending-quote",
        content: "",
        fg: TUI_MUTED,
        width: "100%",
        height: 1,
        visible: false,
    });
    rt.statusBand.add(rt.quoteText);

    rt.heldAddressText = new TextRenderable(rt.renderer, {
        id: "held-address",
        content: "",
        fg: TUI_MUTED,
        width: "100%",
        height: 1,
        visible: false,
    });

    rt.agentNoticeText = new TextRenderable(rt.renderer, {
        id: "agent-notice",
        content: "",
        fg: TUI_MUTED,
        width: "100%",
        height: 1,
        visible: false,
    });

    rt.queuedPromptText = new TextRenderable(rt.renderer, {
        id: "queued-prompt",
        content: "",
        fg: TUI_MUTED,
        width: "100%",
        height: 1,
        visible: false,
    });

    rt.composer = createTuiComposer(
        rt.renderer,
        // The editor value is not what submitPrompt's parameter means.
        guardInput(rt, "submit", () => withComposerContext(rt, mainComposerContext(rt), () => submitPrompt(rt))),
        guardInput(rt, "image_paste", (path: string) => withComposerContext(rt, mainComposerContext(rt), () => attachPastedImage(rt, path))),
    );
    rt.composer.onRecallQueuedPrompt = () => recallNewestQueuedPrompt(rt);
    rt.composer.currentHistoryDraft = () => {
        const draft = mainComposerContext(rt);
        return {
            text: draft.composer.expandedText(false),
            attachmentIds: draft.pendingImages.flatMap((image) => image.id === undefined ? [] : [image.id]),
        };
    };
    rt.composer.onHistorySelection = (attachmentIds) => {
        const draft = mainComposerContext(rt);
        for (const image of draft.pendingImages) releaseDroppedImage(rt, image.requestId);
        draft.pendingImages = attachmentIds.map((id) => ({ requestId: randomUUID(), id }));
        for (const image of draft.pendingImages) draft.composer.attachImageChip(image.requestId);
    };
    rt.composer.onCommandDelete = () => {
        if (
            rt.composer.plainText.length === 0
            || anyOverlayOpen(rt)
        ) return false;
        rt.composer.clearComposer();
        renderCommandSuggestions(rt);
        renderState(rt);
        return true;
    };
    rt.composer.onImageChipRemoved = guardInput(rt, "image_chip_removed", (requestId: string) => {
        const draft = mainComposerContext(rt);
        releaseDroppedImage(rt, requestId);
        draft.pendingImages = draft.pendingImages.filter(
            (image) => image.requestId !== requestId,
        );
        if (draft.pendingImages.length === 0) draft.submitAfterImageAttachment = false;
        markComposerContextChanged(draft);
        renderState(rt);
    });
    if (rt.dependencies.initialDraft !== undefined) {
        rt.composer.setComposerText(rt.dependencies.initialDraft.text);
        for (const image of rt.pendingImages) {
            rt.composer.attachImageChip(image.requestId);
        }
    }
    rt.timelinePickerView = createTuiTimelinePickerView(rt.renderer);
    rt.settingsPickerView = createTuiSettingsPickerView(rt.renderer);
    rt.secretPromptView = createTuiSecretPromptView(rt.renderer);
    rt.namePromptView = createTuiNamePromptView(rt.renderer);
    rt.providerFormView = createTuiProviderFormView(rt.renderer);
    rt.requestOptionsEditorView = createTuiRequestOptionsEditorView(rt.renderer);
    rt.preferencesListView = createTuiPreferencesListView(rt.renderer);
    rt.standingNudgesView = createTuiStandingNudgesView(rt.renderer);
    rt.extensionsListView = createTuiExtensionsListView(rt.renderer);
    rt.commandPaletteView = createTuiCommandPaletteView(rt.renderer);
    rt.modelSwitcherView = createTuiModelSwitcherView(rt.renderer);
    rt.workTabView = createTuiLinesView(rt.renderer, "work-tab");
    rt.workspaceSidebarView = createTuiLinesView(
        rt.renderer,
        "workspace-sidebar",
        { railDivider: true, railPadding: 2 },
    );
    rt.searchOverlayView = createTuiLinesView(rt.renderer, "search-overlay", {
        fillHeight: true,
    });
    rt.helpView = createTuiHelpView(rt.renderer);
    rt.diagnosticsDialogView = createTuiDiagnosticsDialogView(rt.renderer, {
        scopeMenu: true,
    });
    rt.extensionsDialogView = createTuiDiagnosticsDialogView(rt.renderer, {
        id: "extensions-dialog",
        title: "Extensions",
        footerText: "Managed installs stay outside the Vera release.",
        skipFirstLine: false,
    });
    rt.doctorDialogView = createTuiDiagnosticsDialogView(rt.renderer, {
        id: "doctor-dialog",
        title: "Doctor",
        footerText: "Read-only; no processes are stopped.",
        pendingText: "checking process health…",
        emphasis: "doctor",
    });
    rt.documentDialogView = createTuiDiagnosticsDialogView(rt.renderer, {
        id: "inspect-document-dialog",
        title: "Report",
        footerText: "",
        skipFirstLine: false,
    });
    rt.permissionsConfirmView = createTuiPermissionsConfirmView(
        rt.renderer,
        rt.theme,
    );
    rt.admissionDialogView = createTuiAdmissionDialogView(rt.renderer);
    rt.sessionTrashConfirmView =
        createTuiSessionTrashConfirmView(rt.renderer);
    rt.animationsPreviewView = createTuiAnimationsPreviewView(rt.renderer);
    rt.footerEditorView = createFooterEditorView(rt.renderer);
    rt.providerForgetConfirmView =
        createTuiProviderForgetConfirmView(rt.renderer);
    rt.overridesResetConfirmView =
        createTuiOverridesResetConfirmView(rt.renderer);
    rt.approvalView = createTuiApprovalView(rt.renderer);
    rt.questionView = createTuiQuestionView(rt.renderer);
    [
        rt.timelinePickerView,
        rt.settingsPickerView,
        rt.secretPromptView,
        rt.namePromptView,
        rt.providerFormView,
        rt.requestOptionsEditorView,
        rt.preferencesListView,
        rt.standingNudgesView,
        rt.extensionsListView,
        rt.commandPaletteView,
        rt.modelSwitcherView,
        rt.helpView,
        rt.diagnosticsDialogView,
        rt.extensionsDialogView,
        rt.doctorDialogView,
        rt.documentDialogView,
        rt.permissionsConfirmView,
        rt.admissionDialogView,
        rt.sessionTrashConfirmView,
        rt.providerForgetConfirmView,
        rt.overridesResetConfirmView,
        rt.approvalView,
        rt.questionView,
    ].forEach((view) => registerDialogCard(view.box));

    rt.openInspectDocument = (document) => {
        rt.diagnosticsGeneration += 1;
        abortProviderHealthCheck(rt);
        rt.providerHealthGeneration += 1;
        rt.diagnosticsDialog = undefined;
        rt.doctorDialog = undefined;
        rt.extensionsDialog = undefined;
        rt.extensionsList = undefined;
        const renderMarkdown = typeof document.markdown === "function"
            ? document.markdown
            : undefined;
        const columns = rt.documentDialogView.contentWidth();
        rt.documentDialog = {
            title: document.title,
            text: renderMarkdown === undefined
                ? document.markdown as string
                : renderMarkdown(columns),
            footerText: [document.footerText, document.editorPath === undefined ? undefined : "Ctrl+O Open in editor", document.action === undefined ? undefined : `Ctrl+O ${document.action.label}`].filter(Boolean).join(" · "),
            ...(document.source === undefined ? {} : { source: document.source, showSource: !document.source.markdown }),
            action: document.action,
            editorPath: document.editorPath,
            onEditorClosed: document.onEditorClosed,
            onClose: document.onClose,
            copyReady: true,
            ...(renderMarkdown === undefined ? {} : { renderMarkdown }),
        };
        renderState(rt);
        focusActiveSurface(rt);
    };

    rt.commandSuggestionsText = new TextRenderable(rt.renderer, {
        id: "command-suggestions-text",
        content: "",
        fg: TUI_TEXT,
        width: "100%",
        height: "auto",
    });
    rt.commandSuggestionsBox = new BoxRenderable(rt.renderer, {
        id: "command-suggestions",
        border: false,
        position: "absolute",
        ...tuiComposerOverlayInset(rt.appearance),
        bottom: 7,
        height: 1,
        paddingTop: 1,
        backgroundColor: rt.theme.background,
        zIndex: 5,
        visible: false,
    });
    rt.commandSuggestionsBox.add(rt.commandSuggestionsText);
    rt.composer.onContentChange = () => {
        if (activeComposerContext(rt).composer === mainComposerContext(rt).composer) renderCommandSuggestions(rt);
    };

    rt.jumpMenuText = new TextRenderable(rt.renderer, {
        id: "jump-menu-text",
        content: "",
        fg: TUI_TEXT,
        width: "100%",
        height: "auto",
    });
    rt.jumpMenuBox = new BoxRenderable(rt.renderer, {
        id: "jump-menu",
        border: true,
        borderStyle: "rounded",
        borderColor: rt.theme.element,
        focusedBorderColor: rt.theme.element,
        title: " Jump ",
        position: "absolute",
        left: tuiComposerOverlayInset(rt.appearance).paddingLeft,
        width: 40,
        height: 3,
        paddingLeft: 1,
        paddingRight: 1,
        backgroundColor: rt.theme.panel,
        zIndex: 5,
        visible: false,
        onMouseDown: (event) => {
            if (rt.jumpMenu === undefined) return;
            const lines = jumpMenuLines(rt.jumpMenu, jumpMenuContentWidth(rt));
            const line = lines[event.y - rt.jumpMenuBox.y - 1];
            if (line?.rowIndex === undefined) return;
            const row = rt.jumpMenu.rows[line.rowIndex];
            if (row !== undefined) runJumpTo(rt, row);
        },
    });
    rt.jumpMenuBox.add(rt.jumpMenuText);

    rt.composerMarginRows = 2;
    rt.agentNoticeRows = 0;
    rt.jsonlCommandMode = false;

    rt.modeToastText = new TextRenderable(rt.renderer, {
        id: "mode-toast-text",
        content: "",
        fg: rt.theme.text,
        bg: rt.theme[MODE_TOAST_FILL_ROLE],
        width: "100%",
        height: 1,
        wrapMode: "none",
    });
    rt.modeToast = new BoxRenderable(rt.renderer, {
        id: "mode-toast",
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: 3,
        paddingTop: 1,
        paddingBottom: 1,
        paddingLeft: 2,
        paddingRight: 2,
        backgroundColor: rt.theme[MODE_TOAST_FILL_ROLE],
        zIndex: TOAST_Z_INDEX,
        flexShrink: 0,
        visible: false,
        onMouseDown: (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            hideModeToast(rt);
        },
    });
    rt.modeToast.add(rt.modeToastText);
    rt.modeToastVersion = 0;
    rt.modeToastCurrent = undefined;
    rt.modeToastQueue = [];
    rt.modeToastRevealed = 0;
    rt.modeToastTypeTimer = undefined;
    rt.modeToastExpireTimer = undefined;
    const {
        panel: composerBox,
        status: composerStatusText,
        rule: composerRule,
        argumentHint: slashArgumentHint,
    } = createTuiComposerPanel(rt.renderer, rt.composer, {
        marginHorizontal: rt.appearance.composerMarginHorizontal,
        paddingHorizontal: rt.appearance.composerPaddingHorizontal,
        boundaryColor: rt.appearance.composerBoundaryColor ?? rt.theme.element,
    });
    rt.composerBox = composerBox;
    rt.composerBox.onMouseDown = () => {
        setSidebarFocused(rt, false);
        mainComposerContext(rt).composer.focus();
    };
    rt.composerStatusText = composerStatusText;
    rt.subscriptionLimits = new SubscriptionLimitsPoller({
        read: rt.dependencies.readSubscriptionLimits ?? (async () => []),
        onChange: () => {
            if (rt.clientSurfaceReady && !rt.shuttingDown) renderStatus(rt);
        },
    });
    rt.composerRule = composerRule;
    rt.slashArgumentHint = slashArgumentHint;
    rt.resumeOverlay = createTuiResumeOverlayView(rt.renderer, () => {
        resumeJsonlView(rt);
    });
    rt.homeState = createHomeState(
        rt.dependencies.homeHasSessions ?? true,
        homeNeedsProvider(rt),
    );
    rt.homeCommandMode = false;
    rt.homeSessionName = undefined;
    rt.homeNameRequestId = undefined;
    rt.homeSubmitPending = false;
    rt.onboardingPromptWaiting = false;
    rt.onboardingPromptRequest = undefined;
    rt.homeView = createTuiHomeView(rt.renderer, (action) => {
        runHomeAction(rt, action);
    });
    rt.homeView.applyAppearance({
        textColor: rt.theme.text,
        mutedColor: rt.theme.muted,
        accentColor: rt.theme.accent,
        successColor: rt.theme.success,
        backgroundColor: rt.theme.background,
    });
    rt.homeView.update(rt.homeState);
    rt.onboardingWizard = undefined;
    rt.onboardingWizardTimer = undefined;
    rt.onboardingRuntimeCommand = undefined;
    rt.onboardingCatalogRefresh = undefined;
    rt.onboardingWizardView = createTuiOnboardingView(rt.renderer, (action) => {
        runOnboardingWizardAction(rt, action);
    });
    rt.onboardingWizardView.applyAppearance({
        textColor: rt.theme.text,
        mutedColor: rt.theme.muted,
        accentColor: rt.theme.accent,
        dangerColor: rt.theme.danger,
        successColor: rt.theme.success,
        backgroundColor: rt.theme.background,
    });
    rt.resumeOverlay.applyAppearance({
        marginHorizontal: rt.appearance.composerMarginHorizontal,
        paddingHorizontal: rt.appearance.composerPaddingHorizontal,
        boundaryColor: rt.appearance.composerBoundaryColor ?? rt.theme.element,
        backgroundColor: rt.theme.input ?? rt.theme.background,
        noticeColor: rt.theme.panel,
        textColor: rt.theme.text,
        mutedColor: rt.theme.muted,
        accentColor: rt.theme.accent,
    });
    setSurfaceBottomInsets(rt, rt.composerBox.height + rt.composerMarginRows);
    rt.needsYouChipWidth = 0;
    rt.composerStatusText.onMouseDown = (event) => {
        if (isWorkerFreeClient(rt.client)) return;
        if (rt.needsYouChipWidth === 0) return;
        if (event.x - rt.composerStatusText.x >= rt.needsYouChipWidth) return;
        openWorkTab(rt);
    };
    rt.composerTextRows = TUI_COMPOSER_MIN_TEXT_ROWS;
    rt.requestedComposerTextRows = TUI_COMPOSER_MIN_TEXT_ROWS;
    rt.composer.onTypedRowsChange = ((requestedRows: number) => resizeComposer(rt, requestedRows));

    rt.bodyFocus = new TuiBodyFocusController();
    rt.upper = new BoxRenderable(rt.renderer, {
        id: "upper",
        flexGrow: 1,
        flexDirection: "column",
        gap: 1,
    });
    rt.app = new BoxRenderable(rt.renderer, {
        id: "app",
        width: "100%",
        height: "100%",
        flexDirection: "column",
        backgroundColor: rt.theme.background,
        paddingTop: APP_PADDING_TOP,
        paddingBottom: APP_PADDING_BOTTOM,
        onMouseDrag: () => rt.bodyFocus.noteDrag(),
        onMouseDragEnd: () => rt.bodyFocus.noteDrag(),
        onMouseUp: () => {
            if (rt.bodyFocus.release(anyOverlayOpen(rt))) {
                closeRightPanePicker(rt);
                rt.rightPane.documentFocused = false;
                rt.sidebar.setDocumentFocused(false);
                setSidebarFocused(rt, false);
                rt.composer.focus();
            }
        },
    });
    let previousSplitWidth = 0;
    rt.sidebar = createTuiSidebar({
        renderer: rt.renderer,
        transcript: rt.upper,
        homeSurface: rt.homeView.surface,
        theme: sidebarTheme(rt),
        syntaxStyle: rt.markdownStyle,
        ...(rt.sidebarWidth === undefined ? {} : { initialWidth: rt.sidebarWidth }),
        onWidthChanged: (columns) => {
            try {
                saveTuiSidebarWidth(columns);
            } catch {
            }
            scheduleRightPaneImageResize(rt);
        },
        onSelectTab: (id) => selectRightPaneTab(rt, id),
        onCloseTab: (id) => closeRightPaneTab(rt, id),
        onAddTab: () => { void openRightPanePicker(rt); },
        onBack: () => hideRightPane(rt),
        onHide: () => hideRightPane(rt),
        onComposerFocus: () => {
            setSidebarFocused(rt, true);
            rt.composer.focus();
        },
        onPanelRelease: () => {
            if (rt.rightPane.selected?.kind === "document") {
                rt.rightPane.documentFocused = true;
                rt.sidebar.setDocumentFocused(true);
                rt.composer.focus();
                return;
            }
            if (rt.hostedSidebar.pane === undefined || anyOverlayOpen(rt)) return;
            setSidebarFocused(rt, true);
            rt.composer.focus();
            renderState(rt);
        },
        onPanelClick: () => {
            if (rt.rightPane.selected?.kind === "document") {
                rt.rightPane.documentFocused = true;
                rt.sidebar.setDocumentFocused(true);
                return;
            }
            if (rt.hostedSidebar.pane !== undefined) {
                return;
            }
            const declared = rt.clientExtensionRegistry
                ?.experimentalHostedAgentAddressing(rt.hostedSidebar.owner);
            const first = declared?.secondary ?? visibleMentions(rt)[0];
            if (first === undefined) return;
            // Already addressing someone: a second click must not stack another mention.
            if (/(?:^|\s)@\S*\s*$/.test(rt.composer.plainText)) return;
            rt.composer.setComposerText(
                rt.composer.plainText.length === 0
                    ? `@${first} `
                    : `${rt.composer.plainText} @${first} `,
            );
            setSidebarFocused(rt, true);
            rt.composer.focus();
            renderCommandSuggestions(rt);
            renderState(rt);
        },
        onLayoutChanged: () => {
            resizeRightPanePicker(rt);
            rt.statusBand.visible = !(rt.sidebar.isShown() && rt.sidebar.layout() === "sidebar")
                && !rt.approvalView.box.visible && !rt.questionView.box.visible;
            const splitWidth = rt.sidebar.layout() === "split" ? rt.sidebar.width() : 0;
            if (rt.clientSurfaceReady && previousSplitWidth !== splitWidth) {
                previousSplitWidth = splitWidth;
                renderStatus(rt);
            }
            renderJumpToBottom(rt);
            renderSidebarJump(rt);
            layoutModeToastBand(rt);
            renderCommandSuggestions(rt);
            const settings = focusedAgentState(rt).modelSettings;
            if (settings !== undefined) notifyExtensionSettings(rt, settings);
        },
    });
    const applySideComposerTheme = (draft: ReturnType<typeof mainComposerContext>) => {
        const composer = draft.composer;
        composer.backgroundColor = rt.theme.input;
        composer.focusedBackgroundColor = rt.theme.input;
        composer.textColor = rt.theme.text;
        composer.focusedTextColor = rt.theme.text;
        composer.cursorColor = rt.theme.accent;
    };
    initializeComposerContexts(rt, {
        onSubmit: () => submitPrompt(rt),
        onImagePathPaste: (_context, path) => attachPastedImage(rt, path),
        release: (requestId) => releaseDroppedImage(rt, requestId),
        onCreate: (draft) => {
            const composer = draft.composer;
            composer.currentHistoryDraft = () => ({
                text: composer.expandedText(false),
                attachmentIds: draft.pendingImages.flatMap((image) => image.id === undefined ? [] : [image.id]),
            });
            composer.onHistorySelection = (attachmentIds) => {
                for (const image of draft.pendingImages) releaseDroppedImage(rt, image.requestId);
                draft.pendingImages = attachmentIds.map((id) => ({ requestId: randomUUID(), id }));
                for (const image of draft.pendingImages) composer.attachImageChip(image.requestId);
            };
            composer.onRecallQueuedPrompt = () => withComposerContext(rt, draft, () => recallNewestQueuedPrompt(rt));
            composer.onCommandDelete = () => {
                if (composer.plainText.length === 0 || anyOverlayOpen(rt)) return false;
                composer.clearComposer();
                if (activeComposerContext(rt) === draft) renderCommandSuggestions(rt);
                renderState(rt);
                return true;
            };
            composer.onImageChipRemoved = (requestId) => {
                releaseDroppedImage(rt, requestId);
                draft.pendingImages = draft.pendingImages.filter((image) => image.requestId !== requestId);
                if (draft.pendingImages.length === 0) draft.submitAfterImageAttachment = false;
                markComposerContextChanged(draft);
                renderState(rt);
            };
            composer.onContentChange = () => {
                if (activeComposerContext(rt) === draft) renderCommandSuggestions(rt);
            };
            applySideComposerTheme(draft);
        },
    });
    rt.sidebar.setMainComposer(rt.composerBox, [rt.heldAddressText, rt.agentNoticeText]);

    /** Keep a side agent's running pair while accepting the main host's fresh global shortlist. */

    rt.upper.add(rt.transcript);
    rt.upper.add(rt.experimentalTuiHost.transcriptBottom);
    rt.app.add(rt.experimentalTuiHost.transcriptTop);
    if (rt.dependencies.startupConfigWarning !== undefined) {
        rt.app.add(createTuiConfigWarning(rt.renderer, rt.dependencies.startupConfigWarning));
    }
    rt.app.add(rt.sidebar.body);
    rt.app.add(rt.jumpToBottom);
    rt.app.add(rt.sidebarJump);
    rt.app.add(rt.modeToast);
    rt.overlayScrim = new BoxRenderable(rt.renderer, {
        id: "overlay-scrim",
        position: "absolute",
        left: 0,
        top: -APP_PADDING_TOP,
        bottom: -APP_PADDING_BOTTOM,
        width: "100%",
        backgroundColor: RGBA.fromInts(0, 0, 0, 150),
        zIndex: DIALOG_SCRIM_Z_INDEX,
        visible: false,
    });
    rt.app.add(rt.overlayScrim);
    rt.app.add(rt.experimentalTuiHost.overlay);
    rt.upper.add(rt.queuedPromptText);
    rt.app.add(rt.commandSuggestionsBox);
    rt.app.add(rt.jumpMenuBox);
    rt.app.add(rt.approvalView.box);
    rt.app.add(rt.questionView.box);
    rt.app.add(rt.timelinePickerView.box);
    rt.timelinePickerView.pointer = rowPointer(rt, (index) => {
        if (rt.timelinePicker === undefined) return;
        if (rt.timelinePicker.screen !== "select") return;
        rt.timelinePicker = { ...rt.timelinePicker, selectedIndex: index };
    });
    rt.settingsPickerView.pointer = rowPointer(rt, (index) => {
        if (rt.sessionCloseConfirm !== undefined) {
            rt.sessionCloseConfirm = { ...rt.sessionCloseConfirm, selectedIndex: index };
            return;
        }
        if (rt.settingsPicker === undefined) return;
        rt.settingsPicker = moveTuiSettingsPickerPointer(rt.settingsPicker, index);
    });
    rt.settingsPickerView.onMore = () => {
        if (rt.settingsPicker?.kind !== "model" || rt.settingsPicker.modelBrowse !== "browse") return;
        applySettingsPickerTransition(rt, handleTuiSettingsPickerKey(rt.settingsPicker, { name: "k", ctrl: true }));
    };
    rt.settingsPickerView.onBrowseAction = (modelFocus) => {
        if (rt.settingsPicker?.kind !== "model") return;
        applySettingsPickerTransition(rt, handleTuiSettingsPickerKey({ ...rt.settingsPicker, modelFocus }, { name: "enter" }));
    };
    rt.settingsPickerView.onScope = () => {
        if (rt.settingsPicker?.kind !== "model" || rt.settingsPicker.modelBrowse !== "browse") return;
        rt.settingsPicker = modelBrowseScope({ ...rt.settingsPicker, modelFocus: "scope" });
        renderState(rt);
        focusActiveSurface(rt);
    };
    rt.settingsPickerView.onSort = () => {
        if (rt.settingsPicker?.kind !== "model" || rt.settingsPicker.modelBrowse !== "browse") return;
        rt.settingsPicker = modelBrowseSort({ ...rt.settingsPicker, modelFocus: "sort" });
        renderState(rt);
        focusActiveSurface(rt);
    };
    rt.settingsPickerView.onSection = (modelFocus) => {
        if (rt.settingsPicker?.kind !== "model" || rt.settingsPicker.modelBrowse !== "browse") return;
        rt.settingsPicker = { ...rt.settingsPicker, modelFocus };
        renderState(rt);
        focusActiveSurface(rt);
    };
    rt.preferencesListView.pointer = rowPointer(rt, (index) => {
        if (rt.preferencesList === undefined) return;
        rt.preferencesList = { ...rt.preferencesList, selectedIndex: index };
    });
    rt.commandPaletteView.pointer = rowPointer(rt, (index) => {
        if (rt.commandPalette === undefined) return;
        rt.commandPalette = { ...rt.commandPalette, selectedIndex: index };
    });
    rt.modelSwitcherView.pointer = rowPointer(rt, (index) => {
        if (rt.modelSwitcher === undefined) return;
        rt.modelSwitcher = { ...rt.modelSwitcher, selectedIndex: index };
    });
    rt.helpView.pointer = rowPointer(rt, (index) => {
        if (rt.help === undefined) return;
        rt.help = pointedHelpRow(rt.help, index);
    });
    rt.diagnosticsDialogView.pointer = rowPointer(rt, (index) => {
        if (rt.diagnosticsDialog === undefined || !rt.diagnosticsMenu) return;
        rt.diagnosticsScope = index === 0 ? "session" : "vera";
        rt.diagnosticsDialog = { ...rt.diagnosticsDialog, scope: rt.diagnosticsScope };
    });
    rt.helpView.onSection = (section) => {
        if (rt.help === undefined) return;
        rt.help = { ...rt.help, focus: section };
        renderState(rt);
        focusActiveSurface(rt);
    };
    rt.approvalView.pointer = rowPointer(rt, () => {}, "digit");
    rt.questionView.pointer = rowPointer(rt, () => {}, "digit");
    rt.settingsPickerView.box.onMouseScroll = (event) => {
        const scroll = event.scroll;
        if (rt.settingsPicker === undefined || scroll === undefined) return;
        const transition = handleTuiSettingsPickerScroll(rt.settingsPicker, scroll);
        if (!transition.handled) return;
        event.preventDefault();
        event.stopPropagation();
        applySettingsPickerTransition(rt, transition);
    };
    rt.app.add(rt.settingsPickerView.surface);
    rt.app.add(rt.secretPromptView.box);
    rt.app.add(rt.namePromptView.surface);
    rt.app.add(rt.providerFormView.surface);
    rt.app.add(rt.requestOptionsEditorView.surface);
    rt.preferencesListView.box.onMouseScroll = (event) => {
        if (rt.preferencesList === undefined || event.scroll === undefined) return;
        const transition = handleTuiPreferencesListScroll(
            rt.preferencesList,
            event.scroll,
        );
        if (!transition.handled) return;
        event.preventDefault();
        event.stopPropagation();
        rt.preferencesList = transition.state;
        renderState(rt);
    };
    rt.standingNudgesView.box.onMouseScroll = (event) => {
        if (rt.standingNudges === undefined || event.scroll === undefined) return;
        if (rt.standingNudgesView.scroll(event.scroll)) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        const transition = handleTuiStandingNudgesScroll(
            rt.standingNudges,
            event.scroll,
        );
        if (!transition.handled) return;
        event.preventDefault();
        event.stopPropagation();
        rt.standingNudges = transition.state;
        renderState(rt);
    };
    rt.extensionsListView.pointer = rowPointer(rt, (index) => {
        if (rt.extensionsList === undefined) return;
        rt.extensionsList = rt.extensionsList.screen === "detail"
            ? { ...rt.extensionsList, actionIndex: index }
            : { ...rt.extensionsList, selectedIndex: index };
    });
    rt.extensionsListView.box.onMouseScroll = (event) => {
        if (rt.extensionsList === undefined || event.scroll === undefined) return;
        if (rt.extensionsListView.scroll(event.scroll)) {
            event.preventDefault();
            event.stopPropagation();
        }
    };
    rt.commandPaletteView.box.onMouseScroll = (event) => {
        if (rt.commandPalette === undefined || event.scroll === undefined) return;
        const transition = handleTuiCommandPaletteScroll(
            rt.commandPalette,
            event.scroll,
        );
        if (!transition.handled) return;
        event.preventDefault();
        event.stopPropagation();
        rt.commandPalette = transition.state;
        renderState(rt);
    };
    rt.modelSwitcherView.box.onMouseScroll = (event) => {
        if (rt.modelSwitcher === undefined || event.scroll === undefined) return;
        const transition = handleTuiModelSwitcherScroll(rt.modelSwitcher, event.scroll);
        if (!transition.handled) return;
        event.preventDefault();
        event.stopPropagation();
        rt.modelSwitcher = transition.state;
        renderState(rt);
    };
    rt.helpView.box.onMouseScroll = (event) => {
        if (rt.help === undefined || event.scroll === undefined) return;
        const transition = handleTuiHelpScroll(rt.help, event.scroll);
        if (!transition.handled) return;
        event.preventDefault();
        event.stopPropagation();
        rt.help = transition.state;
        renderState(rt);
    };
    rt.app.add(rt.preferencesListView.surface);
    rt.app.add(rt.standingNudgesView.surface);
    rt.app.add(rt.extensionsListView.box);
    rt.app.add(rt.commandPaletteView.surface);
    rt.app.add(rt.modelSwitcherView.surface);
    rt.workTabView.pointer = {
        hover: (rowId) => {
            if (rt.workTab === undefined || rt.workTab.selectedId === rowId) return;
            rt.workTab = { ...rt.workTab, selectedId: rowId };
            renderState(rt);
        },
        activate: (rowId) => {
            if (rt.workTab === undefined) return;
            const open = { ...rt.workTab, selectedId: rowId };
            rt.workTab = open;
            const action = workTabAction(open.index, rowId);
            if (action !== undefined) runWorkTabAction(rt, open, action);
        },
    };
    const railDragShield = createDragShield(rt.renderer);
    // Only the divider column takes the pointer; the rows stay display-only.
    rt.workspaceSidebarView.box.onMouseDown = (event: MouseEvent) => {
        const occupied = rt.workspaceSidebarView.railColumns();
        if (
            occupied === undefined
            || event.x !== occupied - 1
        ) return;
        event.preventDefault();
        event.stopPropagation();
        rt.workspaceRailDragging = true;
        rt.workspaceSidebarView.box.borderColor = rt.theme.accent;
        railDragShield.begin({
            drag: (column) => {
                if (rt.workspaceRailDragging) resizeWorkspaceRailAt(rt, column);
            },
            release: () => {
                if (!rt.workspaceRailDragging) return;
                rt.workspaceRailDragging = false;
                rt.workspaceSidebarView.box.borderColor = rt.theme.element;
                if (rt.workspaceRailPreferred === undefined) return;
                try {
                    saveTuiWorkspaceSidebarWidth(rt.workspaceRailPreferred);
                } catch {
                }
            },
        });
    };
    rt.searchOverlayView.pointer = {
        hover: (rowId) => {
            const selected = searchSelectionOf(rowId);
            if (rt.searchOverlay === undefined || selected === undefined) return;
            rt.searchOverlay = { ...rt.searchOverlay, selected };
            renderState(rt);
        },
        activate: (rowId) => {
            const selected = searchSelectionOf(rowId);
            if (rt.searchOverlay === undefined || selected === undefined) return;
            rt.searchOverlay = { ...rt.searchOverlay, selected };
            const action = openSelected(rt.searchOverlay);
            if (action !== undefined) runSearchOverlayAction(rt, action);
        },
    };
    rt.workTabView.box.onMouseScroll = (event) => {
        if (rt.workTab === undefined || event.scroll === undefined) return;
        const rows = rt.workTab.index.rows;
        const at = rows.findIndex((row) => row.id === rt.workTab?.selectedId);
        const next = wheelCursor(Math.max(0, at), rows.length, event.scroll);
        const selectedId = next === undefined ? undefined : rows[next]?.id;
        if (selectedId === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        rt.workTab = { ...rt.workTab, selectedId };
        renderState(rt);
    };
    rt.searchOverlayView.box.onMouseScroll = (event) => {
        if (rt.searchOverlay === undefined || event.scroll === undefined) return;
        const selections = searchSelections(rt.searchOverlay);
        const at = selections.findIndex((candidate) =>
            candidate.sessionId === rt.searchOverlay?.selected?.sessionId
            && candidate.hitIndex === rt.searchOverlay.selected.hitIndex);
        const next = wheelCursor(
            Math.max(0, at),
            selections.length,
            event.scroll,
        );
        const selected = next === undefined ? undefined : selections[next];
        if (selected === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        rt.searchOverlay = { ...rt.searchOverlay, selected };
        renderState(rt);
    };
    rt.app.add(rt.workTabView.surface);
    rt.app.add(rt.workspaceSidebarView.surface);
    rt.app.add(rt.searchOverlayView.surface);
    rt.app.add(rt.helpView.box);
    rt.app.add(rt.diagnosticsDialogView.box);
    rt.app.add(rt.extensionsDialogView.box);
    rt.app.add(rt.doctorDialogView.box);
    rt.app.add(rt.documentDialogView.box);
    rt.app.add(rt.permissionsConfirmView.box);
    rt.app.add(rt.admissionDialogView.surface);
    rt.app.add(rt.sessionTrashConfirmView.surface);
    rt.app.add(rt.animationsPreviewView.surface);
    rt.app.add(rt.footerEditorView.surface);
    rt.app.add(rt.providerForgetConfirmView.surface);
    rt.app.add(rt.overridesResetConfirmView.surface);

    rt.app.add(rt.experimentalTuiHost.footer);
    rt.app.add(rt.experimentalTuiHost.composerAdornment);
    rt.app.add(rt.dialCard);
    rt.app.add(rt.keysCardView.box);
    rt.app.add(rt.onboardingWizardView.surface);
    rt.app.add(rt.resumeOverlay.surface);
    rt.app.add(rt.statusBand);
    rt.renderer.root.add(rt.app);
    rt.renderer.root.add(railDragShield.box);
    rt.clientSurfaceReady = true;
    rt.composer.focus();
    rt.flightRecorder?.record({
        type: "focus_changed",
        surface: "main_composer",
    });
    renderStatus(rt);
    if (isHomeClient(rt.client)) void refreshHomeRestarts(rt);
    if (
        rt.appearance.sidebarOpenAtLaunch
        && rt.dependencies.listAgents !== undefined
    ) openWorkspaceSidebar(rt);

    rt.watchTerminalFocus = (chunk: Buffer | string): void => {
        const focus = parseTerminalFocusEvent(
            typeof chunk === "string" ? chunk : chunk.toString("utf8"),
        );
        if (focus !== undefined) setTerminalFocused(rt, focus === "focus_in");
    };
    process.stdin.on("data", rt.watchTerminalFocus);

    rt.stopWatchingTerminal = watchTerminalLoss(() => rt.renderer.destroy());

    rt.renderer.on(CliRenderEvents.DESTROY, () => {
        rt.stopWatchingTerminal();
        rt.flightRecorder?.record({ type: "renderer_destroyed" });
        rt.shuttingDown = true;
        closeRetainedQueueRecalls(rt);
        closeRightPanePicker(rt);
        rt.cancelReconnectBoot?.();
        cancelExtensionReveal(rt);
        rt.subscriptionLimits.stop();
        stopAutoModeAnimation(rt);
        stopModeToastTimers(rt);
        rt.renderCoalescer.stop();
        clearInterval(rt.statusTimer);
        stopUpdateChecks(rt);
        rt.stopWatchingBackgroundAgents?.();
        rt.stopWatchingBackgroundAgents = undefined;
        rt.stopWatchingWorkIndex?.();
        rt.stopWatchingWorkIndex = undefined;
        rt.stopWatchingSessionTitle?.();
        rt.stopWatchingSessionTitle = undefined;
        rt.stopWatchingSessionShow?.();
        rt.stopWatchingSessionShow = undefined;
        rt.stopWatchingStopWait?.();
        rt.stopWatchingStopWait = undefined;
        rt.stopWait = undefined;
        rt.stopWaitCard = undefined;
        rt.disposeSkillCommands();
        rt.disposeSkillCommands = () => {};
        rt.pendingSkillInvocations.clear();
        process.stdin.off("data", rt.watchTerminalFocus);
        writeTerminal(rt, FOCUS_REPORTING_OFF);
        const picker = rt.pendingExtensionPicker;
        rt.pendingExtensionPicker = undefined;
        picker?.removeAbortListener();
        picker?.resolve({ outcome: "cancelled" });
        for (const pending of rt.pendingExtensionSettings.values()) {
            pending.removeAbortListener();
            pending.reject(new Error("TUI is closing"));
        }
        rt.pendingExtensionSettings.clear();
        rt.sidebar.setComposer(undefined);
        disposeComposerContexts(rt);
        const attachedSidebars = rt.hostedSidebar.releaseAll();
        for (const attached of attachedSidebars) attached.prepareForShutdown();
        void rt.clientExtensionHost.close()
            .catch(() => undefined)
            .then(() => rt.experimentalTuiHost.close())
            .then(async () => {
                await stopClientForShutdown(rt, rt.client);
                for (const attached of attachedSidebars) {
                    if (attached.agentId !== rt.client.agentId) await stopClientForShutdown(rt, attached.client);
                }
            })
            .then(() => {
                rt.finished.resolve(
                    rt.client.agentId === undefined
                        ? {}
                        : { agentId: rt.client.agentId },
                );
            });
    });

    rt.renderCoalescer = createRenderCoalescer({
        render: (() => renderState(rt)),
        intervalMs: () => streamRenderIntervalMs(rt),
    });

    rt.renderer.on(CliRenderEvents.FRAME, () => {
        settleTranscriptScrollState(rt);
        measureMaterializedTranscriptEntries(rt);
        if (rt.pendingTranscriptAnchorPaddingClear) {
            rt.pendingTranscriptAnchorPaddingClear = false;
            renderJumpToBottom(rt);
        }
        if (
            rt.pendingSearchTarget === undefined
            && rt.historyPaging.anchor === undefined
            && !maybeSnapTranscriptWindowToTail(rt)
            && !maybeMaterializeEarlierTranscriptEntries(rt)
            && !maybeMaterializeLaterTranscriptEntries(rt)
        ) {
            maybeEvictTranscriptEntries(rt);
        }
        applyPendingHistoryScroll(rt);
        if (rt.pendingTranscriptScrollAnchor !== undefined) {
            rt.renderer.root.calculateLayout();
            applyTranscriptScrollAnchor(rt);
        }
        showSearchTarget(rt);
        maybeRequestEarlierHistory(rt);
    });

    startStatusTimer(rt);
    watchBackgroundAgents(rt, rt.dependencies.client);
    watchWorkIndex(rt, rt.dependencies.client);
    watchSessionTitle(rt, rt.dependencies.client);
    watchSessionShow(rt, rt.dependencies.client);
    watchStopWait(rt, rt.dependencies.client);
    startUpdateChecks(rt);
    writeTerminal(rt, FOCUS_REPORTING_ON);

    rt.renderer.on(CliRenderEvents.RESIZE, () => {
        rt.overlayScrim.width = rt.renderer.width;
        rt.appearance = fitTuiAppearance(rt.configuredAppearance, rt.renderer.width);
        configureDialogHeaders(rt.renderer, rt.appearance.dialogHeaderStyle);
        configureDialogSearch(rt.renderer, rt.appearance.dialogSearchStyle);
        rt.composerContentIndent = tuiComposerContentIndent(rt.appearance);
        rt.composerHorizontalInset = rt.composerContentIndent * 2;
        rt.composerBox.marginLeft = rt.appearance.composerMarginHorizontal;
        rt.composerBox.marginRight = rt.appearance.composerMarginHorizontal;
        rt.composerBox.paddingLeft = rt.appearance.composerPaddingHorizontal;
        rt.composerBox.paddingRight = rt.appearance.composerPaddingHorizontal;
        rt.resumeOverlay.applyAppearance({
            marginHorizontal: rt.appearance.composerMarginHorizontal,
            paddingHorizontal: rt.appearance.composerPaddingHorizontal,
            boundaryColor: rt.appearance.composerBoundaryColor ?? rt.theme.element,
            backgroundColor: rt.theme.input ?? rt.theme.background,
            noticeColor: rt.theme.panel,
            textColor: rt.theme.text,
            mutedColor: rt.theme.muted,
            accentColor: rt.theme.accent,
        });
        rt.dialCard.marginLeft = rt.appearance.composerMarginHorizontal;
        rt.dialCard.marginRight = rt.appearance.composerMarginHorizontal;
        rt.dialCard.paddingLeft = rt.appearance.composerPaddingHorizontal + 1;
        rt.dialCard.paddingRight = rt.appearance.composerPaddingHorizontal + 1;
        rt.keysCardView.box.marginLeft = rt.appearance.composerMarginHorizontal;
        rt.keysCardView.box.marginRight = rt.appearance.composerMarginHorizontal;
        rt.keysCardView.box.paddingLeft = rt.appearance.composerPaddingHorizontal + 1;
        rt.keysCardView.box.paddingRight = rt.appearance.composerPaddingHorizontal + 1;
        rt.statusBand.paddingLeft = rt.composerContentIndent;
        rt.statusBand.paddingRight = rt.composerContentIndent;
        const suggestionInset = tuiComposerOverlayInset(rt.appearance);
        rt.commandSuggestionsBox.left = suggestionInset.left;
        rt.commandSuggestionsBox.right = suggestionInset.right;
        rt.commandSuggestionsBox.paddingLeft = suggestionInset.paddingLeft;
        rt.commandSuggestionsBox.paddingRight = suggestionInset.paddingRight;
        rt.transcript.content.paddingLeft = rt.appearance.transcriptPaddingLeft;
        rt.transcript.wrapper.paddingRight = rt.appearance.transcriptPaddingRight;
        rt.sidebar.refit();
        scheduleRightPaneImageResize(rt);
        if (transcriptFollowsBottom(rt)) {
            rt.pendingTranscriptScrollRestore = { scrollTop: 0, atBottom: true };
        } else {
            captureTranscriptScrollAnchor(rt);
        }
        resizeComposer(rt, rt.requestedComposerTextRows);
        renderState(rt);
    });
    const clickCounter = createClickCounter();
    rt.renderer.on(CliRenderEvents.SELECTION, (clicked: Selection) => {
        const selection = expandClick(rt.renderer, clicked, clickCounter, Date.now()) ?? clicked;
        const uiRequest = focusedUiRequest(rt);
        const copyableNodes = uiRequest !== undefined
                && isToolApprovalUiRequestUpdate(uiRequest)
            ? [rt.approvalView.detailsText]
            : uiRequest !== undefined
                    && isUserQuestionUiRequestUpdate(uiRequest)
                ? [rt.questionView.detailsText]
                : rt.entryNodes;
        const quotable = [
            ...rt.state.entries.flatMap((entry, index) => {
                const node = rt.entryNodes[index];
                return node === undefined ? [] : [{
                    node,
                    speaker: entry.kind === "user" ? "you" : "agent",
                }];
            }),
            ...rt.sidebar.blocks(),
        ];
        if (
            isTranscriptSelection(selection, [
                rt.composer,
                ...copyableNodes,
                ...rt.sidebar.headers(),
                ...rt.sidebar.blocks().map((block) => block.node),
                rt.experimentalTuiHost.overlay,
                rt.experimentalTuiHost.transcriptTop,
                rt.experimentalTuiHost.transcriptBottom,
                rt.diagnosticsDialogView.box,
                rt.doctorDialogView.box,
                rt.extensionsDialogView.box,
                rt.documentDialogView.box,
            ])
        ) {
            void copyTranscriptSelection(rt, selection);
        }
        const speaker = selectionSpeaker(selection, quotable);
        const selected = speaker === undefined ? "" : selection.getSelectedText();
        if (
            visibleMentions(rt).length > 0 && speaker !== undefined
            && selected.trim().length > 0
        ) {
            rt.pendingQuote = { source: speaker, text: selected };
            if (!anyOverlayOpen(rt)) {
                rt.composer.focus();
            }
            renderState(rt);
        }
    });

    rt.renderer.keyInput.on("paste", guardInput(rt, "paste", (event: PasteEvent) => {
        if (rt.modelPrefixPending) {
            rt.modelPrefixPending = false;
            renderStatus(rt);
        }
        rt.lastIdleEscapeAt = undefined;
        const uiRequest = focusedUiRequest(rt);
        const pasted = (): string =>
            stripAnsiSequences(decodePasteBytes(event.bytes));
        if (
            rt.onboardingWizard !== undefined
            && wizardFieldIsOpen(onboardingInput(rt), rt.onboardingWizard)
        ) {
            event.preventDefault();
            event.stopPropagation();
            updateWizardSession(rt, {
                ...rt.onboardingWizard,
                key: rt.onboardingWizardView.handleFieldPaste(pasted()),
            });
            return;
        }
        if (
            uiRequest !== undefined
            && isUserQuestionUiRequestUpdate(uiRequest)
            && rt.questionView.box.visible
            && rt.questionView.handlePaste(pasted())
        ) {
            event.preventDefault();
            event.stopPropagation();
            renderState(rt);
            return;
        }
        if (
            uiRequest !== undefined
            && isToolApprovalUiRequestUpdate(uiRequest)
            && rt.approvalView.box.visible
            && rt.approvalView.handlePaste(pasted())
        ) {
            event.preventDefault();
            event.stopPropagation();
            renderState(rt);
            return;
        }
        if (rt.timelinePicker !== undefined && rt.timelinePickerView.box.visible) {
            const transition = rt.timelinePickerView.handleEditorPaste(
                rt.timelinePicker,
                pasted(),
            );
            if (transition.handled) {
                event.preventDefault();
                event.stopPropagation();
                rt.timelinePicker = transition.state;
                renderState(rt);
                return;
            }
        }
        if (rt.settingsPicker?.kind === "extension" && rt.settingsPicker.searchable) {
            event.preventDefault();
            event.stopPropagation();
            const transition = rt.settingsPickerView.handleExtensionEditorPaste(rt.settingsPicker, pasted());
            if (transition.state !== undefined) rt.settingsPicker = transition.state;
            renderState(rt);
            focusActiveSurface(rt);
            return;
        }
        if (
            rt.settingsPicker !== undefined
            && rt.settingsPicker.kind !== "extension"
            && rt.settingsPickerView.surface.visible
        ) {
            const transition = rt.settingsPickerView.handleEditorPaste(
                rt.settingsPicker,
                pasted(),
            );
            if (transition.handled) {
                event.preventDefault();
                event.stopPropagation();
                rt.settingsPicker = transition.state;
                renderState(rt);
                return;
            }
        }
        if (rt.searchOverlay !== undefined && rt.searchOverlayView.surface.visible) {
            rt.searchOverlayView.insertInputPaste(pasted());
            const transition = updateSearchOverlayText(
                rt.searchOverlay,
                rt.searchOverlayView.inputText(),
                rt.searchOverlayView.inputCursor(),
            );
            event.preventDefault();
            event.stopPropagation();
            rt.searchOverlay = transition.state;
            if (transition.action !== undefined) {
                runSearchOverlayAction(rt, transition.action);
            } else {
                renderState(rt);
            }
            return;
        }
        if (rt.modelSwitcher !== undefined && rt.modelSwitcherView.surface.visible) {
            event.preventDefault();
            event.stopPropagation();
            rt.modelSwitcher = rt.modelSwitcherView.handleEditorPaste(
                rt.modelSwitcher,
                pasted(),
            );
            renderState(rt);
            return;
        }
        if (rt.commandPalette !== undefined && rt.commandPaletteView.surface.visible) {
            event.preventDefault();
            event.stopPropagation();
            rt.commandPalette = rt.commandPaletteView.handleEditorPaste(
                rt.commandPalette,
                pasted(),
            );
            renderState(rt);
            return;
        }
        if (rt.help !== undefined && rt.helpView.box.visible && helpPageSearchable(rt.help)) {
            event.preventDefault();
            event.stopPropagation();
            rt.help = rt.helpView.handleEditorPaste(rt.help, pasted());
            renderState(rt);
            return;
        }
        if (
            rt.standingNudges !== undefined
            && rt.standingNudgesView.surface.visible
        ) {
            event.preventDefault();
            event.stopPropagation();
            const pasted = stripAnsiSequences(decodePasteBytes(event.bytes));
            const editorTransition = rt.standingNudgesView.handleEditorPaste(
                rt.standingNudges,
                pasted,
            );
            rt.standingNudges = editorTransition.handled
                ? editorTransition.state
                : handleTuiStandingNudgesPaste(rt.standingNudges, pasted);
            renderState(rt);
            return;
        }
        if (
            rt.requestOptionsEditor !== undefined
            && rt.requestOptionsEditorView.surface.visible
        ) {
            event.preventDefault();
            event.stopPropagation();
            const pasted = stripAnsiSequences(decodePasteBytes(event.bytes));
            const transition = rt.requestOptionsEditorView.handlePaste(
                rt.requestOptionsEditor,
                pasted,
            );
            rt.requestOptionsEditor = transition.state;
            renderState(rt);
            return;
        }
        if (
            rt.providerForm !== undefined
            && rt.providerFormView.surface.visible
        ) {
            event.preventDefault();
            event.stopPropagation();
            rt.providerForm = rt.providerFormView.handlePaste(
                rt.providerForm,
                stripAnsiSequences(decodePasteBytes(event.bytes)),
            );
            renderState(rt);
            return;
        }
        if (
            rt.namePrompt !== undefined
            && rt.namePromptView.surface.visible
        ) {
            event.preventDefault();
            event.stopPropagation();
            rt.namePrompt = rt.namePromptView.handlePaste(
                rt.namePrompt,
                stripAnsiSequences(decodePasteBytes(event.bytes)),
            );
            renderState(rt);
            return;
        }
        if (rt.secretPrompt === undefined) {
            // A dropped image arrives as a paste. A drag over the transcript
            // leaves focus there, so the composer's own paste handler never
            // runs; attach from here so the drop still lands.
            if (attachPastedImages(rt, pasted())) {
                event.preventDefault();
                event.stopPropagation();
            }
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        rt.secretPrompt = rt.secretPromptView.handlePaste(
            rt.secretPrompt,
            stripAnsiSequences(decodePasteBytes(event.bytes)),
        );
        renderState(rt);
    }));

    rt.renderer.keyInput.on("keypress", guardInput(rt, "keypress", (key: KeyEvent) => handleKeypress(rt, key)));
    rt.lastInputRecordAt = 0;

    rt.settingsSnapshotRetries = new WeakMap<TuiAgentClient, number>();
    rt.MAX_SETTINGS_SNAPSHOT_RETRIES = 5;

    void receiveAgentUpdates(rt);
    if (rt.client.failed !== true && (rt.client.viewOnly !== true || isHomeClient(rt.client))) {
        void loadExtensionCommands(rt);
    }
    if (rt.client.failed !== true && rt.client.viewOnly !== true) {
        requestSkillCommands(rt);
        requestSessionSettings(rt);
    } else if (isHomeClient(rt.client)) {
        requestSessionSettings(rt);
    }
    void restorePersistedAgentPane(rt);
    // The rail listing is dormant; ctrl+e opens /resume. Keep the open-at-launch
    // flag and sidebar shell, but do not paint an empty column on start.

    rt.authStorage = rt.dependencies.authStorage
        ?? createAuthStorage({
            onQuarantine(quarantinePath) {
                rt.state = appendTuiError(
                    rt.state,
                    `The old credential file could not be read and was moved to ${quarantinePath}`,
                );
                renderState(rt);
            },
        });
    if (rt.dependencies.authStorage === undefined) {
        const unreadable = unreadableAuthStoragePath();
        if (unreadable !== undefined) {
            rt.state = appendTuiError(
                rt.state,
                `${unreadable} could not be read, so no provider shows as connected. Connecting one rewrites it.`,
            );
        }
    }
    rt.connectingProviders = new Set<string>();

    rt.poolAdmissionAttempts = new Map<string, {
        readonly provider: string;
        readonly model: string;
        readonly verify: boolean;
        readonly retry: boolean;
    }>();
    rt.pendingOnboardingStep = undefined;
    rt.onboardingVerification = undefined;

    rt.themeBindings = [
        () => forEachSideComposerContext(rt, applySideComposerTheme),
        (activeTheme) => {
            applyTuiTheme(activeTheme);
            refreshDialogChrome();
            rt.experimentalTuiHost.setTheme(activeTheme);
            clearTranscriptNodes(rt);
            const retiredMarkdownStyle = rt.markdownStyle;
            rt.markdownStyle = createMarkdownStyle(activeTheme);
            repaintSidebarForTheme(rt);
            retiredMarkdownStyle.destroy();
        },
        tuiThemeProperties(rt.placeholder, { fg: "muted" }),
        ...rt.footerRows.map((row) => tuiThemeProperties(row, { fg: "muted" })),
        tuiThemeProperties(rt.app, { backgroundColor: "background" }),
        tuiThemeProperties(rt.quoteText, { fg: "muted" }),
        tuiThemeProperties(rt.heldAddressText, { fg: "muted" }),
        tuiThemeProperties(rt.queuedPromptText, { fg: "muted" }),
        tuiThemeProperties(rt.jumpToBottomText, {
            fg: "background",
            bg: "accent",
        }),
        tuiThemeProperties(rt.jumpToBottom, { backgroundColor: "accent" }),
        tuiThemeProperties(rt.sidebarJumpText, {
            fg: "background",
            bg: "accent",
        }),
        tuiThemeProperties(rt.sidebarJump, { backgroundColor: "accent" }),
        tuiThemeProperties(rt.modeToastText, {
            fg: "text",
            bg: MODE_TOAST_FILL_ROLE,
        }),
        tuiThemeProperties(rt.modeToast, { backgroundColor: MODE_TOAST_FILL_ROLE }),
        () => {
            layoutModeToastBand(rt);
        },
        tuiThemeProperties(rt.commandSuggestionsText, { fg: "text" }),
        tuiThemeProperties(rt.commandSuggestionsBox, {
            backgroundColor: "background",
        }),
        tuiThemeProperties(rt.jumpMenuText, { fg: "text" }),
        tuiThemeProperties(rt.jumpMenuBox, {
            backgroundColor: "panel",
            borderColor: "element",
            focusedBorderColor: "element",
        }),
        () => {
            if (rt.jumpMenu !== undefined) {
                renderJumpMenu(rt);
            }
        },
        tuiThemeProperties(rt.composerBox, {
            backgroundColor: "input",
            borderColor: (activeTheme) =>
                rt.appearance.composerBoundaryColor ?? activeTheme.element,
        }),
        (activeTheme) => rt.homeView.applyAppearance({
            textColor: activeTheme.text,
            mutedColor: activeTheme.muted,
            accentColor: activeTheme.accent,
            successColor: activeTheme.success,
            backgroundColor: activeTheme.background,
        }),
        (activeTheme) => rt.onboardingWizardView.applyAppearance({
            textColor: activeTheme.text,
            mutedColor: activeTheme.muted,
            accentColor: activeTheme.accent,
            dangerColor: activeTheme.danger,
            successColor: activeTheme.success,
            backgroundColor: activeTheme.background,
        }),
        (activeTheme) => rt.resumeOverlay.applyAppearance({
            marginHorizontal: rt.appearance.composerMarginHorizontal,
            paddingHorizontal: rt.appearance.composerPaddingHorizontal,
            boundaryColor: rt.appearance.composerBoundaryColor
                ?? activeTheme.element,
            backgroundColor: activeTheme.input,
            noticeColor: activeTheme.panel,
            textColor: activeTheme.text,
            mutedColor: activeTheme.muted,
            accentColor: activeTheme.accent,
        }),
        tuiThemeProperties(rt.composerStatusText, { fg: "muted" }),
        tuiThemeProperties(rt.slashArgumentHint, {
            fg: "muted",
            bg: "input",
        }),
        tuiThemeProperties(rt.composerRule, {
            borderColor: (activeTheme) =>
                rt.appearance.composerBoundaryColor ?? activeTheme.element,
        }),
        tuiThemeProperties(rt.workspaceSidebarView.box, {
            backgroundColor: tuiRecessColor,
            borderColor: (activeTheme) =>
                rt.workspaceRailDragging
                    ? activeTheme.accent
                    : activeTheme.element,
            focusedBorderColor: "element",
        }),
        tuiThemeProperties(rt.workTabView.box, { backgroundColor: "panel" }),
        tuiThemeProperties(rt.searchOverlayView.box, { backgroundColor: "panel" }),
        tuiThemeProperties(rt.composer, {
            backgroundColor: "input",
            focusedBackgroundColor: "input",
            textColor: "text",
            focusedTextColor: "text",
            cursorColor: "accent",
        }),
        tuiThemeProperties(rt.approvalView.box, { backgroundColor: "panel" }),
        () => rt.approvalView.repaint(),
        (activeTheme) => rt.permissionsConfirmView.setTheme(activeTheme),
        () => rt.questionView.repaint(),
        tuiThemeProperties(rt.timelinePickerView.box, {
            backgroundColor: "panel",
        }),
        () => {
            if (rt.timelinePicker !== undefined) {
                rt.timelinePickerView.update(rt.timelinePicker);
            }
        },
        tuiThemeProperties(rt.settingsPickerView.box, {
            backgroundColor: "panel",
        }),
        ...rt.secretPromptView.themeBindings,
        ...rt.namePromptView.themeBindings,
        ...rt.providerFormView.themeBindings,
        ...rt.requestOptionsEditorView.themeBindings,
        ...rt.preferencesListView.themeBindings,
        ...rt.standingNudgesView.themeBindings,
        tuiThemeProperties(rt.extensionsListView.box, {
            backgroundColor: "panel",
        }),
        tuiThemeProperties(rt.commandPaletteView.box, {
            backgroundColor: "panel",
        }),
        tuiThemeProperties(rt.modelSwitcherView.box, {
            backgroundColor: "panel",
        }),
        tuiThemeProperties(rt.helpView.box, { backgroundColor: "panel" }),
        tuiThemeProperties(rt.doctorDialogView.box, {
            backgroundColor: "panel",
        }),
        () => rt.doctorDialogView.repaint(),
        tuiThemeProperties(rt.diagnosticsDialogView.box, {
            backgroundColor: "panel",
        }),
        () => rt.diagnosticsDialogView.repaint(),
        tuiThemeProperties(rt.extensionsDialogView.box, {
            backgroundColor: "panel",
        }),
        () => rt.extensionsDialogView.repaint(),
        tuiThemeProperties(rt.documentDialogView.box, {
            backgroundColor: "panel",
        }),
        () => rt.documentDialogView.repaint(),
        ...rt.admissionDialogView.themeBindings,
        ...rt.sessionTrashConfirmView.themeBindings,
        ...rt.animationsPreviewView.themeBindings,
        ...rt.footerEditorView.themeBindings,
        ...rt.providerForgetConfirmView.themeBindings,
        ...rt.overridesResetConfirmView.themeBindings,
    ];

    return rt.finished.promise;

}

export function recentSessionSaveFailure(error: unknown): string {
    const detail = error instanceof Error ? error.message : String(error);
    return `Could not remember this session for vera -c: ${detail}`;
}

export function closeSessionFailure(
    reason: Extract<CloseAgentResult, { status: "rejected" }>["reason"],
): string {
    if (reason === "not_owned") {
        return "the current conversation belongs to another host";
    }
    if (reason === "not_found") {
        return "the current conversation is no longer running";
    }
    if (reason === "busy") {
        return TRASHING_REFUSAL;
    }
    return "the host could not stop the current conversation";
}

export function describeModelPatch(patch: ModelSettingsPatch): string {
    if (patch.contextLimit !== undefined) {
        return patch.contextLimit === null
            ? "Auto"
            : `${Math.round(patch.contextLimit / 1_024)}k`;
    }
    const model = patch.model === undefined
        ? undefined
        : patch.provider === undefined
        ? patch.model
        : `${patch.provider}/${patch.model}`;
    const effort = patch.reasoningEffort;
    const parts = [
        model,
        effort === undefined
            ? undefined
            : model === undefined ? effort : `at ${effort}`,
    ];
    return parts.filter((part) => part !== undefined).join(" ");
}

const OVERRIDE_FIELD_NAMES: Readonly<Record<string, string>> = {
    contextLimit: "context limit",
    compactionTriggerFraction: "compaction trigger",
    compactionTriggerTokens: "compaction trigger tokens",
    compactionTargetTokens: "compaction target tokens",
    postCompactionTargetFraction: "post-compaction target",
    summaryWordCap: "summary word cap",
    retainedUserTurns: "retained user turns",
    toolResultCeilingBytes: "tool result ceiling",
    toolResultTotalBudgetBytes: "tool result budget",
    toolResultStubAfterTurns: "stub after turns",
    toolResultAgingLevel: "aging level",
};

export function overrideChangeLabel(
    patch: OverrideSettingsPatch | null,
): string {
    if (patch === null) {
        return "every override back to its default";
    }
    const [field, value] = Object.entries(patch)[0] ?? [];
    const name = field === undefined
        ? "overrides"
        : OVERRIDE_FIELD_NAMES[field] ?? "overrides";
    return value === null || value === undefined
        ? `${name} back to its default`
        : `${name} to ${value}`;
}

export function modelPatchSubject(patch: ModelSettingsPatch): string {
    if (patch.contextLimit !== undefined) return "the context limit";
    return patch.model === undefined
        ? `the reasoning effort to ${describeModelPatch(patch)}`
        : `the model to ${describeModelPatch(patch)}`;
}

export function rejectionNotice(
    subject: string,
    reason: "invalid" | "unavailable",
): string {
    return reason === "unavailable"
        ? `Changing ${subject} is unavailable on this host`
        : `Could not change ${subject}`;
}

export function defaultModelChangeNotice(
    patch: ModelSettingsPatch,
    settings: ModelTurnSettings,
): string {
    if (patch.contextLimit !== undefined) {
        const label = settings.contextLimit === undefined
            ? "Auto"
            : `${Math.round(settings.contextLimit / 1_024)}k`;
        return `Changed the context limit to ${label}`;
    }
    const sessionOnly = isSessionOnlyEffort(settings.reasoningEffort);
    if (patch.model === undefined) {
        const effort = settings.reasoningEffort ?? "the model default";
        return sessionOnly
            ? `Changed the reasoning effort to ${effort} for this conversation only; new conversations keep their default`
            : `Changed the reasoning effort to ${effort}; new conversations will use it by default`;
    }
    const effectivePatch: ModelSettingsPatch = {
        provider: settings.provider,
        model: settings.model,
        ...(patch.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: settings.reasoningEffort }),
    };
    return sessionOnly
        ? `Changed ${modelPatchSubject(effectivePatch)}; new conversations will use the model, but ${settings.reasoningEffort} applies to this conversation only`
        : `Changed ${modelPatchSubject(effectivePatch)}; new conversations will use it by default`;
}
