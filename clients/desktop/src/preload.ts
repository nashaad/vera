import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";

import type { ToolLoadingPatch, ToolSettings } from "../../../src/host/tool-settings.ts";
import type { CenterTabsConfig } from "../../ui/src/layout/center-config.ts";
import type { LayoutState } from "../../ui/src/layout/model.ts";
import type { MessageSessionsOrigin, MessageSessionsResult } from "../../ui/src/protocol/message-sessions.ts";
import type { ContextReportRequest, ContextReportResult } from "../../ui/src/protocol/context-report.ts";
import type { AssignAllResult, AssignmentChange, AssignmentsResult, AssignmentWriteResult } from "../../ui/src/protocol/assignments.ts";
import type { IncludedExtensionsResult } from "../../ui/src/protocol/included-extensions.ts";
import type { SavedPins } from "../../ui/src/protocol/pins.ts";
import type { ProjectRequestName, ProjectsResult, StartProjectCoordinatorResult } from "../../ui/src/protocol/projects.ts";
import type { SavedSessionTags, SessionIcon, SessionTagColor } from "../../ui/src/protocol/session-tags.ts";
import type { MoveSessionOutcome } from "../../ui/src/protocol/sessionMove.ts";
import type { SidebarSettings } from "../../ui/src/protocol/sidebarSettings.ts";
import type { ArcHomeSettings } from "../../ui/src/protocol/arcHomeSettings.ts";
import type { DesktopFlags, FlagPatch } from "../../ui/src/state/desktopFlags.ts";
import type {
    ServedPagesResult,
    BranchSessionResult,
    OpenSidekickResult,
    SyncSidekickResult,
    CloseSessionResult,
    CreateSessionResult,
    DesktopBridge,
    FeedbackSaveRequest,
    FeedbackSaveResult,
    DesktopEvent,
    ExtensionFailuresResult,
    FolderCustomizationsResult,
    IdleReconnectResult,
    McpLoginResult,
    McpLoginState,
    McpSignOutResult,
    NewSessionAgentsResult,
    PluginActionAnswer,
    PluginCatalogId,
    InstallChooserSource,
    PluginInstallChoice,
    PluginInstallPreviewResult,
    PluginInstallResult,
    PluginStateResult,
    FilePreview,
    ConfigFileRead,
    FileEditRead,
    FileEditSave,
    FolderListing,
    HostModelsResult,
    ModelOperationKind,
    ModelOperationResult,
    ProviderDirectoryResult,
    ProviderListResult,
    ProviderResult,
    ProviderSave,
    LibraryItemActionRequest,
    LibraryItemActionResult,
    LibraryItemsRequest,
    LibraryItemsResult,
    SessionSearchRequest,
    SessionSearchResult,
    SessionPane,
    TrashSessionResult,
    UsageLifetimeResult,
    ArcAssessResult,
} from "../../ui/src/protocol/bridge.ts";
import type {
    ArtifactListResult,
    NotesPinRequest,
    NotesPinResult,
    NotesPreviewResult,
    NotesSearchRequest,
    NotesSearchResult,
    ScheduleListResult,
} from "../../ui/src/protocol/palette-sources.ts";
import type { UpdateAction, UpdateState } from "../../ui/src/protocol/updates.ts";
import type {
    SearchProviderAction,
    SearchProvidersResult,
    SearchProviderVerifyResult,
} from "../../ui/src/protocol/search-providers.ts";
import type {
    VoiceInstallProgress,
    VoiceModelInstallResult,
    VoiceModelsResult,
    VoiceTranscribeResult,
} from "../../ui/src/protocol/voice.ts";
import type { FileLineChange, GitTask, GitTaskReply } from "../../shared/git-wire.ts";
import type { ImportedThemeSummary } from "../../ui/src/theme/imported.ts";
import type { CatalogListResult, CatalogPreviewResult } from "../../ui/src/protocol/extension-catalog.ts";
import type { ExtensionChangeResult } from "../../ui/src/protocol/extensions.ts";
import type { ExtensionCommandResult } from "../../ui/src/protocol/extension-commands.ts";
import type { ExtensionLogLevel, ExtensionMainResult } from "../../ui/src/protocol/desktop-extensions.ts";
import type {
    StorageCleaned,
    StorageCleanupArea,
    StorageMeasured,
    StoragePreviewed,
} from "../../ui/src/protocol/storage.ts";
import type { ThemeChoice } from "../../ui/src/theme/tokens.ts";
import type { BrowserBounds, BrowserHandoffAnswer, BrowserState, BrowserToolsApproval } from "../../ui/src/browser/native-types.ts";
import type { ProjectPanelBounds, ProjectPanelCommand, ProjectPanelSnapshot, ProjectPanelState } from "../../ui/src/projects/panel-protocol.ts";
import { CHANNELS } from "./channels.ts";
import { parseArcReply } from "./arc-ipc.ts";
import { createWindowShownSnapshot } from "./window-shown-snapshot.ts";

