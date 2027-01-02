import type { IncludedExperimentalSettings } from "../../../src/extensions/included-state.ts";
import type { ModeToastItem } from "./notices.ts";
import type { TuiLiveReasoningRows } from "../theme-preference.ts";
import type { LiveReasoningCache } from "../thinking-window.ts";
import type { ImportedSessionSummary } from "../../../src/host/agent-registry/support.ts";
import type { VeraConfig, VeraExtensionConfig } from "../../../src/config.ts";
import type { HostExtensionLoadFailure } from "../../../src/host/extension-load-failures-client.ts";
import type { ModelSettingsPatch, ModelTurnSettings } from "../../../src/engine/model-settings.ts";
import type { AgentCatalogUpdate, AgentUpdate, UiRequestUpdate } from "../../../src/engine/protocol.ts";
import type { ClientExtensionRegistry } from "../../../src/extensions/client-registry.ts";
import type { DirectClientExtension } from "../../../src/extensions/client.ts";
import type { ExtensionCommandDescriptor } from "../../../src/extensions/commands.ts";
import type { WorkIndexSnapshot } from "../../../src/host/work-index.ts";
import type { AuthStorage } from "../../../src/providers/auth-storage.ts";
import type { VeraExperimentalTuiDocument } from "../../../src/sdk/experimental-tui.ts";
import type { VeraClientModelSettingsUpdateResult, VeraClientOneshotResult, VeraClientPickerResult, VeraExtensionDisposer } from "../../../src/sdk/extensions.ts";
import type { StandingNudge } from "../../../src/standing-nudges.ts";
import type { TuiAnimationLevel } from "../activity-bar.ts";
import type { FooterLayout } from "../footer-layout.ts";
import type { TuiKeysCardView } from "../keys-card.ts";
import type { FooterEditorState } from "../footer-editor.ts";
import type { FooterEditorView } from "../footer-editor-view.ts";
import type { TuiActivityAnimation } from "../activity-pulse.ts";
import type { TuiAdmissionDialogState, TuiAdmissionDialogView } from "../admission-dialog.ts";
import type { TuiAgentClient } from "../agent-client.ts";
import type { TuiStopWait, TuiStopWaitCard } from "../stop-wait.ts";
import type { TuiUpdateRuntime } from "../update-state.ts";
import type { TuiAppearance } from "../appearance.ts";
import type { TuiApprovalView } from "../approval.ts";
import type { TuiBodyFocusController } from "../body-focus.ts";
import type { TuiClientExtensionHostController } from "../client-extension-host.ts";
import type { TuiCommandPaletteState, TuiCommandPaletteView } from "../command-palette.ts";
import type { TuiModelSwitcherState, TuiModelSwitcherView } from "../model-switcher.ts";
import type { TuiCommandRegistry } from "../commands.ts";
import type { TuiComposer } from "../composer.ts";
import type { TuiDiagnosticsDialogState, TuiDiagnosticsDialogView } from "../diagnostics-dialog.ts";
import type { TuiClientExtensionReloadSnapshot, TuiDiagnosticsScope } from "../diagnostics.ts";
import type { DialStripState } from "../dials.ts";
import type { TuiExperimentalHost } from "../experimental-tui-host.ts";
import type { TuiFlightRecorder } from "../flight-recorder.ts";
import type { TuiHelpState, TuiHelpView } from "../help.ts";
import type { HomeClientOptions } from "../home-client.ts";
import type { HomeState, TuiHomeView } from "../home-screen.ts";
import type { TuiOnboardingView } from "../onboarding-screen.ts";
import type { WizardSession } from "../onboarding-wizard.ts";
import type { HistoryPaging } from "../history-paging-state.ts";
import type { PendingExtensionReveal } from "./extension-reveal.ts";
import type { TuiPromptOrigin } from "./prompt-routing.ts";
import type { ReconnectBudget } from "./reconnect-budget.ts";
import type { ReconnectBootQuestion } from "./reconnect-boot.ts";
import type { RuntimeCommand } from "./outrider-ops.ts";
import type { TuiHostedAgentSurface } from "../hosted-agent-surface.ts";
import type { TuiHostedPanePersistence } from "../hosted-pane-persistence.ts";
import type { TuiHostedSidebarAgent } from "../hosted-sidebar-agent.ts";
import type { JumpMenuState } from "../jump.ts";
import type { LinesView } from "../lines-view.ts";
import type { TuiDependencies, TuiExit } from "../main.ts";
import type { TuiNamePromptState, TuiNamePromptView } from "../name-prompt.ts";
import type { TuiPermissionsConfirmView } from "../permissions-confirm.ts";
import type { TuiPreferencesListState, TuiPreferencesListView } from "../preferences-list.ts";
import type { TuiProviderForgetConfirmView } from "../provider-forget-confirm.ts";
import type {
    TuiOverridesConfirm,
    TuiOverridesResetConfirmView,
} from "../overrides-reset-confirm.ts";
import type { ProviderHealthStatus } from "../provider-health.ts";
import type { TuiQuestionView } from "../question.ts";
import type { TuiQuote } from "../quote.ts";
import type { RenderCoalescer } from "../render-coalescer.ts";
import type { TuiRequestOptionsEditorState, TuiRequestOptionsEditorView } from "../request-options-editor.ts";
import { createTuiResumeOverlayView } from "../resume-overlay.ts";
import type { SearchOverlayState } from "../search-overlay.ts";
import type { TuiSecretPromptState, TuiSecretPromptView } from "../secret-prompt.ts";
import type { TuiAnimationsPreviewView } from "../animations-preview.ts";
import type { TuiTurnMeter } from "../turn-meter.ts";
import type { TuiSessionTrashConfirmView } from "../session-trash-confirm.ts";
import type { TuiAnySettingsPickerState, TuiLocalRuntimeStatus, TuiProviderFormState, TuiProviderFormView, TuiSettingsPickerState, TuiSettingsPickerView } from "../settings-picker.ts";
import type { TuiSidebar } from "../sidebar.ts";
import type { TuiRightPaneState } from "../right-pane-state.ts";
import type { TuiExtensionsListState, TuiExtensionsListView } from "../extensions-list.ts";
import type { TuiStandingNudgesState, TuiStandingNudgesView } from "../standing-nudges.ts";
import type { SubscriptionLimitsPoller } from "../subscription-limits.ts";
import type { TuiState, TuiTranscriptEntry } from "../state.ts";
import type { TuiThemeBinding } from "../theme-bindings.ts";
import type { TuiTheme, TuiThemeName } from "../theme.ts";
import type { TuiTimelinePickerState, TuiTimelinePickerView } from "../timeline-picker.ts";
import type { TuiTipState } from "../tips-store.ts";
import type { WorkTabState } from "../work-tab.ts";
import type { WorkspaceSidebarState } from "../workspace-sidebar.ts";
import type { BoxRenderable, CliRenderer, MarkdownRenderable, Renderable, ScrollBoxRenderable, SyntaxStyle, TextBufferRenderable, TextRenderable, TextTableRenderable } from "@opentui/core";
import type { AsyncLocalStorage } from "node:async_hooks";