const windowShown = createWindowShownSnapshot();
ipcRenderer.on(CHANNELS.event, (_event: unknown, payload: DesktopEvent) => windowShown.record(payload));

const eventListeners = new Set<(event: DesktopEvent) => void>();
const dispatchEvent = (_event: unknown, payload: DesktopEvent): void => {
    for (const listener of [...eventListeners]) {
        try {
            listener(payload);
        } catch (error) {
            console.error("Desktop event listener failed", error);
        }
    }
};

const projectsOn = ipcRenderer.sendSync(CHANNELS.projectsEnabled) === true;
const centerTabs = ipcRenderer.sendSync(CHANNELS.centerTabs) as CenterTabsConfig | undefined;

const bridge: DesktopBridge = {
    platform: process.platform,
    windowTranslucencySupported: ipcRenderer.sendSync(CHANNELS.windowTranslucencySupported) === true,
    ...(centerTabs === undefined ? {} : { centerTabs }),
    listCutShort: () => ipcRenderer.invoke(CHANNELS.cutShortList),
    dismissAllCutShort: () => ipcRenderer.invoke(CHANNELS.cutShortDismissAll),
    reportCutShortOpened: (agentId) => ipcRenderer.send(CHANNELS.cutShortOpened, agentId),
    arc: async (name, params) => parseArcReply(name, await ipcRenderer.invoke(CHANNELS.arc, name, params)),
    // Absent when Projects is disabled, so the window shows no Projects surface.
    ...(projectsOn ? {
        projects: async (name: ProjectRequestName, payload: Record<string, unknown>) =>
            (await ipcRenderer.invoke(CHANNELS.projects, name, payload)) as ProjectsResult<unknown>,
        startProjectCoordinator: async (projectId: string) =>
            (await ipcRenderer.invoke(CHANNELS.projectStartCoordinator, projectId)) as StartProjectCoordinatorResult,
    } : {}),
    captureFeedback: async () => (await ipcRenderer.invoke(CHANNELS.feedbackCapture)) as string | undefined,
    saveFeedback: async (request: FeedbackSaveRequest) => (await ipcRenderer.invoke(CHANNELS.feedbackSave, request)) as FeedbackSaveResult,
    consumeWindowClose: () => ipcRenderer.sendSync(CHANNELS.windowClosing) === true,
    start: () => ipcRenderer.send(CHANNELS.start),
    reconnect: () => ipcRenderer.send(CHANNELS.reconnect),
    reconnectWhenIdle: async () => (await ipcRenderer.invoke(CHANNELS.reconnectWhenIdle)) as IdleReconnectResult,
    answer: (id: string, yes: boolean) => ipcRenderer.send(CHANNELS.answer, { id, yes }),
    send: (text: string) => ipcRenderer.send(CHANNELS.send, text),
    watchSession: (pane: SessionPane, agentId: string) => ipcRenderer.send(CHANNELS.sessionWatch, pane, agentId),
    sendSession: (pane: SessionPane, text: string) => ipcRenderer.send(CHANNELS.sessionSend, pane, text),
    unwatchSession: (pane: SessionPane) => ipcRenderer.send(CHANNELS.sessionUnwatch, pane),
    reportSessionShown: (agentId: string | undefined) => ipcRenderer.send(CHANNELS.sessionShown, agentId),
    openItemsReady: () => ipcRenderer.send(CHANNELS.openItemsReady),
    reportComposerDraft: (agentId: string | undefined, text: string) => ipcRenderer.send(CHANNELS.composerDraft, agentId, text),
    updateState: async () => (await ipcRenderer.invoke(CHANNELS.updateState)) as UpdateState | undefined,
    updateAct: (action: UpdateAction) => ipcRenderer.send(CHANNELS.update, action),
    setTitleBarHeight: (height: number) => ipcRenderer.send(CHANNELS.titleBar, height),
    setWindowBackground: (color, translucent) => ipcRenderer.send(CHANNELS.windowBackground, color, translucent),
    setTheme: (choice: ThemeChoice) => ipcRenderer.send(CHANNELS.theme, choice),
    loadImportedThemes: async () => (await ipcRenderer.invoke(CHANNELS.themesLoad)) as readonly ImportedThemeSummary[],
    runExtensionCommand: async (command: string, pick?: string, onProgress?: (result: ExtensionCommandResult) => void, frameName?: string) => {
        const token = onProgress === undefined ? undefined : crypto.randomUUID();
        const handler = (_event: unknown, id: string, result: ExtensionCommandResult): void => {
            if (id === token) onProgress?.(result);
        };
        if (token !== undefined) ipcRenderer.on(CHANNELS.extensionCommandProgress, handler);
        try {
            return (await ipcRenderer.invoke(CHANNELS.extensionCommand, command, pick, token, frameName)) as ExtensionCommandResult;
        } finally {
            if (token !== undefined) ipcRenderer.off(CHANNELS.extensionCommandProgress, handler);
        }
    },
    listDesktopExtensions: async () => (await ipcRenderer.invoke(CHANNELS.desktopExtensionsList)) as ExtensionChangeResult,
    installDesktopExtension: async (token: string) =>
        (await ipcRenderer.invoke(CHANNELS.desktopExtensionInstall, token)) as ExtensionChangeResult,
    cancelDesktopExtension: (token: string) => ipcRenderer.send(CHANNELS.desktopExtensionCancel, token),
    previewPluginInstall: async (source?: PluginCatalogId) => (await ipcRenderer.invoke(CHANNELS.pluginInstallPreview, source)) as PluginInstallPreviewResult,
    choosePluginToInstall: async (from: InstallChooserSource) => (await ipcRenderer.invoke(CHANNELS.choosePluginToInstall, from)) as PluginInstallChoice,
    installPlugin: async (token: string) => (await ipcRenderer.invoke(CHANNELS.pluginInstallConfirm, token)) as PluginInstallResult,
    pluginsNeedingSignIn: async () => (await ipcRenderer.invoke(CHANNELS.pluginsNeedingSignIn)) as readonly string[],
    readPluginState: async (name: string) => (await ipcRenderer.invoke(CHANNELS.pluginState, name)) as PluginStateResult,
    setPluginEnabled: async (name: string, enabled: boolean) => (await ipcRenderer.invoke(CHANNELS.pluginSetEnabled, name, enabled)) as PluginActionAnswer,
    removePlugin: async (name: string) => (await ipcRenderer.invoke(CHANNELS.pluginRemove, name)) as PluginActionAnswer,
    readMcpLogin: async (server: string) => (await ipcRenderer.invoke(CHANNELS.mcpLoginState, server)) as McpLoginState,
    mcpLogin: async (server: string) => (await ipcRenderer.invoke(CHANNELS.mcpLogin, server)) as McpLoginResult,
    mcpLoginCancel: () => ipcRenderer.send(CHANNELS.mcpLoginCancel),
    mcpSignOut: async (server: string) => (await ipcRenderer.invoke(CHANNELS.mcpSignOut, server)) as McpSignOutResult,
    setDesktopExtensionEnabled: async (id: string, enabled: boolean) =>
        (await ipcRenderer.invoke(CHANNELS.desktopExtensionEnable, id, enabled)) as ExtensionChangeResult,
    removeDesktopExtension: async (id: string) =>
        (await ipcRenderer.invoke(CHANNELS.desktopExtensionRemove, id)) as ExtensionChangeResult,
    openExtensionCatalog: async () => (await ipcRenderer.invoke(CHANNELS.extensionCatalogOpen)) as CatalogListResult,
    previewCatalogTheme: async (id: string) =>
        (await ipcRenderer.invoke(CHANNELS.extensionCatalogPreview, id)) as CatalogPreviewResult,
    closeExtensionCatalog: () => ipcRenderer.send(CHANNELS.extensionCatalogClose),
    readDesktopExtensionMain: async (id: string) =>
        (await ipcRenderer.invoke(CHANNELS.desktopExtensionMain, id)) as ExtensionMainResult,
    logDesktopExtension: (id: string, level: ExtensionLogLevel, text: string) =>
        ipcRenderer.send(CHANNELS.desktopExtensionLog, id, level, text),
    loadLayout: async () => {
        const layout: unknown = await ipcRenderer.invoke(CHANNELS.layoutLoad);
        return (layout ?? undefined) as LayoutState | undefined;
    },
    saveLayout: (layout: LayoutState) => ipcRenderer.send(CHANNELS.layoutSave, layout),
    loadPins: async () => (await ipcRenderer.invoke(CHANNELS.pinsLoad)) as SavedPins,
    savePins: (pins: SavedPins) => ipcRenderer.send(CHANNELS.pinsSave, pins),
    loadSessionTags: async () => (await ipcRenderer.invoke(CHANNELS.sessionTagsLoad)) as SavedSessionTags,
    updateSessionTag: async (id: string, field: "color" | "icon", value: SessionTagColor | SessionIcon | undefined) => (await ipcRenderer.invoke(CHANNELS.sessionTagsUpdate, id, field, value)) as SavedSessionTags,
    showEmojiPanel: () => ipcRenderer.send(CHANNELS.showEmojiPanel),
    notesView: async (view?: "tree" | "split") => (await ipcRenderer.invoke(CHANNELS.notesView, view)) as "tree" | "split" | undefined,
    loadSidebarSettings: async () => (await ipcRenderer.invoke(CHANNELS.sidebarSettingsLoad)) as SidebarSettings,
    saveSidebarSettings: (settings: SidebarSettings) => ipcRenderer.send(CHANNELS.sidebarSettingsSave, settings),
    assessArc: async (noteIds: readonly string[]) => (await ipcRenderer.invoke(CHANNELS.arcAssess, noteIds)) as ArcAssessResult,
    cancelArcAssessment: () => ipcRenderer.send(CHANNELS.arcAssessCancel),
    loadArcHomeSettings: async () => (await ipcRenderer.invoke(CHANNELS.arcHomeSettingsLoad)) as ArcHomeSettings,
    saveArcHomeSettings: (settings: ArcHomeSettings) => ipcRenderer.send(CHANNELS.arcHomeSettingsSave, settings),
    loadFlags: async () => (await ipcRenderer.invoke(CHANNELS.flagsLoad)) as DesktopFlags,
    saveFlags: async (patch: FlagPatch) => ((await ipcRenderer.invoke(CHANNELS.flagsSave, patch)) ?? undefined) as DesktopFlags | undefined,
    reportHiddenCommands: (ids: readonly string[]) => ipcRenderer.send(CHANNELS.flagsHidden, ids),
    createSession: async (workspace: string | undefined, approvalMode?: string, notesOffer?: boolean) => {
        const result: unknown = await ipcRenderer.invoke(CHANNELS.sessionCreate, workspace, approvalMode, notesOffer);
        return result as CreateSessionResult;
    },
    messageSessions: async (sessionIds: readonly string[], text: string, origin: MessageSessionsOrigin) =>
        (await ipcRenderer.invoke(CHANNELS.messageSessions, sessionIds, text, origin)) as MessageSessionsResult,
    contextReport: async (agentId: string, request: ContextReportRequest) =>
        (await ipcRenderer.invoke(CHANNELS.contextReport, agentId, request)) as ContextReportResult,
    usageLifetime: async (agentId: string, includeSubagents: boolean) =>
        (await ipcRenderer.invoke(CHANNELS.usageLifetime, agentId, includeSubagents)) as UsageLifetimeResult,
    branchSession: async (agentId: string, boundaryId: string) =>
        (await ipcRenderer.invoke(CHANNELS.sessionBranch, agentId, boundaryId)) as BranchSessionResult,
    cloneSession: async (agentId: string) =>
        (await ipcRenderer.invoke(CHANNELS.sessionClone, agentId)) as BranchSessionResult,
    openSidekick: async (primaryAgentId: string) =>
        (await ipcRenderer.invoke(CHANNELS.sidekickOpen, primaryAgentId)) as OpenSidekickResult,
    syncSidekick: async (sidekickAgentId: string) =>
        (await ipcRenderer.invoke(CHANNELS.sidekickSync, sidekickAgentId)) as SyncSidekickResult,
    closeSession: async (agentId: string) =>
        (await ipcRenderer.invoke(CHANNELS.sessionClose, agentId)) as CloseSessionResult,
    setSessionArchived: async (agentId: string, archived: boolean) =>
        (await ipcRenderer.invoke(CHANNELS.sessionArchive, agentId, archived)) as { readonly ok: true } | { readonly ok: false; readonly reason: string },
    trashSession: async (agentId: string, force?: boolean) =>
        (await ipcRenderer.invoke(CHANNELS.sessionTrash, agentId, force === true)) as TrashSessionResult,
    moveSession: async (agentId: string) =>
        (await ipcRenderer.invoke(CHANNELS.sessionMove, agentId)) as MoveSessionOutcome,
    existingFolders: async (folders: readonly string[]) => {
        const found: unknown = await ipcRenderer.invoke(CHANNELS.foldersExisting, folders);
        return Array.isArray(found) ? found.filter((path): path is string => typeof path === "string") : [];
    },
    chooseFolder: async () => {
        const folder: unknown = await ipcRenderer.invoke(CHANNELS.folderChoose);
        return typeof folder === "string" ? folder : undefined;
    },
    chooseImages: async () => {
        const paths: unknown = await ipcRenderer.invoke(CHANNELS.imagesChoose);
        return Array.isArray(paths) ? paths.filter((path): path is string => typeof path === "string") : [];
    },
    checkComposerFile: async (path: string, workspace: string | undefined, chat: boolean) =>
        await ipcRenderer.invoke(CHANNELS.filesCheck, path, workspace, chat),
    prepareComposerFiles: async (paths: readonly string[], workspace: string, chat: boolean) =>
        await ipcRenderer.invoke(CHANNELS.filesPrepare, paths, workspace, chat),
    pathForFile: (file: File) => {
        const path = webUtils.getPathForFile(file);
        return path.length === 0 ? undefined : path;
    },
    savePastedImage: async (data: Uint8Array, mediaType: string) => {
        const path: unknown = await ipcRenderer.invoke(CHANNELS.imagePaste, data, mediaType);
        return typeof path === "string" ? path : undefined;
    },
    readBranch: async (folder: string) => {
        const branch: unknown = await ipcRenderer.invoke(CHANNELS.branchRead, folder);
        return typeof branch === "string" ? branch : undefined;
    },
    gitRead: async (task: GitTask) => (await ipcRenderer.invoke(CHANNELS.gitRead, task)) as GitTaskReply,
    readFileChanges: async (folder: string, path: string): Promise<FileLineChange[] | null> => {
        const reply: unknown = await ipcRenderer.invoke(CHANNELS.gitRead, { kind: "changedLines", folder, path });
        if (typeof reply !== "object" || reply === null || !("kind" in reply) || reply.kind !== "changedLines" || !("changes" in reply)) return null;
        const changes = reply.changes;
        return changes === null || Array.isArray(changes) ? changes as FileLineChange[] | null : null;
    },
    listFolder: async (folder: string) => (await ipcRenderer.invoke(CHANNELS.folderList, folder)) as FolderListing,
    readFilePreview: async (path: string, root?: string) => (await ipcRenderer.invoke(CHANNELS.fileRead, path, root)) as FilePreview,
    readFileForEdit: async (agentId: string, path: string) =>
        (await ipcRenderer.invoke(CHANNELS.fileEditRead, agentId, path)) as FileEditRead,
    saveFileEdit: async (agentId: string, path: string, revision: string, text: string) =>
        (await ipcRenderer.invoke(CHANNELS.fileEditSave, agentId, path, revision, text)) as FileEditSave,
    readConfigFile: async () => (await ipcRenderer.invoke(CHANNELS.configFileRead)) as ConfigFileRead,
    saveConfigFile: async (revision: string, text: string) =>
        (await ipcRenderer.invoke(CHANNELS.configFileSave, revision, text)) as FileEditSave,
    reportFilesEditorFocus: (focused: boolean) => ipcRenderer.send(CHANNELS.filesEditorFocus, focused),
    openLocalPreview: async (root: string, path: string) => await ipcRenderer.invoke(CHANNELS.previewOpen, root, path),
    closeLocalPreview: (token: string) => ipcRenderer.send(CHANNELS.previewClose, token),
    readModelSettings: async (workspace?: string, sessionId?: string) =>
        (await ipcRenderer.invoke(CHANNELS.modelsRead, workspace, sessionId)) as HostModelsResult,
    listProviders: async () => (await ipcRenderer.invoke(CHANNELS.providerList)) as ProviderListResult,
    searchProviderDirectory: async (query: string) => (await ipcRenderer.invoke(CHANNELS.providerDirectory, query)) as ProviderDirectoryResult,
    saveProvider: async (input: ProviderSave) => (await ipcRenderer.invoke(CHANNELS.providerSave, input)) as ProviderResult,
    selectProviderModel: async (provider: string, model: string) =>
        (await ipcRenderer.invoke(CHANNELS.providerSelectModel, provider, model)) as { readonly ok: true } | { readonly ok: false; readonly reason: string },
    signInProvider: async (provider: string) => (await ipcRenderer.invoke(CHANNELS.providerSignIn, provider)) as ProviderResult,
    cancelProviderSignIn: () => ipcRenderer.send(CHANNELS.providerSignInCancel),
    refreshCatalog: async (provider: string, workspace?: string) =>
        (await ipcRenderer.invoke(CHANNELS.catalogRefresh, provider, workspace)) as HostModelsResult,
    forgetProvider: async (provider: string, workspace?: string) =>
        (await ipcRenderer.invoke(CHANNELS.providerForget, provider, workspace)) as HostModelsResult,
    setProviderEnabled: async (provider: string, enabled: boolean, workspace?: string) =>
        (await ipcRenderer.invoke(CHANNELS.providerSetEnabled, provider, enabled, workspace)) as HostModelsResult,
    operateModel: async (operation: ModelOperationKind, provider: string, model: string, workspace?: string) =>
        (await ipcRenderer.invoke(CHANNELS.modelOperate, operation, provider, model, workspace)) as ModelOperationResult,
    setContextLimit: async (tokens: number | null, workspace?: string, sessionId?: string) =>
        (await ipcRenderer.invoke(CHANNELS.contextLimitSet, tokens, workspace, sessionId)) as HostModelsResult,
    readToolSettings: async () => (await ipcRenderer.invoke(CHANNELS.toolSettingsRead)) as ToolSettings,
    setToolLoading: async (patch: ToolLoadingPatch) => (await ipcRenderer.invoke(CHANNELS.toolLoadingSet, patch)) as ToolSettings | undefined,
    readAssignments: async () => (await ipcRenderer.invoke(CHANNELS.assignmentsRead)) as AssignmentsResult,
    readIncludedExtensions: async () => (await ipcRenderer.invoke(CHANNELS.includedExtensionsRead)) as IncludedExtensionsResult,
    editAssignment: async (change: AssignmentChange) =>
        (await ipcRenderer.invoke(CHANNELS.assignmentsEdit, change)) as AssignmentWriteResult,
    assignToAll: async (provider: string, model: string) =>
        (await ipcRenderer.invoke(CHANNELS.assignmentsAll, provider, model)) as AssignAllResult,
    searchSessions: async (request: SessionSearchRequest) =>
        (await ipcRenderer.invoke(CHANNELS.sessionsSearch, request)) as SessionSearchResult,
    searchNotes: async (request: NotesSearchRequest) =>
        (await ipcRenderer.invoke(CHANNELS.notesSearch, request)) as NotesSearchResult,
    previewNote: async (id: string) =>
        (await ipcRenderer.invoke(CHANNELS.notesPreview, id)) as NotesPreviewResult,
    pinNotesSearch: async (request: NotesPinRequest) =>
        (await ipcRenderer.invoke(CHANNELS.notesPin, request)) as NotesPinResult,
    listArtifacts: async () =>
        (await ipcRenderer.invoke(CHANNELS.artifactsList)) as ArtifactListResult,
    listSchedules: async () =>
        (await ipcRenderer.invoke(CHANNELS.schedulesList)) as ScheduleListResult,
    readExtensionFailures: async () =>
        (await ipcRenderer.invoke(CHANNELS.extensionFailures)) as ExtensionFailuresResult,
    measureStorage: async (refresh: boolean) =>
        (await ipcRenderer.invoke(CHANNELS.storageMeasure, refresh)) as StorageMeasured,
    previewStorageCleanup: async (area: StorageCleanupArea, maxAgeDays: number) =>
        (await ipcRenderer.invoke(CHANNELS.storageCleanupPreview, area, maxAgeDays)) as StoragePreviewed,
    runStorageCleanup: async (area: StorageCleanupArea, maxAgeDays: number) =>
        (await ipcRenderer.invoke(CHANNELS.storageCleanup, area, maxAgeDays)) as StorageCleaned,
    readNewSessionAgents: async (workspace: string | undefined) =>
        (await ipcRenderer.invoke(CHANNELS.newSessionAgents, workspace)) as NewSessionAgentsResult,
    readFolderCustomizations: async (workspace: string | undefined) =>
        (await ipcRenderer.invoke(CHANNELS.folderCustomizations, workspace)) as FolderCustomizationsResult,
    beginPageServerFileSave: async (frameName, pagePath, name, bounds, focused) =>
        (await ipcRenderer.invoke(CHANNELS.pageServerSaveBegin, frameName, pagePath, name, bounds, focused)) as string | undefined,
    completePageServerFileSave: async (ticket, url) => { await ipcRenderer.invoke(CHANNELS.pageServerSaveComplete, ticket, url); },
    cancelPageServerFileSave: async (ticket) => { await ipcRenderer.invoke(CHANNELS.pageServerSaveCancel, ticket); },
    readSearchProviders: async () =>
        (await ipcRenderer.invoke(CHANNELS.searchProvidersRead)) as SearchProvidersResult,
    changeSearchProviders: async (action: SearchProviderAction) =>
        (await ipcRenderer.invoke(CHANNELS.searchProvidersChange, action)) as SearchProvidersResult,
    verifySearchProvider: async (id: string) =>
        (await ipcRenderer.invoke(CHANNELS.searchProviderVerify, id)) as SearchProviderVerifyResult,
    voiceModels: async () => (await ipcRenderer.invoke(CHANNELS.voiceModels)) as VoiceModelsResult,
    installVoiceModel: async (modelId: string, onProgress?: (progress: VoiceInstallProgress) => void) => {
        const token = onProgress === undefined ? undefined : crypto.randomUUID();
        const handler = (_event: unknown, id: string, progress: VoiceInstallProgress): void => {
            if (id === token) onProgress?.(progress);
        };
        if (token !== undefined) ipcRenderer.on(CHANNELS.voiceModelInstallProgress, handler);
        try {
            return (await ipcRenderer.invoke(CHANNELS.voiceModelInstall, modelId, token)) as VoiceModelInstallResult;
        } finally {
            if (token !== undefined) ipcRenderer.off(CHANNELS.voiceModelInstallProgress, handler);
        }
    },
    transcribeVoice: async (audio: Uint8Array, keyterms?: readonly string[]) =>
        (await ipcRenderer.invoke(CHANNELS.voiceTranscribe, audio, keyterms)) as VoiceTranscribeResult,
    readServedPages: async () => (await ipcRenderer.invoke(CHANNELS.servedPages)) as ServedPagesResult,
    readLibraryItems: async (request: LibraryItemsRequest) =>
        (await ipcRenderer.invoke(CHANNELS.libraryItems, request)) as LibraryItemsResult,
    readLibraryPreview: async (previewPath: string) =>
        (await ipcRenderer.invoke(CHANNELS.libraryPreview, previewPath)) as string | undefined,
    libraryItemAction: async (request: LibraryItemActionRequest) =>
        (await ipcRenderer.invoke(CHANNELS.libraryItemAction, request)) as LibraryItemActionResult,
    verifyPageServerFrame: async (name: string, pagePath: string) => {
        if (typeof name !== "string" || typeof pagePath !== "string") return undefined;
        const value: unknown = await ipcRenderer.invoke(CHANNELS.pageServerFrameVerify, name, pagePath);
        if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
        const result = value as Record<string, unknown>;
        if (typeof result.identity !== "string" || !/^\d+:\d+$/.test(result.identity)
            || typeof result.generation !== "number" || !Number.isSafeInteger(result.generation) || result.generation < 0
            || typeof result.documentGeneration !== "number" || !Number.isSafeInteger(result.documentGeneration) || result.documentGeneration < 0) return undefined;
        return { identity: result.identity, generation: result.generation, documentGeneration: result.documentGeneration };
    },
    openServedPage: async (path: string) => (await ipcRenderer.invoke(CHANNELS.pageServerOpen, path)) === true,
    openExternalUrl: async (url: string) => (await ipcRenderer.invoke(CHANNELS.externalOpen, url)) === true,
    browser: async (command: string, value?: string | number | boolean | null | BrowserBounds | BrowserHandoffAnswer | BrowserToolsApproval) =>
        (await ipcRenderer.invoke(CHANNELS.browser, command, value)) as BrowserState,
    projectPanel: ((command: "snapshot" | "open" | "bounds" | "hide" | "destroy", value?: ProjectPanelSnapshot | ProjectPanelBounds | null): unknown => {
        if (command === "snapshot") {
            ipcRenderer.send(CHANNELS.projectPanelSnapshot, value);
            return undefined;
        }
        return ipcRenderer.invoke(CHANNELS.projectPanel, command, value);
    }) as DesktopBridge["projectPanel"],
    onProjectPanelCommand: (listener: (command: ProjectPanelCommand, zoom: number) => void) => {
        const callback = (_event: IpcRendererEvent, command: unknown, zoom: unknown): void => {
            if (typeof zoom !== "number" || !Number.isFinite(zoom) || zoom <= 0) return;
            if (command === null || typeof command !== "object") return;
            listener(command as ProjectPanelCommand, zoom);
        };
        ipcRenderer.on(CHANNELS.projectPanelForward, callback);
        return () => { ipcRenderer.removeListener(CHANNELS.projectPanelForward, callback); };
    },
    onProjectPanelFailure: (listener: (reason: string) => void) => {
        const callback = (_event: IpcRendererEvent, reason: unknown): void => {
            listener(typeof reason === "string" ? reason : "unknown");
        };
        ipcRenderer.on(CHANNELS.projectPanelFailed, callback);
        return () => { ipcRenderer.removeListener(CHANNELS.projectPanelFailed, callback); };
    },
    searchBrowserFind: (query: string) => ipcRenderer.send(CHANNELS.browserFindSearch, query),
    moveBrowserFind: (forward: boolean) => ipcRenderer.send(CHANNELS.browserFindMove, forward),
    closeBrowserFind: (restoreFocus: boolean) => ipcRenderer.send(CHANNELS.browserFindClose, restoreFocus),
    revealFolder: async (folder: string) => (await ipcRenderer.invoke(CHANNELS.folderReveal, folder)) === true,
    openSkillsFolder: async (scope: "home" | "folder", workspace?: string) => (await ipcRenderer.invoke(CHANNELS.skillsFolderOpen, scope, workspace)) === true,
    openFile: async (path: string) => (await ipcRenderer.invoke(CHANNELS.fileOpen, path)) === true,
    getWindowShown: windowShown.getSnapshot,
    onEvent: (listener: (event: DesktopEvent) => void) => {
        const callback = (event: DesktopEvent): void => listener(event);
        if (eventListeners.size === 0) ipcRenderer.on(CHANNELS.event, dispatchEvent);
        eventListeners.add(callback);
        return () => {
            if (eventListeners.delete(callback) && eventListeners.size === 0) {
                ipcRenderer.off(CHANNELS.event, dispatchEvent);
            }
        };
    },
};

contextBridge.exposeInMainWorld("veraDesktop", bridge);