export type TuiAgentCatalog = {
    readonly selected: string;
    readonly agents: AgentCatalogUpdate["agents"];
    readonly notices: readonly string[];
};
export type TuiAgentCatalogRow = AgentCatalogUpdate["agents"][number];

export interface PoolChangeUndo {
    readonly action: "add" | "remove";
    readonly provider: string;
    readonly model: string;
    readonly poolName?: string;
}

export interface TuiImportedSession {
    readonly agentId: string;
    readonly facts: ImportedSessionSummary;
}

export interface TuiTranscriptTextAnchor {
    readonly kind: "text";
    readonly node: TextBufferRenderable;
    readonly line: number;
    readonly column: number;
}

export interface TuiTranscriptTableAnchor {
    readonly kind: "table";
    readonly node: TextTableRenderable;
    readonly row: number;
}

export type TuiTranscriptSourceAnchor = TuiTranscriptTextAnchor | TuiTranscriptTableAnchor;

export interface TuiTranscriptResizeAnchor {
    readonly index: number;
    readonly entries: readonly TuiTranscriptEntry[];
    readonly source: TuiTranscriptTextAnchor;
}

export interface ExtensionInvocation {
    readonly target: TuiAgentClient;
    readonly conversationGeneration: number;
}

export interface TuiPendingSearchTarget {
    readonly sessionId: string;
    readonly entryId: string;
    readonly exactEntryId?: string;
    readonly onRevealed?: (revealed: boolean) => void;
}

export interface TuiRuntime {
    dependencies: TuiDependencies;
    client: TuiAgentClient;
    homeClientOptions: HomeClientOptions;
    flightRecorder: TuiFlightRecorder | undefined;
    configuredAppearance: TuiAppearance;
    renderer: CliRenderer;
    appearance: TuiAppearance;
    composerContentIndent: number;
    composerHorizontalInset: number;
    entrySpacing: { message: number; toolGroup: number; };
    copyText: (text: string) => Promise<void>;
    sessionTitle: string | undefined;
    sessionHandle?: string;
    sessionParentId: string | undefined;
    importedSession: TuiImportedSession | undefined;
    mainHeaderVisible: boolean;
    sidebarSessionTitle: string | undefined;
    sidebarHeaderVisible: boolean;
    themeName: TuiThemeName;
    activityAnimation: TuiActivityAnimation;
    animationLevel: TuiAnimationLevel;
    liveReasoningRows: TuiLiveReasoningRows;
    turnMeter: TuiTurnMeter;
    activityAnimationInterval: number | undefined;
    activityAnimationWidth: number | undefined;
    sidebarWidth: number | undefined;
    hostedPanePersistence: TuiHostedPanePersistence;
    theme: TuiTheme;
    state: TuiState;
    appendTranscriptRenderable: (
        node: Renderable,
    ) => VeraExtensionDisposer;
    openInspectDocument: (
        document: VeraExperimentalTuiDocument,
    ) => void;
    shuttingDown: boolean;
    clientSurfaceReady: boolean;
    transcriptSeeded: boolean;
    pendingTranscriptReseed: boolean;
    reconnectHistoryPending: boolean;
    pendingReconnectNotice?: string;
    reconnectBootQuestion?: ReconnectBootQuestion;
    cancelReconnectBoot?: () => void;
    deferredKeymapNotices: string[];
    pendingBackNotice: string | undefined;
    pendingSessionSwitchNotice: string | undefined;
    experimentalTuiHost: TuiExperimentalHost;
    connectionFailed: boolean;
    connectionFailure: string | undefined;
    hostBuildRefusal: { readonly hostBuildId: string | undefined } | undefined;
    hostReconnectAttempted: boolean;
    hostReconnectBudget?: ReconnectBudget;
    /** Retries spent waiting for a busy host before a manual reconnect. */
    hostBusyReconnectAttempts?: number;
    hostReconnectProbeId?: string;
    hostReconnectProbe?: { readonly client: TuiAgentClient };
    agentFailedThisAttachment: boolean;
    statusNotice: string | undefined;
    statusNoticeVersion: number;
    modelPrefixPending?: boolean;
    quitArmed?: boolean;
    /** The exit was asked for by the detach chord: release the attachment with keep_running instead of stopping it. */
    keepRunningOnExit?: boolean;
    requestedModelChanges: Map<string, { readonly subject: string; readonly patch: ModelSettingsPatch; readonly target: TuiAgentClient; }>;
    requestedPermissionChanges: Map<string, string>;
    abortRequested: boolean;
    pendingUiRequest: UiRequestUpdate | undefined;
    queuedUiRequests: UiRequestUpdate[];
    activeConfigurationRequest: {
        readonly requestId: string;
        readonly target: TuiAgentClient;
    } | undefined;
    queuedConfigurationRequests: Array<{
        readonly request: UiRequestUpdate;
        readonly target: TuiAgentClient;
    }>;
    followTranscriptAfterUiRequest: boolean;
    timelinePicker: TuiTimelinePickerState | undefined;
    settingsPicker: TuiAnySettingsPickerState | undefined;
    settingsPickerAgent: TuiAgentClient | undefined;
    // Which ceiling each attached chat resolves with, filled from the host's model settings.
    contextScopes?: Map<string, "coordinator" | "global">;
    pendingExtensionPicker: {
        readonly resolve: (result: VeraClientPickerResult) => void;
        readonly reject: (error: unknown) => void;
        readonly removeAbortListener: () => void;
    } | undefined;
    pendingExtensionSettings: Map<string, { readonly target: TuiAgentClient; readonly resolve: (result: VeraClientModelSettingsUpdateResult) => void; readonly reject: (error: unknown) => void; readonly removeAbortListener: () => void; }>;
    extensionSettingsListeners: Set<(settings: NonNullable<ModelTurnSettings | undefined>) => void>;
    extensionAgentTarget: AsyncLocalStorage<ExtensionInvocation>;
    clientExtensionRegistry: ClientExtensionRegistry | undefined;
    keybindingOverlay: Readonly<Record<string, readonly string[]>>;
    announcedKeymapNotices: Set<string>;
    dialStrip: DialStripState | undefined;
    autoModeAnimationStartedAt: number | undefined;
    autoModeAnimationTimer: ReturnType<typeof setInterval> | undefined;
    agentCatalog: TuiAgentCatalog | undefined;
    dismissedComposeSuggesters: Set<string>;
    pendingAgentCatalogs: Map<string, (catalog: TuiAgentCatalog | undefined) => void>;
    pendingSkillInvocations: Map<string, {
        readonly prompt: string;
        readonly origin: TuiPromptOrigin;
        readonly clearedRevision: number;
    }>;
    messageInterceptPending: boolean;
    secretPrompt: TuiSecretPromptState | undefined;
    extensionSecretPrompt?: (value?: string) => void;
    namePrompt: TuiNamePromptState | undefined;
    providerForm: TuiProviderFormState | undefined;
    requestOptionsEditor: TuiRequestOptionsEditorState | undefined;
    preferencesList: TuiPreferencesListState | undefined;
    standingNudges: TuiStandingNudgesState | undefined;
    standingNudgesProfileDirectory: string;
    standingNudgeRules: readonly StandingNudge[];
    preferencesListParent: TuiSettingsPickerState | undefined;
    extensionsList: TuiExtensionsListState | undefined;
    commandPalette: TuiCommandPaletteState | undefined;
    modelSwitcher: TuiModelSwitcherState | undefined;
    workTab: WorkTabState | undefined;
    workspaceSidebar: WorkspaceSidebarState | undefined;
    workspaceRailPreferred: number | undefined;
    workspaceRail: number | undefined;
    workspaceRailDragging: boolean;
    workspaceRailLaidOut: number | undefined;
    workspaceRailLaidOutColumns: number | undefined;
    workspaceSidebarDrawn: string | undefined;
    workspacePinnedIds: readonly string[];
    searchOverlay: SearchOverlayState | undefined;
    workIndex: WorkIndexSnapshot | undefined;
    jumpMenu: JumpMenuState | undefined;
    backOriginId: string | undefined;
    backOriginTitle: string | undefined;
    terminalFocused: boolean;
    stopWatchingWorkIndex: (() => void) | undefined;
    stopWatchingSessionTitle: (() => void) | undefined;
    stopWatchingSessionShow: (() => void) | undefined;
    stopWait: TuiStopWait | undefined;
    stopWaitCard: TuiStopWaitCard | undefined;
    stopWatchingStopWait: (() => void) | undefined;
    // Set when a stop wait clears as "stopped", so a later connection loss reads as a planned stop.
    plannedHostStop: boolean | undefined;
    // Set once the host reports a restart; the notice shows until the TUI exits or reconnects.
    relaunching: boolean | undefined;
    // The worker and this attachment are alive, but no resident host answers.
    hostLost: boolean;
    hostRecoveryInFlight: boolean;
    update: TuiUpdateRuntime | undefined;
    searchRequest: number;
    pendingSearchTarget: TuiPendingSearchTarget | undefined;
    pendingExtensionReveal: PendingExtensionReveal | undefined;
    searchLanding: {
        readonly sessionId: string;
        readonly entryId: string;
        readonly exactEntryId?: string;
    } | undefined;
    help: TuiHelpState | undefined;
    diagnosticsDialog: TuiDiagnosticsDialogState | undefined;
    documentDialog: (TuiDiagnosticsDialogState & {
        readonly editorPath?: string;
        readonly onEditorClosed?: () => void | Promise<void>;
        readonly onClose?: () => void;
        readonly action?: import("../../../src/sdk/experimental-tui.ts").VeraExperimentalTuiDocumentAction;
        readonly renderMarkdown?: (columns: number) => string;
    }) | undefined;
    diagnosticsScope: TuiDiagnosticsScope;
    diagnosticsMenu: boolean;
    diagnosticsSessionPath: string | undefined;
    diagnosticsSessionIdentity: string | undefined;
    diagnosticsWorkerPid: number | undefined;
    diagnosticsSupervisorPid: number | undefined;
    diagnosticsProcessMemory: ReadonlyMap<number, number>;
    diagnosticsSessionPathResolved: boolean;
    diagnosticsGeneration: number;
    diagnosticsReportWidth: number | undefined;
    providerHealth: ProviderHealthStatus;
    providerHealthAbort: AbortController | undefined;
    providerHealthGeneration: number;
    doctorDialog: TuiDiagnosticsDialogState | undefined;
    doctorInspectionGeneration: number;
    extensionsDialog: TuiDiagnosticsDialogState | undefined;
    hostExtensionCommands: readonly ExtensionCommandDescriptor[];
    disposeHostExtensionCommands: () => void;
    extensionCommandsGeneration: number;
    extensionCommandsLoaded: boolean;
    extensionCommandsLoadClient: TuiAgentClient | undefined;
    extensionCommandsLoadPromise: Promise<boolean> | undefined;
    disposeSkillCommands: () => void;
    skillCatalogRequestId: string | undefined;
    announcedSkillCommandNotices: Set<string>;
    confirmingFullAccess: boolean;
    confirmingFullAccessAgent: TuiAgentClient | undefined;
    pendingPoolName: {
        readonly requestId: string;
        readonly provider: string;
        readonly model: string;
        readonly label: string;
    } | undefined;
    pendingPoolChanges: Map<string, PoolChangeUndo>;
    pendingPoolUndos: Map<string, { readonly undo: PoolChangeUndo; readonly completesOnSettings: boolean; }>;
    poolChangeUndo: PoolChangeUndo | undefined;
    admissionDialog: TuiAdmissionDialogState | undefined;
    catalogRefreshes: Map<string, string>;
    catalogRefreshSweep: {
        readonly queue: readonly string[];
        index: number;
        readonly results: {
            provider: string;
            before: number;
            after?: number;
            reason?: string;
        }[];
        requestId?: string;
    } | undefined;
    modelVerification?: import("../model-verification.ts").VerificationRun;
    poolVerifySweep: {
        readonly queue: readonly { readonly provider: string; readonly model: string }[];
        readonly total: number;
        index: number;
        answered: number;
        requestId?: string;
    } | undefined;
    admissionReturnPicker: TuiSettingsPickerState | undefined;
    sessionTrashCandidate: {
        readonly sessionId: string;
        readonly label: string;
    } | undefined;
    sessionTrashPending: boolean;
    sessionCloseConfirm: TuiSettingsPickerState | undefined;
    animationsPreviewOpen: boolean;
    providerForgetCandidate: {
        readonly providerId: string;
        readonly label: string;
        readonly pane: TuiSettingsPickerState | undefined;
    } | undefined;
    /** A reset or a cautioned pick waiting on an answer. Undefined when nothing is. */
    overridesConfirm: TuiOverridesConfirm | undefined;
    commandSuggestionIndex: number;
    commandSuggestionMoved: boolean;
    argumentSuggestions: readonly string[];
    extensionMentions: readonly string[];
    extensionAddressee: string | undefined;
    workingSince: number | undefined;
    phaseSince: number | undefined;
    // Restarts each time a request goes out; the strip reads it, thought timing does not.
    quietSince: number | undefined;
    activity: string;
    // True once reasoning tokens arrive; until then a short "thinking" phase means waiting on the model.
    reasoning: boolean;
    themeApplicationVersion: number;
    pendingThemePreview: ReturnType<typeof setTimeout> | undefined;
    clientGeneration: number;
    // Bumps only when agentId changes. clientGeneration covers every reattach.
    conversationGeneration: number;
    historyPaging: HistoryPaging;
    composeSurfaceGeneration: number;
    resumeListVersion: number;
    importListVersion: number;
    promptSubmitting: boolean;
    preparingFiles?: boolean;
    sessionSwitchPending: boolean;
    sessionSwitchActivity: string;
    sessionSwitchStartedAt: number | undefined;
    sessionSwitchOperation: string | undefined;
    sessionSwitchBufferedUpdates: AgentUpdate[];
    sessionSwitchClearingMain: boolean;
    extensionCommandPending: boolean;
    clientExtensionReloadPending: boolean;
    hostExtensionLoadFailures: readonly HostExtensionLoadFailure[];
    clientExtensionReload: TuiClientExtensionReloadSnapshot;
    extensionCommandActivity: string | undefined;
    sidebarPromptSubmitting: boolean;
    extensionCommandsLoading: boolean;
    skillCommandsLoading: boolean;
    runningBackgroundAgents: number;
    // Host-wide, unlike runningBackgroundAgents, which counts this conversation's children.
    hostRunningBackgroundAgents: number;
    runningBackgroundAgentNames: readonly string[];
    currentAgentHasParent: boolean;
    stopWatchingBackgroundAgents: (() => void) | undefined;
    pendingSessionRename: {
        readonly requestId: string;
        readonly commandText?: string;
        readonly origin?: TuiPromptOrigin;
        readonly clearedRevision?: number;
    } | undefined;
    pendingSidebarSessionRename: {
        readonly requestId: string;
        readonly commandText?: string;
        readonly client?: TuiAgentClient;
        readonly origin?: TuiPromptOrigin;
        readonly clearedRevision?: number;
    } | undefined;
    pendingOneshots: Map<string, { readonly resolve: (result: VeraClientOneshotResult) => void; readonly reject: (reason: Error) => void; }>;
    hostedSidebar: TuiHostedSidebarAgent;
    rightPane: TuiRightPaneState;
    rightPaneDirectory?: string;
    rightPaneDocumentNode: Renderable | undefined;
    submitAfterImageAttachment: boolean;
    pendingQueueRecall: string | undefined;
    pendingImages: Array<{
        requestId: string;
        path?: string;
        id?: string;
        name?: string;
    }>;
    droppedImageReleases: Map<string, () => Promise<void>>;
    finished: { promise: Promise<TuiExit>; resolve: (value?: TuiExit | PromiseLike<TuiExit> | undefined) => void; reject: (reason?: any) => void; };
    disabledIncludedExtensions: readonly string[];
    experimental?: IncludedExperimentalSettings;
    commandRegistry: TuiCommandRegistry;
    configuredClientExtensions: readonly VeraExtensionConfig[];
    hostedAgentSurface: TuiHostedAgentSurface;
    startConfiguredClientExtensionHost: (signal: AbortSignal, extensions?: readonly VeraExtensionConfig[], failureSink?: string[]) => Promise<ClientExtensionRegistry>;
    clientExtensionHost: TuiClientExtensionHostController;
    directClientExtensions: readonly DirectClientExtension[];
    markdownStyle: SyntaxStyle;
    transcript: ScrollBoxRenderable;
    transcriptEntryOwner?: TuiRuntime;
    JUMP_TO_BOTTOM_LABEL: string;
    jumpToBottomText: TextRenderable;
    jumpToBottom: BoxRenderable;
    SIDEBAR_JUMP_LABEL: " ↓ Jump to bottom ";
    sidebarJumpText: TextRenderable;
    sidebarJump: BoxRenderable;
    placeholder: TextRenderable;
    transcriptWorking: TextRenderable;
    transcriptWindowTopSpacer: BoxRenderable;
    transcriptWindowBottomSpacer: BoxRenderable;
    entryNodes: (TextRenderable | MarkdownRenderable | BoxRenderable)[];
    entryNodeKinds: TuiTranscriptEntry["kind"][];
    entryNodeSources: WeakMap<BoxRenderable | TextRenderable | MarkdownRenderable, TuiTranscriptEntry>;
    materializedEntryStart: number;
    materializedEntryEnd: number;
    measuredEntryRows: number[];
    measuredEntryRowsWidth: number;
    /** Row estimates for thinking entries that are outside the materialized window. */
    reasoningRowCaches?: Map<number, LiveReasoningCache>;
    pendingTranscriptScrollRestore: {
        readonly scrollTop: number;
        readonly atBottom: boolean;
    } | undefined;
    transcriptAnchorPadding: number;
    transcriptAnchorSpacer: BoxRenderable;
    pendingTranscriptAnchorPaddingClear: boolean;
    transcriptResizeAnchor: TuiTranscriptResizeAnchor | undefined;
    pendingTranscriptScrollAnchor: {
        readonly index: number;
        readonly offset: number;
        readonly width: number;
        readonly height: number;
        readonly minimumScrollHeight?: number;
        readonly source?: TuiTranscriptSourceAnchor;
    } | undefined;
    sidebarEntryNodes: (
        TextRenderable | MarkdownRenderable | BoxRenderable
    )[];
    sidebarEntryNodeKinds: TuiTranscriptEntry["kind"][];
    sidebarEntryGeneration: number;
    dialCardTitle: TextRenderable;
    dialCardHint: TextRenderable;
    dialCard: BoxRenderable;
    workspaceBranch: { current(): string | undefined; stop(): void; };
    statusBand: BoxRenderable;
    footerLayout: FooterLayout;
    keysCardOpen: boolean;
    keysCardView: TuiKeysCardView;
    footerEditor: FooterEditorState | undefined;
    footerEditorParent: TuiSettingsPickerState | undefined;
    footerEditorView: FooterEditorView;
    // One per possible row; the layout's row count decides how many show.
    footerRows: TextRenderable[];
    tipsConfig: VeraConfig | undefined;
    tipsEnabled: boolean;
    tipState: TuiTipState;
    composerTip: string | undefined;
    workingLastRender: boolean;
    pickerTipKind: string | undefined;
    switchTipTurn: number;
    switchTipShown: boolean;
    composerTipText: TextRenderable;
    pendingQuote: TuiQuote | undefined;
    quoteText: TextRenderable;
    heldAddressText: TextRenderable;
    agentNoticeText: TextRenderable;
    queuedPromptText: TextRenderable;
    composer: TuiComposer;
    timelinePickerView: TuiTimelinePickerView;
    settingsPickerView: TuiSettingsPickerView;
    secretPromptView: TuiSecretPromptView;
    namePromptView: TuiNamePromptView;
    providerFormView: TuiProviderFormView;
    requestOptionsEditorView: TuiRequestOptionsEditorView;
    preferencesListView: TuiPreferencesListView;
    standingNudgesView: TuiStandingNudgesView;
    extensionsListView: TuiExtensionsListView;
    commandPaletteView: TuiCommandPaletteView;
    modelSwitcherView: TuiModelSwitcherView;
    workTabView: LinesView;
    workspaceSidebarView: LinesView;
    searchOverlayView: LinesView;
    helpView: TuiHelpView;
    diagnosticsDialogView: TuiDiagnosticsDialogView;
    extensionsDialogView: TuiDiagnosticsDialogView;
    doctorDialogView: TuiDiagnosticsDialogView;
    documentDialogView: TuiDiagnosticsDialogView;
    permissionsConfirmView: TuiPermissionsConfirmView;
    admissionDialogView: TuiAdmissionDialogView;
    sessionTrashConfirmView: TuiSessionTrashConfirmView;
    animationsPreviewView: TuiAnimationsPreviewView;
    providerForgetConfirmView: TuiProviderForgetConfirmView;
    overridesResetConfirmView: TuiOverridesResetConfirmView;
    approvalView: TuiApprovalView;
    questionView: TuiQuestionView;
    commandSuggestionsText: TextRenderable;
    commandSuggestionsBox: BoxRenderable;
    jumpMenuText: TextRenderable;
    jumpMenuBox: BoxRenderable;
    composerMarginRows: number;
    appliedComposerMarginRows?: number;
    agentNoticeRows: number;
    resumeOverlay: ReturnType<typeof createTuiResumeOverlayView>;
    jsonlCommandMode: boolean;
    modeToastText: TextRenderable;
    modeToast: BoxRenderable;
    modeToastVersion: number;
    modeToastCurrent: ModeToastItem | undefined;
    modeToastQueue: ModeToastItem[];
    modeToastRevealed: number;
    modeToastTypeTimer: NodeJS.Timeout | undefined;
    modeToastExpireTimer: NodeJS.Timeout | undefined;
    verificationConsole: {
        readonly requestId: string;
        readonly subject: string;
    } | undefined;
    composerBox: BoxRenderable;
    composerStatusText: TextRenderable;
    subscriptionLimits: SubscriptionLimitsPoller;
    composerRule: BoxRenderable;
    slashArgumentHint: TextRenderable;
    homeState: HomeState;
    homeCommandMode: boolean;
    homeTypedText: string | undefined;
    /** A name set with /rename before any conversation exists. It goes to the conversation that starts next. */
    homeSessionName: string | undefined;
    /** A reasoning level set with /effort before any conversation exists. It goes to the conversation that starts next. */
    homeReasoningEffort: string | undefined;
    /** The rename request sent for that name, so its reply is matched without blocking the first prompt. */
    homeNameRequestId: string | undefined;
    /** A prompt that reached submit with no provider behind it. It sits in the composer until the gates close. */
    onboardingPromptWaiting: boolean;
    /** The model-settings request the waiting prompt runs on, once onboarding has asked for it. */
    onboardingPromptRequest: string | undefined;
    homeSubmitPending: boolean;
    homeView: TuiHomeView;
    /** The first-run wizard, open only while a gate is still shut. */
    onboardingWizard: WizardSession | undefined;
    onboardingWizardView: TuiOnboardingView;
    onboardingWizardTimer: NodeJS.Timeout | undefined;
    needsYouChipWidth: number;
    composerTextRows: number;
    requestedComposerTextRows: number;
    bodyFocus: TuiBodyFocusController;
    upper: BoxRenderable;
    app: BoxRenderable;
    sidebar: TuiSidebar;
    overlayScrim: BoxRenderable;
    watchTerminalFocus: (chunk: Buffer | string) => void;
    stopWatchingTerminal: () => void;
    renderCoalescer: RenderCoalescer;
    statusTimer: NodeJS.Timeout;
    /** The interval the running status timer was started with. */
    statusTimerInterval: number;
    lastIdleEscapeAt: number | undefined;
    lastInputRecordAt: number;
    lastComposerEnterRecordAt?: number;
    settingsSnapshotRetries: WeakMap<TuiAgentClient, number>;
    MAX_SETTINGS_SNAPSHOT_RETRIES: 5;
    recordedFocusSurface: string | undefined;
    authStorage: AuthStorage;
    connectingProviders: Set<string>;
    poolAdmissionAttempts: Map<string, { readonly provider: string; readonly model: string; readonly verify: boolean; readonly retry: boolean; }>;
    pendingOnboardingStep: { readonly provider: string; readonly requestId?: string } | undefined;
    /** The catalog refresh the model step has out, so its answer is told apart from every other one. */
    onboardingCatalogRefresh: string | undefined;
    /** The one real request that decides whether the last gate is clear. */
    onboardingVerification: { readonly requestId: string; readonly provider: string; readonly model: string; readonly controller?: AbortController; } | undefined;
    /** The install or start the wizard has out, held so a key can stop it. */
    onboardingRuntimeCommand: RuntimeCommand | undefined;
    /** What the local runtime was last seen doing. Read when the provider screen opens and after anything Vera asks of it. */
    localRuntime: TuiLocalRuntimeStatus | undefined;
    /** The lifecycle command Vera has out against the local runtime. One at a time, so a second press cannot stack another on it. */
    localRuntimeCommand: { stop(): void } | undefined;
    /** The last line a lifecycle command put in the status area, so the same one is not said twice. */
    localRuntimeNotice: string | undefined;
    themeBindings: readonly TuiThemeBinding[];
}
