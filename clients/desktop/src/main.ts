import { listProvidersThroughHost, loginProviderThroughHost, saveProviderThroughHost, selectProviderModelThroughHost } from "../../../src/host/provider-sign-in-client.ts";
import { searchProviderDirectoryThroughHost } from "../../../src/host/provider-directory-client.ts";
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell, webContents, type IpcMainInvokeEvent, type WebContents } from "electron";
import { mkdirSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

import { requestExtensionThroughHost } from "../../../src/host/extension-request-client.ts";
import { requestHostIdentity, requestHostStop } from "../../../src/host/host-control.ts";
import { reconnectWhenIdle } from "./reconnect.ts";
import { probeMcpServer } from "./mcp-login/probe.ts";
import { storedSignIn } from "./mcp-login/stored-sign-in.ts";
import { catalogPluginFolder } from "./plugin-catalog.ts";
import { AgentStartError, createAgentThroughHost } from "../../../src/host/agent-start-client.ts";
import { moveSessionThroughHost } from "../../../src/host/session-move-client.ts";
import { setSessionArchivedThroughHost } from "../../../src/host/session-archive-client.ts";
import { trashSessionThroughHost, type TrashSessionResult } from "../../../src/host/session-trash-client.ts";
import { dismissRestartRecordThroughHost, listRestartRecordsThroughHost } from "../../../src/host/restart-records-client.ts";
import { checkFile, prepareFiles } from "../../../src/attachments/files.ts";
import { FILE_COUNT_LIMIT } from "../../../src/attachments/file-limits.ts";
import { selectedVeraHome } from "../../../src/profile-paths.ts";
import {
    mcpTokenStoreDirectory,
    TokenStore,
} from "../../../extensions/mcp/tokens.ts";
import { findDesktopPackage } from "../../../src/release/desktop-packages.ts";
import { runningDesktopShell } from "../../../src/release/desktop-shell.ts";
import { desktopBuildPackagesDirectory } from "../../../src/release/layout.ts";
import { takeRelaunchRecord, writeRelaunchRecord } from "../../../src/release/relaunch.ts";
import type {
    BranchSessionResult,
    CloseSessionResult,
    CreateSessionResult,
    DesktopEvent,
    ConfigFileRead,
    FileEditRead,
    FileEditSave,
    FilePreview,
    FolderListing,
    LibraryItemActionResult,
    LibraryItemsResult,
    IdleReconnectResult,
    McpLoginResult,
    McpLoginState,
    McpSignOutResult,
    OpenSidekickResult,
    PluginActionAnswer,
    PluginInstallPreviewResult,
    PluginInstallResult,
    PluginStateResult,
    SyncSidekickResult,
    UsageLifetimeResult,
} from "../../ui/src/protocol/bridge.ts";
import { NO_PINS } from "../../ui/src/protocol/pins.ts";
import { NO_SESSION_TAGS, isSessionTagId, isSessionTagColor, parseSessionIcon, setTagColor, setTagIcon } from "../../ui/src/protocol/session-tags.ts";
import { MAX_FILE_EDIT_BYTES } from "../../ui/src/protocol/bridge.ts";
import { DEFAULT_SIDEBAR_SETTINGS } from "../../ui/src/protocol/sidebarSettings.ts";
import { DEFAULT_ARC_HOME_SETTINGS } from "../../ui/src/protocol/arcHomeSettings.ts";
import type { MoveSessionOutcome } from "../../ui/src/protocol/sessionMove.ts";
import type { ExtensionCommandResult } from "../../ui/src/protocol/extension-commands.ts";
import { BROWSER_STATE_CHANGED } from "../../ui/src/browser/native-types.ts";
import { hiddenCommandsFor, parseHiddenIds } from "../../ui/src/state/surfaces.ts";
import { NAVIGATION_COMMANDS } from "../../ui/src/commands/navigation-commands.ts";
import { FILES_SAVE_COMMAND } from "../../ui/src/commands/keys.ts";
import { LAYOUT_COMMANDS } from "../../ui/src/commands/layout-commands.ts";
import { DEFAULT_THEME, importedThemeSlug, isThemeChoice, type ThemeChoice } from "../../ui/src/theme/tokens.ts";
import {
    libraryItemAction,
    pageServerAddress,
    parseLibraryActionRequest,
    parseLibraryRequest,
    readLibraryItems,
    readLibraryPreview,
    readServedPages,
} from "./page-server-requests.ts";
import { FrameGenerations, isPageServerFrameName, isPageServerFrameUrl } from "./page-server-frame.ts";
import { PageServerSave, PageServerSaveWorker } from "./page-server-save.ts";
import { PageServerGate } from "./page-server-gate.ts";
import { PAGE_SERVER_FILE_SAVE_TASK_FILE, PAGE_SERVER_FILE_SAVE_TASK_SERVICE, parsePageServerFileSaveTaskReply } from "./page-server-file-save/task-protocol.ts";
import { buildMenuTemplate } from "./app-menu.ts";
import { BrowserPane, isSessionCommand } from "./browser/pane.ts";
import { ProjectPanelView } from "./project-panel/view.ts";
import { parseProjectPanelBounds, parseProjectPanelCommand, type ProjectPanelBounds, type ProjectPanelState } from "../../ui/src/projects/panel-protocol.ts";
import { BrowserCdp } from "./browser/cdp.ts";
import { BrowserGateway } from "./browser/gateway.ts";
import { BrowserHandoff } from "./browser/handoff.ts";
import { AssignmentService } from "./assignments.ts";
import { BootSession } from "./boot.ts";
import { CHANNELS } from "./channels.ts";
import { DEFAULT_DESKTOP_FLAGS, FlagsStore, flagsPath } from "./desktop-flags.ts";
import { watchSettled } from "./package-watch.ts";
import { DESKTOP_RELAUNCH_KEY, DesktopRelaunch } from "./relaunch.ts";
import { QuitBarrier } from "./quit-barrier.ts";
import { quitFrames, requestFrameOwner, restoreQuitFrames } from "./quit-frames.ts";
import { QuitRequestTracker } from "./quit-request-tracker.ts";
import { CATALOG_TASK_FILE, CATALOG_TASK_SERVICE, parseCatalogReply, type CatalogTask } from "./extension-catalog/task-protocol.ts";
import { EXTENSION_TASK_FILE, EXTENSION_TASK_SERVICE, parseInstallReply, type InstallTask } from "./extension-install/task-protocol.ts";
import { PLUGIN_INSTALL_TASK_FILE, PLUGIN_INSTALL_TASK_SERVICE, parsePluginInstallTaskReply, type PluginInstallTask } from "./plugin-install/task-protocol.ts";
import { createInstallSources } from "./plugin-install-sources.ts";
import { registerPluginInstallHandlers } from "./plugins/install-ipc.ts";
import { previewPluginFolder, type FolderPreviewWiring } from "./plugins/install-preview-folder.ts";
import { createSignInSlot } from "./mcp-sign-in-slot.ts";
import { MCP_LOGIN_TASK_DEADLINE_MS, MCP_LOGIN_TASK_FILE, MCP_LOGIN_TASK_SERVICE, parseMcpLoginTaskReply, type McpLoginTask } from "./mcp-login/task-protocol.ts";
import { catalogAddress } from "./extensions/catalog-address.ts";
import { ExtensionCatalogService } from "./extensions/catalog-service.ts";
import { registerExtensionHandlers } from "./extensions/ipc.ts";
import { UPDATE_TASK_FILE, UPDATE_TASK_SERVICE, parseUpdateTaskReply, type UpdateTask } from "./update/task-protocol.ts";
import { UPDATE_CHECK_TASK_TIMEOUT_MS, UPDATE_RUN_TASK_TIMEOUT_MS, UpdateService } from "./updates.ts";
import { registerUpdateHandlers } from "./updates-ipc.ts";
import { resolveUpdateCommand, resolveVeraCommand } from "./vera-command.ts";
import { RESET_STEPS_DIALOG } from "./reset.ts";
import { migrateSavedThemes } from "./extensions/migrate.ts";
import { extensionsDirectory, extensionStatePath, includedExtensionsDirectory } from "./extensions/paths.ts";
import { ExtensionService } from "./extensions/service.ts";
import { ExtensionStateStore } from "./extensions/state.ts";
import { ExtensionStore } from "./extensions/store.ts";
import { existingFolders, folderListArgument } from "./folder-existence.ts";
import { readFilePreview } from "./file-preview.ts";
import { readEditableFile, saveEditableFile } from "./file-edit.ts";
import { readConfigFile, saveConfigFile } from "./config-file-edit.ts";
import { BrowserFind } from "./find/browser-find.ts";
import { finishFocus, rememberFocus, type FocusFrame } from "./find/focus.ts";
import { LOCAL_PREVIEW_SCHEME, LocalPreviewScopes } from "./local-preview.ts";
import { listFolder, pathArgument } from "./folder-listing.ts";
import { readBranch } from "./git-branch.ts";
import { GIT_TASK_FILE, GIT_TASK_SERVICE, parseGitTask, parseGitTaskReply } from "./git/task-protocol.ts";
import type { GitTaskReply } from "../../shared/git-wire.ts";
import { HostPipe } from "./host-pipe.ts";
import { messageSessions, messageSessionsArguments, messageSessionsOrigin, socketExchange } from "./message-sessions.ts";
import { requestContextReport } from "./context-report.ts";
import { sessionFoldersSupported } from "./session-folders-support.ts";
import { readUsageLifetime } from "./usage-lifetime.ts";
import { LayoutStore, layoutPath } from "./layout-store.ts";
import { ASSIGNMENT_TASK_FILE, ASSIGNMENT_TASK_SERVICE, changeArgument, parseAssignmentTaskReply, type AssignmentTask } from "./model-assignments/task-protocol.ts";
import { modelArgument, providerArgument } from "./model-arguments.ts";
import {
    forgetProvider,
    operateModel,
    setContextLimit,
    operationArgument,
    readModels,
    refreshProvider,
    sessionIdArgument,
    setProviderEnabled,
    workspaceArgument,
} from "./model-requests.ts";
import { readToolSettings, setToolLoading } from "./tool-settings-requests.ts";
import { isToolLoadingPatch } from "../../../src/config/tool-loading.ts";
import { pastedImageDirectory, savePastedImage } from "./pasted-image.ts";
import { PinStore, pinsPath } from "./pin-store.ts";
import { SessionTagStore, sessionTagsPath } from "./session-tag-store.ts";
import { SidebarSettingsStore, sidebarSettingsPath } from "./sidebar-settings-store.ts";
import { EXTENSION_FRAME_FILE } from "./extension-frame-file.ts";
import { ExtensionLogs, extensionLogsDir } from "./extension-logs.ts";
import { isFolderName } from "./extension-files.ts";
import { readExtensionFailures } from "./extension-requests.ts";
import { readNewSessionAgents } from "./agent-requests.ts";
import { measureStorage, previewStorageCleanup, runStorageCleanup } from "./storage-requests.ts";
import { isStorageAgeDays, isStorageCleanupArea } from "../../ui/src/protocol/storage.ts";
import { readFolderCustomizations } from "./customization-requests.ts";
import { SessionSearches } from "./search-requests.ts";
import { parseSessionSearchTaskReply, searchArgument, type SessionSearchTask } from "./session-search/task-protocol.ts";
import {
    listArtifacts,
    listSchedules,
    noteIdArgument,
    notesPinArgument,
    notesSearchArgument,
    pinNotesSearch,
    previewNote,
    searchNotes,
} from "./palette-requests.ts";
import { callArc } from "./arc-requests.ts";
import { isArcArgument } from "./arc-ipc.ts";
import { prepareSkillsFolder } from "./skills-folder.ts";
import { moveSessionToFolder } from "./session-move.ts";
import { SessionPanes } from "./session-panes.ts";
import { findOpenItem } from "./find-open-item.ts";
import { OpenItemRequests } from "./open-items.ts";
import { receiveOpenItems } from "../../../src/host/receive-open-items-client.ts";
import { SessionCacheStore, SessionCacheWriter } from "./session-cache-store.ts";
import { branchSession, cloneSession, closeSession, idArgument } from "./session-requests.ts";
import { openSidekick, syncSidekick } from "./sidekick-requests.ts";
import { shortcutCommand, type ShortcutInput } from "./shortcuts.ts";
import { ARC_ASSESS_TASK_FILE, ARC_ASSESS_TASK_SERVICE, noteIdsArgument, parseArcAssessTaskReply, type ArcAssessTask } from "./arc-assessment/task-protocol.ts";
import { ArcAssessments } from "./arc-assessment-requests.ts";
import { ArcHomeSettingsStore, arcHomeSettingsPath } from "./arc-home-settings-store.ts";
import { startTaskProcess } from "./tasks/process.ts";
import { startStdioTaskProcess } from "./tasks/stdio-process.ts";
import { closeTaskDiagnostics } from "./tasks/diagnostic-store.ts";
import { TaskRunner } from "./tasks/runner.ts";
import { ExtensionCommandService } from "./extension-commands/service.ts";
import { browserFrame, PageCommandService } from "./extension-commands/page.ts";
import { parseCommandReply, type CommandReply, type CommandTask } from "./extension-commands/task-protocol.ts";
import { ThemeService } from "./theme-service.ts";
import { themesDirectory } from "./theme-store.ts";
import { applyWindowBackground, windowBackdrop } from "./window-background.ts";
import { SEARCH_EXTENSION_ID } from "./search-providers.ts";
import { registerSearchProviderHandlers } from "./search-providers-ipc.ts";
import { registerProjectHandlers } from "./projects-ipc.ts";
import { centerTabsIn } from "./center-tabs-config.ts";
import { projectsFlagIn } from "./projects-flag.ts";
import { feedbackFlagIn } from "./feedback-flag.ts";
import { FEEDBACK_OFF_MESSAGE } from "../../../src/extensions/included-state.ts";

protocol.registerSchemesAsPrivileged([{ scheme: LOCAL_PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
const localPreviews = new LocalPreviewScopes();

const MAX_SEND_BYTES = 1_048_576;
const MAX_AGENT_ID_CHARS = 256;
const TRAFFIC_LIGHT_INSET_X = 14;
const TRAFFIC_LIGHT_SIZE = 14;
const TITLE_BAR_HEIGHT_RANGE = { min: 24, max: 96 };
// Matches the page's header height at the default density; the page reports the real one on load.
const TITLE_BAR_HEIGHT_INITIAL = 39;

// Chromium's default userData sits outside VERA_HOME; keep a trial home self-contained.
const userData = join(selectedVeraHome(), "machine", "desktop", "chromium");
mkdirSync(userData, { recursive: true, mode: 0o700 });
app.setPath("userData", userData);

let window: BrowserWindow | undefined;
let projectPanel: ProjectPanelView | undefined;
let boot: BootSession | undefined;
let stopping = false;
let windowClosing = false;
let closeGeneration = 0;
// Read once at startup: the host loads or leaves out vera.projects at its own start, so the window follows the same setting.
const projectsEnabled = projectsFlagIn(join(selectedVeraHome(), "config.json"));
// Read once at startup, like the Projects flag. Off unless experimental.feedback is true.
const feedbackEnabled = feedbackFlagIn(join(selectedVeraHome(), "config.json"));
// Read once at startup, like the Projects flag.
const centerTabs = centerTabsIn(join(selectedVeraHome(), "config.json"));
// The Files editor reports its focus over IPC so Cmd+F can stay local to it.
let filesEditorFocused = false;
let activeTheme: ThemeChoice = DEFAULT_THEME;
// Set from the ready event; cleared on disconnect, failure, a new boot, or app stop.
let hostSocketPath: string | undefined;
// The page server base URL from the last page list the window read; app frames may only load from it.
let pageServerUrl: string | undefined;
let pageServerReadVersion = 0;
const pageServerGate = new PageServerGate();
const quitRequests = new QuitRequestTracker();
const quitBarrier = new QuitBarrier({
    frames: () => window === undefined ? [] : quitFrames(window.webContents, pageServerUrl),
    waitForIdle: (owners, signal) => quitRequests.waitForIdle(owners, signal),
});
const navigationGenerations = new WeakMap<WebContents, FrameGenerations>();
const pageServerSaveWorker = new PageServerSaveWorker(() => startTaskProcess<{ url: string; temporaryPath: string }>(PAGE_SERVER_FILE_SAVE_TASK_FILE, PAGE_SERVER_FILE_SAVE_TASK_SERVICE));
const pageServerSaveTasks = new TaskRunner(() => pageServerSaveWorker.start(), parsePageServerFileSaveTaskReply);
const pageServerSave = new PageServerSave({
    verify: (owner, name, page) => owner instanceof Object ? verifyPageServerFrame(owner as WebContents, name, page) : undefined,
    origin: () => pageServerUrl,
    choose: async (name) => {
        if (window === undefined || window.isDestroyed()) throw new Error("This file could not be saved.");
        const result = await dialog.showSaveDialog(window, { defaultPath: name });
        return result.canceled ? undefined : result.filePath;
    },
    workerRunning: () => pageServerSaveWorker.running,
    run: (task, options) => pageServerSaveTasks.run(task, options),
});
let browserPane: BrowserPane | undefined;
let browserGateway: BrowserGateway | undefined;
let browserHandoff: BrowserHandoff | undefined;
let browserFindActive = false;
let browserFindContents: WebContents | undefined;
let browserFindFrame: FocusFrame | undefined;
let browserFindRemember: Promise<boolean> | undefined;
let browserFindToken = 0;
let browserFindQuery = "";
const browserFind = new BrowserFind((count) => sendEvent({ type: "browser_find_count", query: browserFindQuery, ...count }));

const relaunch = new DesktopRelaunch({
    shell: runningDesktopShell,
    findPackage: findDesktopPackage,
    writeRecord: (record) => writeRelaunchRecord(DESKTOP_RELAUNCH_KEY, record, selectedVeraHome()),
    takeRecord: () => takeRelaunchRecord(DESKTOP_RELAUNCH_KEY, Date.now(), selectedVeraHome()),
    stop: () => {},
    release: () => {},
    restart: () => {
        const finish = (): void => {
            shutdown();
            runningDesktopShell()?.release();
            app.relaunch();
            app.exit(0);
        };
        if (!quitBarrier.begin(async () => true, finish)) finish();
    },
});
// The session the window before this one had open, and its composer text; the page is told once the host is attached.
let sessionToReopen = relaunch.takeReopen();
const PACKAGE_SETTLE_MS = 500;
let stopPackageWatch: (() => void) | undefined;
const sessionCache = new SessionCacheWriter(new SessionCacheStore(selectedVeraHome()));
const pipe = new HostPipe(receiveEvent, (request, reply) => sessionCache.accept(request, reply));
const flagsStore = new FlagsStore(flagsPath(selectedVeraHome()), app.isPackaged);
// With Reasoning off the window asks the host for a character count in place of the reasoning text.
const hidesReasoning = (): boolean => flagsStore.read().showReasoning !== "on";
const sessionPanes = new SessionPanes(sendEvent, hidesReasoning);
const openItems = new OpenItemRequests({ find: findOpenItem, send: sendEvent, bringForward, receive: receiveOpenItems });
const layoutStore = new LayoutStore(layoutPath(selectedVeraHome()));
const pinStore = new PinStore(pinsPath(selectedVeraHome()));
const sessionTagStore = new SessionTagStore(sessionTagsPath(selectedVeraHome()));
const sidebarSettingsStore = new SidebarSettingsStore(sidebarSettingsPath(selectedVeraHome()));
const arcHomeSettingsStore = new ArcHomeSettingsStore(arcHomeSettingsPath(selectedVeraHome()));
// Reading notes and asking the model can take minutes; the runner allows 20 minutes for one assessment.
const ARC_ASSESS_TIMEOUT_MS = 20 * 60 * 1_000;
const arcAssessments = new ArcAssessments(new TaskRunner(() => startTaskProcess<ArcAssessTask>(ARC_ASSESS_TASK_FILE, ARC_ASSESS_TASK_SERVICE), parseArcAssessTaskReply, ARC_ASSESS_TIMEOUT_MS));
// Until the window reports, the menus hide every part the flags file does not turn on.
let hiddenCommands: ReadonlySet<string> = hiddenCommandsFor(flagsStore.read());
const assignmentTasks = new TaskRunner(() => startTaskProcess<AssignmentTask>(ASSIGNMENT_TASK_FILE, ASSIGNMENT_TASK_SERVICE), parseAssignmentTaskReply);
const assignments = new AssignmentService(selectedVeraHome(), (task) => assignmentTasks.run(task));
const gitTasks = new TaskRunner(() => startTaskProcess(GIT_TASK_FILE, GIT_TASK_SERVICE), parseGitTaskReply);
// The search runs on the Vera runtime that boots the host.
const startSessionSearchProcess = () => {
    const resolution = resolveVeraCommand(["session-search"]);
    if ("missing" in resolution) throw new Error(resolution.missing.message);
    return startStdioTaskProcess<SessionSearchTask>(resolution.command.command, resolution.command.args);
};
// The Search page and the palette each have their own, so neither cancels or waits for the other.
const sessionSearchesForOneSurface = () => {
    const tasks = new TaskRunner(startSessionSearchProcess, parseSessionSearchTaskReply);
    return new SessionSearches((task, signal) => tasks.run(task, { signal }));
};
const searchPageSearches = sessionSearchesForOneSurface();
const paletteSearches = sessionSearchesForOneSurface();
const extensionStore = new ExtensionStore(
    selectedVeraHome(),
    new ExtensionStateStore(extensionStatePath(selectedVeraHome())),
    includedExtensionsDirectory(import.meta.dirname),
);
const extensionLogs = new ExtensionLogs(extensionLogsDir(selectedVeraHome()));
const EXTENSION_FRAME_URL = pathToFileURL(join(import.meta.dirname, "renderer", EXTENSION_FRAME_FILE)).href;
const MAX_EXTENSION_LOG_CHARS = 8_192;
const themeService = new ThemeService(extensionStore, themesDirectory(selectedVeraHome()), () => installMenu());
const installTasks = new TaskRunner(() => startTaskProcess<InstallTask>(EXTENSION_TASK_FILE, EXTENSION_TASK_SERVICE), parseInstallReply);
const pluginInstallTasks = new TaskRunner(() => startTaskProcess<PluginInstallTask>(PLUGIN_INSTALL_TASK_FILE, PLUGIN_INSTALL_TASK_SERVICE), parsePluginInstallTaskReply);
const mcpLoginTasks = new TaskRunner(() => startTaskProcess<McpLoginTask>(MCP_LOGIN_TASK_FILE, MCP_LOGIN_TASK_SERVICE), parseMcpLoginTaskReply, MCP_LOGIN_TASK_DEADLINE_MS);
// A separate runner, so signing out does not wait behind an open sign-in.
const mcpSignOutTasks = new TaskRunner(() => startTaskProcess<McpLoginTask>(MCP_LOGIN_TASK_FILE, MCP_LOGIN_TASK_SERVICE), parseMcpLoginTaskReply);
const mcpSignIn = createSignInSlot();
const PLUGIN_INSTALL_TOKEN_TTL_MS = 10 * 60_000;
const pluginInstallSources = createInstallSources({ ttlMs: PLUGIN_INSTALL_TOKEN_TTL_MS });
const pluginFolderWiring: FolderPreviewWiring = { run: (task) => pluginInstallTasks.run(task), sources: pluginInstallSources };
// Where a catalog plugin can be: the built package first, then a checkout.
const PLUGIN_ROOTS = [
    join(import.meta.dirname, "plugins"),
    join(import.meta.dirname, "..", "..", "..", "official"),
];
const extensionService = new ExtensionService(extensionStore, themeService, (task) => installTasks.run(task), () => installMenu());
const catalogTasks = new TaskRunner(() => startTaskProcess<CatalogTask>(CATALOG_TASK_FILE, CATALOG_TASK_SERVICE), parseCatalogReply);
const extensionCatalog = new ExtensionCatalogService(catalogAddress(), extensionStore, extensionService, (task) => catalogTasks.run(task));

// A check, a mode change and an update each get a runner, so a long update never holds a mode change in line.
const updateTasks = (timeoutMs?: number) => new TaskRunner(() => startTaskProcess<UpdateTask>(UPDATE_TASK_FILE, UPDATE_TASK_SERVICE), parseUpdateTaskReply, timeoutMs);
const updateChecks = updateTasks(UPDATE_CHECK_TASK_TIMEOUT_MS);
const updateModes = updateTasks();
const updateRuns = updateTasks(UPDATE_RUN_TASK_TIMEOUT_MS);
const updates = new UpdateService({
    home: selectedVeraHome(),
    command: () => resolveUpdateCommand(),
    checks: updateChecks,
    modes: updateModes,
    runs: updateRuns,
    emit: (state) => sendEvent({ type: "update_state", state }),
    relaunch: () => startBoot(),
});

// One runner per worker file, so runs of the same worker go one at a time.
const commandRunners = new Map<string, TaskRunner<CommandTask, CommandReply>>();
const pageCommands = new PageCommandService();
const extensionCommands = new ExtensionCommandService(
    {
        target: (command) => extensionStore.commandTarget(command),
        run: (target, task) => {
            const key = `${target.taskFile}\n${target.taskTitle}`;
            const runner = commandRunners.get(key)
                ?? new TaskRunner<CommandTask, CommandReply>(() => startTaskProcess<CommandTask>(target.taskFile, target.taskTitle), parseCommandReply);
            commandRunners.set(key, runner);
            return runner.run(task);
        },
        chooseFile: async (filter) => {
            if (window === undefined) return undefined;
            const result = await dialog.showOpenDialog(window, {
                properties: ["openFile"],
                filters: [{ name: filter.label, extensions: [...filter.extensions] }],
            });
            return result.canceled ? undefined : result.filePaths[0];
        },
    },
    themeService,
);

// Shows and focuses the window for an open request; nothing when the window is gone.
function bringForward(): void {
    const target = window;
    if (target === undefined || target.isDestroyed()) return;
    if (process.platform === "darwin" && app.isHidden()) app.show();
    if (target.isMinimized()) target.restore();
    target.show();
    app.focus({ steal: true });
    target.focus();
}

function sendEvent(event: DesktopEvent): void {
    if (window === undefined || window.isDestroyed() || window.webContents.isDestroyed()) return;
    window.webContents.send(CHANNELS.event, event);
}

function clearBrowserFindFocus(restore: boolean): void {
    const contents = browserFindContents;
    const frame = browserFindFrame;
    const remembered = browserFindRemember;
    const token = browserFindToken++;
    browserFindContents = undefined;
    browserFindFrame = undefined;
    browserFindRemember = undefined;
    if (frame === undefined && (!restore || contents === undefined)) return;
    void (async () => {
        await remembered;
        const canRestore = restore && browserFindToken === token + 1
            && window !== undefined && !window.isDestroyed() && window.isFocused()
            && contents !== undefined && contents === browserPane?.visibleCurrent() && !contents.isDestroyed();
        if (canRestore) contents.focus();
        if (frame !== undefined) await finishFocus(frame, token, canRestore);
    })();
}

function followBrowserFind(contents: WebContents | undefined): void {
    if (!browserFindActive) return;
    if (browserFindContents !== contents) {
        clearBrowserFindFocus(false);
        browserFindContents = contents;
    }
    browserFind.setTarget(contents);
}

function showResetSteps(): void {
    void dialog.showMessageBox({ ...RESET_STEPS_DIALOG, buttons: [...RESET_STEPS_DIALOG.buttons] });
}

function sendCommand(id: string, source?: WebContents, forceWindow = false): void {
    if (id === "vera.reset") {
        showResetSteps();
        return;
    }
    if (id === FILES_SAVE_COMMAND) {
        const focused = source ?? webContents.getFocusedWebContents();
        if (filesEditorFocused && focused === window?.webContents) sendEvent({ type: "command", id });
        return;
    }
    if (id === "window.find.inWindow") {
        sendCommand("window.find", source, true);
        return;
    }
    if (id === "window.find") {
        const focused = source ?? webContents.getFocusedWebContents();
        const browser = !forceWindow && focused !== null && focused !== undefined && focused === browserPane?.visibleCurrent() && !focused.isDestroyed();
        if (!forceWindow && !browser && filesEditorFocused && focused === window?.webContents) {
            sendEvent({ type: "command", id: "files.find" });
            return;
        }
        if (browser && window !== undefined && !window.isDestroyed()) {
            if (browserFindContents !== focused || browserFindFrame === undefined) {
                clearBrowserFindFocus(false);
                browserFindContents = focused;
                const frame = focused.focusedFrame ?? focused.mainFrame;
                const token = browserFindToken;
                browserFindFrame = frame;
                browserFindRemember = rememberFocus(frame, token);
            }
            if (window.isFocused() && !window.webContents.isDestroyed()) window.webContents.focus();
        }
        sendEvent({ type: "command", id, findTarget: browser ? "browser" : "main" });
        return;
    }
    if (id === "go.search" && !hiddenCommands.has(id)
        && (source ?? webContents.getFocusedWebContents()) === browserPane?.visibleCurrent()
        && window !== undefined && !window.isDestroyed() && window.isFocused() && !window.webContents.isDestroyed()) {
        window.webContents.focus();
    }
    sendEvent({ type: "command", id });
}

function suspendPageServer(): void {
    const contents = window?.webContents;
    if (contents === undefined || contents.isDestroyed()) { pageServerGate.suspend([]); return; }
    try {
        const main = contents.mainFrame;
        pageServerGate.suspend(main.framesInSubtree.filter((frame) => frame.processId !== main.processId || frame.routingId !== main.routingId));
    }
    catch { pageServerGate.suspend(undefined); }
}

function receiveEvent(event: DesktopEvent): void {
    if (event.type === "disconnected" || event.type === "failed" || event.type === "build_changed") suspendPageServer();
    if (event.type === "build_changed" && relaunch.buildChanged(event)) return;
    if (event.type === "ready") {
        hostSocketPath = event.socketPath;
        pipe.connect(event.socketPath);
        browserGateway?.start(event.socketPath);
        sessionPanes.connect(event.socketPath);
        openItems.connect(event.socketPath);
        if (sessionToReopen !== undefined) {
            sendEvent({ type: "reopen_session", ...sessionToReopen });
            sessionToReopen = undefined;
        }
    } else if (event.type === "disconnected" || event.type === "failed" || event.type === "build_changed") {
        hostSocketPath = undefined;
        pageServerSave.clear();
        pageServerReadVersion += 1;
        pageServerUrl = undefined;
        browserPane?.setPageServerUrl(undefined);
        browserGateway?.stop();
        pipe.close();
        sessionPanes.close();
        if (event.type === "build_changed") openItems.disconnect();
        else openItems.hostStopped();
    }
    sendEvent(event);
}

function startBoot(): void {
    suspendPageServer();
    pageServerSave.clear();
    boot?.cancel();
    hostSocketPath = undefined;
    pageServerReadVersion += 1;
    pageServerUrl = undefined;
    browserPane?.setPageServerUrl(undefined);
    browserGateway?.stop();
    pipe.close();
    sessionPanes.close();
    openItems.disconnect();
    boot = new BootSession(selectedVeraHome(), receiveEvent);
    boot.start();
}

// Rebuilt when the page reports a theme or the imported themes change, so the View menu lists and checks them.
function installMenu(): void {
    const hidden = projectsEnabled ? hiddenCommands : new Set([...hiddenCommands, NAVIGATION_COMMANDS.projects]);
    Menu.setApplicationMenu(Menu.buildFromTemplate(
        buildMenuTemplate(process.platform, (id) => sendCommand(id), activeTheme, themeService.themes(), hidden, extensionStore.menu("theme")),
    ));
}

// Clears what an interrupted install left, then moves themes saved before desktop extensions into extensions.
function startExtensions(): void {
    try {
        extensionStore.clearStaging();
        migrateSavedThemes(extensionStore, themesDirectory(selectedVeraHome()));
    } catch {
        // A theme that did not move stays in the old folder and stays usable.
    }
}

// A package installed for the build this window runs, such as one from install:local --desktop-only, reloads the window into it.
function watchDesktopPackages(): void {
    const shell = runningDesktopShell();
    if (shell === undefined) return;
    const directory = desktopBuildPackagesDirectory(shell.hostBuildId, shell.prefix);
    stopPackageWatch = watchSettled(directory, PACKAGE_SETTLE_MS, () => {
        if (!stopping) relaunch.packageAdded();
    });
}

function shutdown(): void {
    if (stopping) return;
    stopping = true;
    arcAssessments.cancel();
    stopPackageWatch?.();
    stopPackageWatch = undefined;
    updates.stop();
    browserGateway?.stop();
    pageCommands.stop();
    localPreviews.clear();
    pageServerSave.clear();
    pageServerReadVersion += 1;
    pageServerUrl = undefined;
    browserPane?.setPageServerUrl(undefined);
    browserFindActive = false;
    browserFind.close();
    clearBrowserFindFocus(false);
    browserPane?.dispose();
    browserPane = undefined;
    projectPanel?.destroy();
    projectPanel = undefined;
    browserHandoff = undefined;
    boot?.cancel();
    boot = undefined;
    hostSocketPath = undefined;
    pipe.close();
    sessionCache.flush();
    sessionPanes.close();
    openItems.close();
    void extensionLogs.close();
    void closeTaskDiagnostics();
}

async function chooseFolder(parent: BrowserWindow): Promise<string | undefined> {
    const result = await dialog.showOpenDialog(parent, { properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? undefined : result.filePaths[0];
}

function fromWindow(event: { readonly sender: WebContents }): boolean {
    return window !== undefined && !window.isDestroyed() && !window.webContents.isDestroyed() && event.sender === window.webContents;
}

function onPageServer(url: string): boolean {
    if (url === "about:blank" || url === "about:srcdoc" || url === EXTENSION_FRAME_URL) return true;
    if (pageServerUrl === undefined) return false;
    try {
        return new URL(url).origin === new URL(pageServerUrl).origin;
    } catch {
        return false;
    }
}

function trafficLightPosition(titleBarHeight: number): { x: number; y: number } {
    return {
        x: TRAFFIC_LIGHT_INSET_X,
        y: Math.max(0, Math.round((titleBarHeight - TRAFFIC_LIGHT_SIZE) / 2)),
    };
}

// Once a key is handled in before-input-event, Chromium drops every keyUp until the next keyDown, so the
// page would not hear Cmd released. A bare Shift press, still holding that modifier, ends the drop.
function restoreKeyUps(contents: Electron.WebContents, input: ShortcutInput): void {
    const modifiers: ("meta" | "control")[] = [];
    if (input.meta) modifiers.push("meta");
    if (input.control) modifiers.push("control");
    setImmediate(() => {
        if (contents.isDestroyed()) return;
        contents.sendInputEvent({ type: "keyDown", keyCode: "Shift", modifiers });
        contents.sendInputEvent({ type: "keyUp", keyCode: "Shift", modifiers });
    });
}

function createWindow(): BrowserWindow {
    const created = new BrowserWindow({
        width: 1200,
        height: 800,
        minWidth: 720,
        minHeight: 480,
        show: false,
        title: "Vera",
        // The page draws its own header on macOS; other platforms keep the system title bar.
        ...(process.platform === "darwin"
            ? {
                titleBarStyle: "hidden" as const,
                trafficLightPosition: trafficLightPosition(TITLE_BAR_HEIGHT_INITIAL),
                transparent: true,
            }
            : {}),
        webPreferences: {
            preload: join(import.meta.dirname, "preload.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    created.once("ready-to-show", () => created.show());
    const sendShown = (): void => sendEvent({ type: "window_shown", shown: created.isVisible() && !created.isMinimized() });
    // A key released while another app is in front never arrives.
    created.on("blur", () => sendEvent({ type: "primary_modifier", down: false }));
    created.on("show", sendShown);
    created.on("hide", sendShown);
    created.on("minimize", sendShown);
    created.on("restore", sendShown);
    // The window only ever shows the bundled page.
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    navigationGenerations.set(created.webContents, new FrameGenerations());
    created.webContents.on("did-start-navigation", (event) => {
        const frame = event.frame;
        if (frame !== null) navigationGenerations.get(created.webContents)?.changed(`${frame.processId}:${frame.routingId}`, event.isSameDocument);
        pageServerSave.clear(created.webContents);
        if (event.isMainFrame && !event.isSameDocument) openItems.pageGone();
        if (event.isMainFrame) { pageCommands.stop(); localPreviews.clear(); filesEditorFocused = false; }
    });
    created.webContents.on("render-process-gone", () => { pageServerSave.clear(created.webContents); pageCommands.stop(); localPreviews.clear(); openItems.pageGone(); });
    created.webContents.on("before-mouse-event", (_event, input) => {
        if (input.type === "mouseUp" && input.button === "left") pageServerSave.mouse(created.webContents, input.x, input.y);
    });
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    // App, preview, browser and extension frames cannot navigate to other origins.
    created.webContents.on("will-frame-navigate", (event) => {
        if (event.isMainFrame) return;
        if (!onPageServer(event.url) && !localPreviews.owns(event.url)) event.preventDefault();
    });
    // A shortcut handled here never reaches the page or the menu, so it runs once.
    created.webContents.on("before-input-event", (event, input) => {
        if (input.type === "keyDown" && (input.key === "Enter" || input.key === " " || input.key === "Space") && !input.isAutoRepeat) pageServerSave.keyboard(created.webContents);
        const command = shortcutCommand(input, process.platform);
        if (command === undefined) return;
        if (command === FILES_SAVE_COMMAND && !filesEditorFocused) return;
        event.preventDefault();
        sendCommand(command, created.webContents);
        restoreKeyUps(created.webContents, input);
    });
    created.on("close", (event) => {
        windowClosing = true;
        const generation = ++closeGeneration;
        const preflight = async (): Promise<boolean> => {
            try {
                return await created.webContents.executeJavaScript(`(() => {
                    const event = new Event("beforeunload", { cancelable: true });
                    return window.dispatchEvent(event);
                })()`) === true;
            } finally {
                if (closeGeneration === generation) windowClosing = false;
            }
        };
        if (quitBarrier.begin(preflight, () => {
            if (!created.isDestroyed()) created.close();
        })) event.preventDefault();
    });
    created.webContents.on("will-prevent-unload", () => {
        restoreQuitFrames(created.webContents, pageServerUrl);
    });
    created.on("closed", () => {
        shutdown();
        if (window === created) {
            window = undefined;
        }
    });
    void created.loadFile(join(import.meta.dirname, "renderer", "index.html"));
    return created;
}

ipcMain.on(CHANNELS.browserFindSearch, (event, query: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || typeof query !== "string" || query.length > MAX_SEND_BYTES) return;
    browserFindQuery = query;
    if (!browserFindActive) {
        browserFindActive = true;
        followBrowserFind(browserPane?.current());
    }
    browserFind.search(query);
});
ipcMain.on(CHANNELS.browserFindMove, (event, forward: unknown) => {
    if (fromWindow(event) && event.senderFrame === event.sender.mainFrame && typeof forward === "boolean" && browserFindActive) browserFind.move(forward);
});
ipcMain.on(CHANNELS.browserFindClose, (event, restoreFocus: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || typeof restoreFocus !== "boolean") return;
    browserFindActive = false;
    browserFindQuery = "";
    browserFind.close();
    clearBrowserFindFocus(restoreFocus);
});

ipcMain.on(CHANNELS.centerTabs, (event) => {
    event.returnValue = fromWindow(event) ? centerTabs : undefined;
});

ipcMain.on(CHANNELS.windowClosing, (event) => {
    const closing = fromWindow(event) && windowClosing;
    if (closing) windowClosing = false;
    event.returnValue = closing;
});

ipcMain.on(CHANNELS.start, (event) => {
    if (!fromWindow(event)) return;
    startBoot();
    updates.start();
});
ipcMain.on(CHANNELS.reconnect, (event) => {
    if (fromWindow(event)) startBoot();
});
ipcMain.handle(CHANNELS.reconnectWhenIdle, async (event): Promise<IdleReconnectResult> => {
    if (!fromWindow(event)) return { ok: false, restarted: false, reason: "That window cannot reconnect Vera." };
    const outcome = await reconnectWhenIdle({
        socketPath: hostSocketPath,
        identity: requestHostIdentity,
        stop: requestHostStop,
        restart: () => startBoot(),
    });
    return outcome.reason === undefined ? { ok: true } : { ok: false, restarted: outcome.restarted, reason: outcome.reason };
});
ipcMain.on(CHANNELS.answer, (event, payload: unknown) => {
    if (!fromWindow(event) || typeof payload !== "object" || payload === null) return;
    const answer = payload as { id?: unknown; yes?: unknown };
    if (typeof answer.id !== "string" || typeof answer.yes !== "boolean") return;
    boot?.answer(answer.id, answer.yes);
});
ipcMain.on(CHANNELS.send, (event, text: unknown) => {
    if (!fromWindow(event) || typeof text !== "string" || text.length > MAX_SEND_BYTES) return;
    pipe.send(text);
});
ipcMain.on(CHANNELS.sessionWatch, (event, pane: unknown, agentId: unknown) => {
    const target = sessionPanes.get(pane);
    if (!fromWindow(event) || target === undefined) return;
    if (typeof agentId !== "string" || agentId.length === 0 || agentId.length > MAX_AGENT_ID_CHARS) return;
    target.watch(agentId);
});
ipcMain.on(CHANNELS.sessionSend, (event, pane: unknown, text: unknown) => {
    const target = sessionPanes.get(pane);
    if (!fromWindow(event) || target === undefined || typeof text !== "string" || text.length > MAX_SEND_BYTES) return;
    target.send(text);
});
ipcMain.on(CHANNELS.sessionUnwatch, (event, pane: unknown) => {
    if (fromWindow(event)) sessionPanes.get(pane)?.unwatch();
});
ipcMain.on(CHANNELS.composerDraft, (event, agentId: unknown, text: unknown) => {
    if (!fromWindow(event) || typeof text !== "string") return;
    relaunch.draftChanged(typeof agentId === "string" && agentId.length > 0 && agentId.length <= MAX_AGENT_ID_CHARS ? agentId : undefined, text);
});
ipcMain.on(CHANNELS.openItemsReady, (event) => {
    if (fromWindow(event) && event.senderFrame === event.sender.mainFrame) openItems.pageReady();
});
ipcMain.on(CHANNELS.sessionShown, (event, agentId: unknown) => {
    if (!fromWindow(event)) return;
    relaunch.sessionShown(typeof agentId === "string" && agentId.length > 0 && agentId.length <= MAX_AGENT_ID_CHARS ? agentId : undefined);
});
ipcMain.handle(CHANNELS.sessionBranch, async (event, agentId: unknown, boundaryId: unknown): Promise<BranchSessionResult> => {
    const source = idArgument(agentId);
    const boundary = idArgument(boundaryId);
    if (!fromWindow(event) || source === undefined || boundary === undefined) return { ok: false, reason: "Choose a prompt to fork from." };
    return branchSession(hostSocketPath, source, boundary);
});
ipcMain.handle(CHANNELS.sessionClone, async (event, agentId: unknown): Promise<BranchSessionResult> => {
    const source = idArgument(agentId);
    if (!fromWindow(event) || source === undefined) return { ok: false, reason: "Open a session to clone." };
    return cloneSession(hostSocketPath, source);
});
ipcMain.handle(CHANNELS.sidekickOpen, async (event, agentId: unknown): Promise<OpenSidekickResult> => {
    const primary = idArgument(agentId);
    if (!fromWindow(event) || primary === undefined) return { ok: false, reason: "Open a session first." };
    return openSidekick(hostSocketPath, primary);
});
ipcMain.handle(CHANNELS.sidekickSync, async (event, agentId: unknown): Promise<SyncSidekickResult> => {
    const target = idArgument(agentId);
    if (!fromWindow(event) || target === undefined) return { ok: false, reason: "Choose a side chat." };
    return syncSidekick(hostSocketPath, target);
});
ipcMain.handle(CHANNELS.sessionClose, async (event, agentId: unknown): Promise<CloseSessionResult> => {
    const target = idArgument(agentId);
    if (!fromWindow(event) || target === undefined) return { ok: false, reason: "Choose a session to stop." };
    return closeSession(hostSocketPath, target);
});
ipcMain.on(CHANNELS.cutShortOpened, (event, agentId: unknown) => {
    const target = idArgument(agentId);
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || hostSocketPath === undefined || target === undefined) return;
    void dismissRestartRecordThroughHost(hostSocketPath, target).catch(() => {});
});
ipcMain.handle(CHANNELS.cutShortList, async (event) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || hostSocketPath === undefined) throw new Error("The host is not connected.");
    return listRestartRecordsThroughHost(hostSocketPath);
});
ipcMain.handle(CHANNELS.cutShortDismissAll, async (event) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || hostSocketPath === undefined) return false;
    try {
        return (await dismissRestartRecordThroughHost(hostSocketPath, null)).status === "dismissed";
    } catch {
        return false;
    }
});
ipcMain.handle(CHANNELS.sessionArchive, async (event, agentId: unknown, archived: unknown) => {
    const target = idArgument(agentId);
    if (!fromWindow(event) || target === undefined || typeof archived !== "boolean" || hostSocketPath === undefined) {
        return { ok: false, reason: "The host is not running." };
    }
    try {
        return await setSessionArchivedThroughHost(hostSocketPath, target, archived)
            ? { ok: true } : { ok: false, reason: "The session could not be updated." };
    } catch {
        return { ok: false, reason: "The session could not be updated." };
    }
});
ipcMain.handle(CHANNELS.sessionTrash, async (event, agentId: unknown, force: unknown): Promise<TrashSessionResult> => {
    const target = idArgument(agentId);
    if (!fromWindow(event) || target === undefined || hostSocketPath === undefined) return { status: "rejected", reason: "failed" };
    return trashSessionThroughHost(hostSocketPath, target, force === true);
});
ipcMain.handle(CHANNELS.sessionMove, async (event, agentId: unknown): Promise<MoveSessionOutcome> => {
    const target = idArgument(agentId);
    const parent = window;
    if (!fromWindow(event) || parent === undefined) return { status: "rejected", reason: "failed" };
    if (target === undefined) return { status: "rejected", reason: "not_found" };
    return moveSessionToFolder({
        socketPath: hostSocketPath,
        sessionId: target,
        chooseFolder: () => chooseFolder(parent),
        move: moveSessionThroughHost,
    });
});
ipcMain.handle(CHANNELS.layoutLoad, (event) => (fromWindow(event) ? layoutStore.load() ?? null : null));
ipcMain.on(CHANNELS.layoutSave, (event, layout: unknown) => {
    if (fromWindow(event)) layoutStore.save(layout);
});
ipcMain.handle(CHANNELS.pinsLoad, (event) => (fromWindow(event) ? pinStore.load() ?? NO_PINS : NO_PINS));
ipcMain.on(CHANNELS.pinsSave, (event, pins: unknown) => {
    if (fromWindow(event)) pinStore.save(pins);
});
ipcMain.handle(CHANNELS.sessionTagsLoad, (event) => fromWindow(event) ? sessionTagStore.load() ?? NO_SESSION_TAGS : NO_SESSION_TAGS);
ipcMain.handle(CHANNELS.sessionTagsUpdate, (event, id: unknown, field: unknown, value: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || !isSessionTagId(id)) throw new Error("Invalid session tag");
    const saved = sessionTagStore.load() ?? NO_SESSION_TAGS;
    let next;
    if (field === "color" && (value === undefined || isSessionTagColor(value))) {
        next = setTagColor(saved, id, value);
    } else if (field === "icon") {
        const icon = value === undefined ? undefined : parseSessionIcon(value);
        if (value !== undefined && icon === undefined) throw new Error("Invalid session tag");
        next = setTagIcon(saved, id, icon);
    } else {
        throw new Error("Invalid session tag");
    }
    if (!sessionTagStore.save(next)) throw new Error("Could not save session tags");
    return next;
});
ipcMain.on(CHANNELS.showEmojiPanel, (event) => {
    if (fromWindow(event) && event.senderFrame === event.sender.mainFrame && (process.platform === "darwin" || process.platform === "win32")) app.showEmojiPanel();
});
ipcMain.handle(CHANNELS.sidebarSettingsLoad, (event) => (fromWindow(event) ? sidebarSettingsStore.load() ?? DEFAULT_SIDEBAR_SETTINGS : DEFAULT_SIDEBAR_SETTINGS));
ipcMain.on(CHANNELS.sidebarSettingsSave, (event, settings: unknown) => {
    if (fromWindow(event)) sidebarSettingsStore.save(settings);
});
ipcMain.handle(CHANNELS.arcHomeSettingsLoad, (event) => (fromWindow(event) ? arcHomeSettingsStore.read() : DEFAULT_ARC_HOME_SETTINGS));
ipcMain.on(CHANNELS.arcHomeSettingsSave, (event, settings: unknown) => {
    if (fromWindow(event)) arcHomeSettingsStore.save(settings);
});
ipcMain.handle(CHANNELS.arcAssess, (event, noteIds: unknown) => {
    const ids = noteIdsArgument(noteIds);
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || ids === undefined) {
        return { ok: false, message: "Invalid Arc request" };
    }
    return arcAssessments.assess(hostSocketPath, ids);
});
ipcMain.on(CHANNELS.arcAssessCancel, (event) => {
    if (fromWindow(event)) arcAssessments.cancel();
});
ipcMain.on(CHANNELS.feedbackEnabled, (event) => {
    event.returnValue = fromWindow(event) && feedbackEnabled;
});
ipcMain.handle(CHANNELS.feedbackCapture, async (event): Promise<string | undefined> => {
    if (!feedbackEnabled || !fromWindow(event) || window === undefined) return undefined;
    try {
        const image = await window.webContents.capturePage();
        const png = image.toPNG();
        return png.length <= 10 * 1024 * 1024 ? image.toDataURL() : undefined;
    } catch { return undefined; }
});
ipcMain.handle(CHANNELS.feedbackSave, async (event, request: unknown) => {
    if (!feedbackEnabled) return { ok: false, reason: FEEDBACK_OFF_MESSAGE };
    if (!fromWindow(event) || hostSocketPath === undefined) return { ok: false, reason: "The host is not running. Restart Vera and try again." };
    if (request === null || typeof request !== "object" || Array.isArray(request)) return { ok: false, reason: "Invalid report." };
    const value = request as Record<string, unknown>;
    if ((value.kind !== "bug" && value.kind !== "feature") || typeof value.title !== "string" || typeof value.description !== "string" || !Array.isArray(value.image_paths) || value.image_paths.some((path) => typeof path !== "string") || (value.session_id !== undefined && typeof value.session_id !== "string")) return { ok: false, reason: "Invalid report." };
    try {
        const result = await requestExtensionThroughHost(hostSocketPath, "vera.feedback", "save", {
            kind: value.kind, title: value.title, description: value.description, source: "window", image_paths: value.image_paths as string[],
            ...(typeof value.session_id === "string" ? { session_id: value.session_id } : {}),
        }, AbortSignal.timeout(30000));
        const record = result as { readonly path?: unknown } | null;
        if (record === null || typeof record !== "object" || typeof record.path !== "string") throw new Error("Restart Vera and try again.");
        return { ok: true, path: record.path };
    } catch (error) {
        const message = error instanceof Error ? error.message : "Could not save the report.";
        return { ok: false, reason: /extension|host did not answer|host connection closed|unsupported|protocol|timeout/i.test(message) ? "Restart Vera and try again." : message };
    }
});
ipcMain.handle(CHANNELS.flagsLoad, (event) => (fromWindow(event) ? flagsStore.read() : DEFAULT_DESKTOP_FLAGS));
ipcMain.handle(CHANNELS.flagsSave, (event, patch: unknown) => {
    if (!fromWindow(event)) return null;
    const hidden = hidesReasoning();
    const saved = flagsStore.update(patch);
    if (saved === undefined) return null;
    if (hidesReasoning() !== hidden) sessionPanes.reattach();
    return saved;
});
ipcMain.on(CHANNELS.flagsHidden, (event, ids: unknown) => {
    const next = fromWindow(event) ? parseHiddenIds(ids) : undefined;
    if (next === undefined || (next.size === hiddenCommands.size && [...next].every((id) => hiddenCommands.has(id)))) return;
    hiddenCommands = next;
    installMenu();
});
ipcMain.on(CHANNELS.titleBar, (event, height: unknown) => {
    if (!fromWindow(event) || process.platform !== "darwin") return;
    if (typeof height !== "number" || !Number.isFinite(height)) return;
    const clamped = Math.min(Math.max(height, TITLE_BAR_HEIGHT_RANGE.min), TITLE_BAR_HEIGHT_RANGE.max);
    window?.setWindowButtonPosition(trafficLightPosition(clamped));
});
ipcMain.on(CHANNELS.theme, (event, choice: unknown) => {
    if (!fromWindow(event) || typeof choice !== "string" || !isThemeChoice(choice) || choice === activeTheme) return;
    const slug = importedThemeSlug(choice);
    if (slug !== undefined && !themeService.has(slug)) return;
    activeTheme = choice;
    installMenu();
});
ipcMain.handle(CHANNELS.themesLoad, (event) => (fromWindow(event) ? themeService.load() : []));
ipcMain.handle(CHANNELS.extensionCommand, async (event, command: unknown, pick: unknown, token: unknown, frameName: unknown): Promise<ExtensionCommandResult> => {
    if (!fromWindow(event) || window === undefined) return { ok: false, reason: "That window cannot run extension commands." };
    if (typeof command !== "string" || (pick !== undefined && typeof pick !== "string") || (token !== undefined && (typeof token !== "string" || token.length > 64))) return { ok: false, reason: "Vera could not run that command." };
    if (frameName !== undefined && (typeof frameName !== "string" || frameName.length === 0 || frameName.length > 256)) return { ok: true, kind: "closed" };
    const script = extensionStore.pageScript(command);
    if (script !== undefined && pick === undefined) {
        const native = frameName === undefined ? browserPane?.current() : undefined;
        const contents = native ?? window.webContents;
        const frame = native === undefined ? await browserFrame(contents, (url) => onPageServer(url) || localPreviews.owns(url), frameName as string | undefined) : undefined;
        if (native === undefined && frame === undefined) return { ok: true, kind: "closed" };
        if (frame !== undefined && localPreviews.owns(frame.url) && frame.name !== `preview-${new URL(frame.url).hostname}`) return { ok: true, kind: "closed" };
        return pageCommands.run(script, contents, pastedImageDirectory(selectedVeraHome()), frame, token === undefined ? undefined : (result) => {
            if (!event.sender.isDestroyed()) event.sender.send(CHANNELS.extensionCommandProgress, token, result);
        }, frame !== undefined && localPreviews.owns(frame.url) ? (url) => {
            try { return new URL(url).hostname === new URL(frame.url).hostname ? localPreviews.source(url) : Promise.resolve(undefined); }
            catch { return Promise.resolve(undefined); }
        } : undefined);
    }
    return extensionCommands.run(command, pick);
});
registerExtensionHandlers({ service: extensionService, catalog: extensionCatalog, window: () => window, fromWindow });
registerPluginInstallHandlers({
    window: () => window,
    fromWindow,
    run: pluginFolderWiring.run,
    sources: pluginInstallSources,
    extensions: extensionService,
});
registerProjectHandlers({ socketPath: () => hostSocketPath, fromWindow, enabled: projectsEnabled });
registerSearchProviderHandlers({
    home: () => selectedVeraHome(),
    socketPath: () => hostSocketPath,
    fromWindow,
    extensionConfig: async () => {
        const result = await assignments.readExtensionConfig(SEARCH_EXTENSION_ID);
        if (!result.ok) throw new Error(result.reason);
        return result.config;
    },
});
ipcMain.handle(CHANNELS.pluginInstallPreview, async (event, catalogId: unknown): Promise<PluginInstallPreviewResult> => {
    if (!fromWindow(event) || window === undefined) return { ok: false, reason: "That window cannot install plugins." };
    let source: string | undefined;
    let catalog: string | undefined;
    if (catalogId !== undefined) {
        source = typeof catalogId === "string" ? catalogPluginFolder(catalogId, PLUGIN_ROOTS) : undefined;
        if (typeof catalogId !== "string" || source === undefined) return { ok: false, reason: "That plugin is not in this build." };
        catalog = catalogId;
    } else {
        const picked = await dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] });
        source = picked.filePaths[0];
        if (picked.canceled || source === undefined) return { ok: false, cancelled: true };
    }
    return previewPluginFolder(pluginFolderWiring, source, catalog);
});
ipcMain.handle(CHANNELS.pluginInstallConfirm, async (event, token: unknown): Promise<PluginInstallResult> => {
    if (!fromWindow(event) || typeof token !== "string" || token.length !== 36) return { ok: false, reason: "That plugin preview is no longer available. Choose the folder again." };
    const held = pluginInstallSources.take(token);
    if (held === undefined) return { ok: false, reason: "That plugin preview is no longer available. Choose the folder again." };
    try {
        const reply = await pluginInstallTasks.run({ kind: "install", source: held.source, ...(held.catalog === undefined ? {} : { catalog: held.catalog }) });
        return reply.ok && reply.result !== undefined ? { ok: true, result: reply.result } : { ok: false, reason: reply.ok ? "Vera could not install that plugin." : reply.reason };
    } catch {
        return { ok: false, reason: "Vera could not install that plugin." };
    }
});
ipcMain.handle(CHANNELS.pluginState, async (event, name: unknown): Promise<PluginStateResult> => {
    if (!fromWindow(event) || typeof name !== "string" || name.length === 0 || name.length > 256) {
        return { ok: false, reason: "That is not a plugin." };
    }
    try {
        const reply = await pluginInstallTasks.run({ kind: "state", name });
        return reply.ok ? { ok: true, record: reply.state ?? null } : { ok: false, reason: reply.reason };
    } catch {
        return { ok: false, reason: "Vera could not read its plugin list." };
    }
});
ipcMain.handle(CHANNELS.pluginSetEnabled, async (event, name: unknown, enabled: unknown): Promise<PluginActionAnswer> => {
    if (!fromWindow(event) || typeof name !== "string" || name.length === 0 || name.length > 256 || typeof enabled !== "boolean") {
        return { ok: false, reason: "That is not a plugin change." };
    }
    try {
        const reply = await pluginInstallTasks.run({ kind: "enable", name, enabled });
        if (!reply.ok) return { ok: false, reason: reply.reason };
        if (reply.action === undefined) return { ok: false, reason: "Vera could not change that plugin." };
        return {
            ok: true,
            ...(reply.action.enabled === undefined ? {} : { enabled: reply.action.enabled }),
        };
    } catch {
        return { ok: false, reason: "Vera could not change that plugin." };
    }
});
ipcMain.handle(CHANNELS.pluginRemove, async (event, name: unknown): Promise<PluginActionAnswer> => {
    if (!fromWindow(event) || typeof name !== "string" || name.length === 0 || name.length > 256) {
        return { ok: false, reason: "That is not a plugin." };
    }
    try {
        const reply = await pluginInstallTasks.run({ kind: "remove", name });
        if (!reply.ok) return { ok: false, reason: reply.reason };
        if (reply.action === undefined) return { ok: false, reason: "Vera could not remove that plugin." };
        return { ok: true, ...(reply.action.warning === undefined ? {} : { warning: reply.action.warning }) };
    } catch {
        return { ok: false, reason: "Vera could not remove that plugin." };
    }
});
ipcMain.handle(CHANNELS.mcpLogin, async (event, server: unknown): Promise<McpLoginResult> => {
    if (!fromWindow(event) || typeof server !== "string" || server.length === 0 || server.length > 256) {
        return { ok: false, reason: "That is not an MCP server." };
    }
    const controller = mcpSignIn.open();
    if (controller === undefined) return { ok: false, reason: "Another sign-in is already open. Finish or cancel it first." };
    try {
        return await mcpLoginTasks.run(
            { kind: "login", server },
            { signal: controller.signal },
        );
    } catch {
        return { ok: false, reason: "Sign-in failed." };
    } finally {
        mcpSignIn.close(controller);
    }
});
ipcMain.on(CHANNELS.mcpLoginCancel, (event) => {
    if (fromWindow(event)) mcpSignIn.cancel();
});
ipcMain.handle(CHANNELS.mcpLoginState, async (event, server: unknown): Promise<McpLoginState> => {
    if (!fromWindow(event) || typeof server !== "string" || !/^[a-z0-9_-]{1,32}$/.test(server)) return { signedIn: false };
    const stored = storedSignIn(mcpTokenStore().read(server), Date.now());
    if (!stored.signedIn) return stored.expired ? { signedIn: false, status: "expired" } : { signedIn: false };
    if (stored.renewing) return { signedIn: true, status: "renewing" };
    const status = await probeMcpServer({ url: stored.serverUrl, accessToken: stored.accessToken });
    return { signedIn: true, status };
});
ipcMain.handle(CHANNELS.mcpSignOut, async (event, server: unknown): Promise<McpSignOutResult> => {
    if (!fromWindow(event) || typeof server !== "string" || !/^[a-z0-9_-]{1,32}$/.test(server)) {
        return { ok: false, reason: "That is not an MCP server." };
    }
    try {
        return await mcpSignOutTasks.run({ kind: "sign-out", server });
    } catch {
        return { ok: false, reason: "Vera could not remove the saved sign-in." };
    }
});

function mcpTokenStore(): TokenStore {
    return new TokenStore(mcpTokenStoreDirectory(selectedVeraHome()));
}
registerUpdateHandlers({ service: updates, fromWindow });
// A mode name the host can look up; anything else starts the session with the host default.
const APPROVAL_MODE_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

ipcMain.handle(
    CHANNELS.sessionCreate,
    async (event, workspace: unknown, approvalMode: unknown, notesOffer: unknown): Promise<CreateSessionResult> => {
        if (!fromWindow(event)) return { ok: false, reason: "The host is not running." };
        if (hostSocketPath === undefined) return { ok: false, reason: "The host is not running." };
        // No folder asks for a chat; a folder that is given must be an absolute path.
        let folder: string | undefined;
        if (workspace !== undefined && workspace !== null) {
            if (typeof workspace !== "string" || !isAbsolute(workspace)) return { ok: false, reason: "Choose a folder first." };
            folder = workspace;
        }
        const mode = typeof approvalMode === "string" && APPROVAL_MODE_PATTERN.test(approvalMode) ? approvalMode : undefined;
        try {
            const ready = await createAgentThroughHost(hostSocketPath, folder, mode, undefined, "default", notesOffer === true);
            return { ok: true, agentId: ready.id, workspace: ready.workspace };
        } catch (error) {
            if (error instanceof AgentStartError && error.reason !== undefined) {
                return { ok: false, reason: error.reason };
            }
            return { ok: false, reason: folder === undefined ? "Vera could not start a chat." : "Vera could not start a session in that folder." };
        }
    },
);
ipcMain.handle(CHANNELS.contextReport, async (event, agentId: unknown, request: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || hostSocketPath === undefined) return { ok: false, kind: "unavailable" };
    return requestContextReport(socketExchange(hostSocketPath), agentId, request);
});
ipcMain.handle(CHANNELS.usageLifetime, async (event, agentId: unknown, includeSubagents: unknown): Promise<UsageLifetimeResult> => {
    if (
        !fromWindow(event)
        || event.senderFrame !== event.sender.mainFrame
        || typeof agentId !== "string"
        || agentId.length === 0
        || agentId.length > MAX_AGENT_ID_CHARS
        || typeof includeSubagents !== "boolean"
        || hostSocketPath === undefined
    ) {
        return { ok: false, reason: "The session totals are not available." };
    }
    return readUsageLifetime(hostSocketPath, agentId, includeSubagents);
});
ipcMain.handle(CHANNELS.messageSessions, async (event, ids: unknown, text: unknown, origin: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || !messageSessionsArguments(ids, text) || typeof text !== "string" || !messageSessionsOrigin(origin) || hostSocketPath === undefined) {
        return { ok: false, kind: "unconfirmed", reason: "The host could not confirm the message request." };
    }
    return messageSessions(socketExchange(hostSocketPath), ids, text, origin);
});
ipcMain.handle(CHANNELS.foldersExisting, async (event, folders: unknown): Promise<readonly string[]> =>
    fromWindow(event) ? existingFolders(folderListArgument(folders)) : []);
ipcMain.handle(CHANNELS.folderChoose, async (event): Promise<string | undefined> => {
    if (!fromWindow(event) || window === undefined) return undefined;
    return chooseFolder(window);
});
ipcMain.handle(CHANNELS.foldersChoose, async (event): Promise<readonly string[]> => {
    if (!fromWindow(event) || window === undefined) return [];
    const result = await dialog.showOpenDialog(window, {
        properties: ["openDirectory", "createDirectory", "multiSelections"],
    });
    return result.canceled ? [] : result.filePaths;
});
ipcMain.handle(CHANNELS.sessionFoldersSupported, async (event): Promise<boolean> => {
    if (!fromWindow(event) || hostSocketPath === undefined) return false;
    return sessionFoldersSupported(socketExchange(hostSocketPath));
});
ipcMain.handle(CHANNELS.imagesChoose, async (event): Promise<readonly string[]> => {
    if (!fromWindow(event) || window === undefined) return [];
    const result = await dialog.showOpenDialog(window, {
        properties: ["openFile", "multiSelections"],
    });
    return result.canceled ? [] : result.filePaths;
});
ipcMain.handle(CHANNELS.filesCheck, async (event, path: unknown, workspace: unknown, chat: unknown): Promise<{ kind?: "file" | "folder"; error?: string }> => {
    if (!fromWindow(event) || typeof path !== "string" || !isAbsolute(path) || typeof chat !== "boolean") return { error: "Could not attach this file." };
    try {
        return { kind: await checkFile(path, { workspace: typeof workspace === "string" && isAbsolute(workspace) ? workspace : "/", chat }) };
    } catch (error) {
        const message = error instanceof Error ? error.message : "";
        return { error: message.startsWith("Folders cannot") || message.startsWith("Files must") || message.startsWith("That is not")
            ? message : "Could not attach this file." };
    }
});
ipcMain.handle(CHANNELS.filesPrepare, async (event, paths: unknown, workspace: unknown, chat: unknown) => {
    if (!fromWindow(event) || !Array.isArray(paths) || paths.length > FILE_COUNT_LIMIT
        || !paths.every((path) => typeof path === "string" && isAbsolute(path))
        || typeof workspace !== "string" || !isAbsolute(workspace) || typeof chat !== "boolean") return { error: "Could not attach these files." };
    try {
        return { paths: await prepareFiles(paths, { workspace, chat }) };
    } catch (error) {
        const message = error instanceof Error ? error.message : "";
        return { error: message.startsWith("Folders cannot") || message.startsWith("Files must") ? message : "Could not attach these files." };
    }
});
ipcMain.handle(CHANNELS.imagePaste, async (event, data: unknown, mediaType: unknown): Promise<string | undefined> => {
    if (!fromWindow(event) || !(data instanceof Uint8Array) || typeof mediaType !== "string") return undefined;
    return savePastedImage(pastedImageDirectory(selectedVeraHome()), data, mediaType).catch(() => undefined);
});
ipcMain.handle(CHANNELS.branchRead, async (event, folder: unknown): Promise<string | undefined> => {
    if (!fromWindow(event) || typeof folder !== "string" || !isAbsolute(folder)) return undefined;
    return readBranch(folder);
});
ipcMain.handle(CHANNELS.gitRead, async (event, request: unknown): Promise<GitTaskReply> => {
    const task = fromWindow(event) ? parseGitTask(request) : undefined;
    if (task === undefined) return { kind: "failure", ok: false, reason: "Could not read the changes." };
    try {
        return await gitTasks.run(task);
    } catch {
        return { kind: "failure", ok: false, reason: "Could not read the changes." };
    }
});
ipcMain.handle(CHANNELS.folderList, async (event, folder: unknown): Promise<FolderListing> => {
    const path = pathArgument(folder);
    if (!fromWindow(event) || path === undefined) return { ok: false, reason: "That is not a folder path." };
    return listFolder(path);
});
ipcMain.handle(CHANNELS.previewOpen, async (event, folder: unknown, file: unknown) => {
    const root = typeof folder === "string" ? pathArgument(folder) : undefined;
    const path = typeof file === "string" ? pathArgument(file) : undefined;
    if (!fromWindow(event) || root === undefined || path === undefined) return { ok: false, reason: "That file cannot be previewed." };
    const extension = extname(path).slice(1).toLowerCase();
    if (!extensionStore.entries().some((entry) => entry.enabled && entry.filePreviews?.includes(extension))) return { ok: false, reason: "That file cannot be previewed." };
    try { return { ok: true, ...await localPreviews.create(root, path) }; }
    catch (error) { return { ok: false, reason: error instanceof Error && (error.message === "Too many previews are open." || error.message === "This file is too large to preview.") ? error.message : "That file cannot be previewed." }; }
});
ipcMain.on(CHANNELS.previewClose, (event, token: unknown) => {
    if (fromWindow(event) && typeof token === "string" && /^[0-9a-f]{48}$/.test(token)) {
        pageCommands.stopFrame(`preview-${token}`);
        localPreviews.release(token);
    }
});
ipcMain.handle(CHANNELS.fileRead, async (event, file: unknown, root: unknown): Promise<FilePreview> => {
    const path = pathArgument(file);
    if (!fromWindow(event) || path === undefined || (root !== undefined && typeof root !== "string")) {
        return { ok: false, reason: "That is not a file path." };
    }
    return readFilePreview(path, root as string | undefined);
});

function sessionWorkspace(agentId: string): string | undefined {
    return sessionPanes.workspaceFor(agentId);
}

ipcMain.handle(CHANNELS.fileEditRead, async (event, agentId: unknown, file: unknown): Promise<FileEditRead> => {
    const path = pathArgument(file);
    if (!fromWindow(event) || path === undefined || typeof agentId !== "string"
        || agentId.length === 0 || agentId.length > MAX_AGENT_ID_CHARS) {
        return { ok: false, reason: "This file cannot be edited here." };
    }
    const workspace = sessionWorkspace(agentId);
    if (workspace === undefined) return { ok: false, reason: "Vera cannot confirm this session's workspace." };
    return readEditableFile(workspace, path);
});

ipcMain.handle(CHANNELS.fileEditSave, async (event, agentId: unknown, file: unknown, revision: unknown, text: unknown): Promise<FileEditSave> => {
    const path = pathArgument(file);
    if (!fromWindow(event) || path === undefined || typeof agentId !== "string"
        || agentId.length === 0 || agentId.length > MAX_AGENT_ID_CHARS
        || typeof revision !== "string" || !/^[0-9a-f]{64}$/.test(revision)
        || typeof text !== "string" || text.length > MAX_FILE_EDIT_BYTES) {
        return { ok: false, kind: "error", reason: "This file cannot be saved here." };
    }
    const workspace = sessionWorkspace(agentId);
    if (workspace === undefined) return { ok: false, kind: "error", reason: "Vera cannot confirm this session's workspace." };
    return saveEditableFile(workspace, path, revision, text);
});

// Only the main frame of the app window may read or save the Vera home config files.
function configFileCaller(event: IpcMainInvokeEvent): boolean {
    return fromWindow(event) && event.senderFrame === event.sender.mainFrame;
}

ipcMain.handle(CHANNELS.configFileRead, async (event): Promise<ConfigFileRead> => {
    if (!configFileCaller(event)) return { ok: false, reason: "That config file cannot be read here." };
    return readConfigFile(selectedVeraHome());
});

ipcMain.handle(CHANNELS.configFileSave, async (event, revision: unknown, text: unknown): Promise<FileEditSave> => {
    if (!configFileCaller(event) || typeof revision !== "string" || typeof text !== "string"
        || text.length > MAX_FILE_EDIT_BYTES) {
        return { ok: false, kind: "error", reason: "That config file cannot be saved here." };
    }
    return saveConfigFile(selectedVeraHome(), revision, text, (next) => assignments.checkConfig(next));
});

ipcMain.on(CHANNELS.filesEditorFocus, (event, focused: unknown) => {
    if (fromWindow(event) && typeof focused === "boolean") filesEditorFocused = focused;
});
ipcMain.handle(CHANNELS.modelsRead, (event, workspace: unknown, sessionId: unknown) =>
    fromWindow(event)
        ? readModels(hostSocketPath, workspaceArgument(workspace), sessionIdArgument(sessionId))
        : undefined);
ipcMain.handle(CHANNELS.catalogRefresh, (event, provider: unknown, workspace: unknown) => {
    const id = providerArgument(provider);
    if (!fromWindow(event) || id === undefined) return { ok: false, reason: "That is not a provider Vera knows." };
    return refreshProvider(hostSocketPath, id, workspaceArgument(workspace));
});
let providerLogin: AbortController | undefined;
let providerVerification: AbortController | undefined;
ipcMain.handle(CHANNELS.providerList, async (event) => {
    if (!fromWindow(event) || hostSocketPath === undefined) return { ok: false, reason: "The host is not running." };
    try { return { ok: true, ...await listProvidersThroughHost(hostSocketPath) }; }
    catch { return { ok: false, reason: "The host did not list providers." }; }
});
ipcMain.handle(CHANNELS.providerDirectory, async (event, query: unknown) => {
    if (!fromWindow(event) || hostSocketPath === undefined || typeof query !== "string" || query.length > 200) return { ok: false, reason: "The host did not search providers." };
    try { return { ok: true, ...await searchProviderDirectoryThroughHost(hostSocketPath, query) }; }
    catch { return { ok: false, reason: "The host did not search providers." }; }
});
ipcMain.handle(CHANNELS.providerSave, async (event, value: unknown) => {
    if (!fromWindow(event) || hostSocketPath === undefined || typeof value !== "object" || value === null) return { ok: false, reason: "Could not save provider." };
    const input = value as Record<string, unknown>;
    const provider = providerArgument(input.provider);
    if (provider === undefined || typeof input.key !== "string" || typeof input.endpoint !== "string"
        || (input.protocol !== "openai-chat" && input.protocol !== "openai-responses" && input.protocol !== "anthropic-messages") || typeof input.custom !== "boolean") return { ok: false, reason: "Could not save provider." };
    try {
        const label = typeof input.label === "string" && input.label.trim().length > 0 && input.label.length <= 80 ? input.label.trim() : undefined;
        const modelSource = typeof input.model_source === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(input.model_source) ? input.model_source : undefined;
        const apiKeyEnv = typeof input.api_key_env === "string" && /^[A-Z_][A-Z0-9_]*$/.test(input.api_key_env) ? input.api_key_env : undefined;
        const result = await saveProviderThroughHost(hostSocketPath, { id: provider, apiKey: input.key, custom: input.custom,
            declaration: { protocol: input.protocol, credential: "api_key", base_url: input.endpoint,
                ...(label === undefined ? {} : { label }), ...(modelSource === undefined ? {} : { model_source: modelSource }),
                ...(apiKeyEnv === undefined ? {} : { api_key_env: apiKeyEnv }) },
            ...(typeof input.editing === "string" && providerArgument(input.editing) === input.editing ? { editing: input.editing } : {}) });
        return { ok: true, provider: result };
    } catch (error) {
        const reason = error instanceof Error ? error.message : "Could not save provider.";
        return { ok: false, reason: input.key ? reason.split(input.key).join("[redacted]") : reason };
    }
});
ipcMain.handle(CHANNELS.providerSelectModel, async (event, provider: unknown, model: unknown) => {
    const id = providerArgument(provider);
    const name = modelArgument(model);
    if (!fromWindow(event) || hostSocketPath === undefined || id === undefined || name === undefined) return { ok: false, reason: "That model is unavailable." };
    providerVerification?.abort();
    const controller = new AbortController();
    providerVerification = controller;
    try { await selectProviderModelThroughHost(hostSocketPath, id, name, controller.signal); return { ok: true }; }
    catch (error) { return { ok: false, reason: error instanceof Error ? error.message : "The model did not answer." }; }
    finally { if (providerVerification === controller) providerVerification = undefined; }
});
ipcMain.handle(CHANNELS.providerSignIn, async (event, value: unknown) => {
    const provider = providerArgument(value);
    if (!fromWindow(event) || hostSocketPath === undefined || provider === undefined) return { ok: false, reason: "Could not start sign-in." };
    providerLogin?.abort();
    const controller = new AbortController();
    providerLogin = controller;
    try {
        const result = await loginProviderThroughHost(hostSocketPath, provider, (url) => {
            try {
                const parsed = new URL(url);
                if (parsed.protocol === "http:" || parsed.protocol === "https:") void shell.openExternal(url).catch(() => controller.abort());
            } catch { controller.abort(); }
        }, controller.signal);
        return { ok: true, provider: result };
    } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : "Sign-in failed." }; }
    finally { if (providerLogin === controller) providerLogin = undefined; }
});
ipcMain.on(CHANNELS.providerSignInCancel, (event) => {
    if (fromWindow(event)) { providerLogin?.abort(); providerVerification?.abort(); }
});
ipcMain.handle(CHANNELS.providerForget, (event, provider: unknown, workspace: unknown) => {
    const id = providerArgument(provider);
    if (!fromWindow(event) || id === undefined) return { ok: false, reason: "That is not a provider Vera knows." };
    return forgetProvider(hostSocketPath, id, workspaceArgument(workspace));
});
ipcMain.handle(CHANNELS.providerSetEnabled, (event, provider: unknown, enabled: unknown, workspace: unknown) => {
    const id = providerArgument(provider);
    if (!fromWindow(event) || id === undefined || typeof enabled !== "boolean") {
        return { ok: false, reason: "That is not a provider Vera knows." };
    }
    return setProviderEnabled(hostSocketPath, id, enabled, workspaceArgument(workspace));
});
ipcMain.handle(CHANNELS.modelOperate, (event, operation: unknown, provider: unknown, model: unknown, workspace: unknown) => {
    const kind = operationArgument(operation);
    const id = providerArgument(provider);
    const name = modelArgument(model);
    if (!fromWindow(event) || kind === undefined || id === undefined || name === undefined) {
        return { ok: false, reason: "That is not a model Vera knows." };
    }
    return operateModel(hostSocketPath, kind, id, name, workspaceArgument(workspace));
});
ipcMain.handle(CHANNELS.contextLimitSet, (event, tokens: unknown, workspace: unknown, sessionId: unknown) => {
    const valid = tokens === null || (typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens > 0);
    if (!fromWindow(event) || !valid) return { ok: false, reason: "That is not a context limit." };
    return setContextLimit(hostSocketPath, tokens as number | null, workspaceArgument(workspace), sessionIdArgument(sessionId));
});
ipcMain.handle(CHANNELS.toolSettingsRead, (event) => {
    if (!fromWindow(event)) throw new Error("That window cannot read tool settings.");
    return readToolSettings(hostSocketPath);
});
ipcMain.handle(CHANNELS.toolLoadingSet, (event, patch: unknown) => {
    if (!fromWindow(event) || !isToolLoadingPatch(patch)) throw new Error("That is not a tool setting.");
    return setToolLoading(hostSocketPath, patch);
});
ipcMain.handle(CHANNELS.assignmentsRead, (event) =>
    fromWindow(event) ? assignments.read() : { ok: false, reason: "That window cannot read assignments." });
ipcMain.handle(CHANNELS.includedExtensionsRead, (event) =>
    fromWindow(event) ? assignments.readIncludedExtensions() : { ok: false, reason: "That window cannot read extensions." });
ipcMain.handle(CHANNELS.assignmentsEdit, (event, change: unknown) => {
    const edit = changeArgument(change);
    if (!fromWindow(event) || edit === undefined) return { ok: false, reason: "That is not an assignment change." };
    return assignments.edit(edit);
});
ipcMain.handle(CHANNELS.assignmentsAll, (event, provider: unknown, model: unknown) => {
    const id = providerArgument(provider);
    const name = modelArgument(model);
    if (!fromWindow(event) || id === undefined || name === undefined) return { ok: false, reason: "That is not a model Vera knows." };
    return assignments.assignAll(id, name);
});
ipcMain.handle(CHANNELS.sessionsSearch, (event, request: unknown) => {
    const parsed = searchArgument(request);
    if (!fromWindow(event) || parsed === undefined) return { ok: false, reason: "That search could not be sent." };
    return (parsed.surface === "page" ? searchPageSearches : paletteSearches).search(parsed);
});
ipcMain.handle(CHANNELS.notesSearch, (event, request: unknown) => {
    const parsed = notesSearchArgument(request);
    if (!fromWindow(event) || parsed === undefined) return { ok: false, reason: "That search could not be sent." };
    return searchNotes(hostSocketPath, parsed);
});
ipcMain.handle(CHANNELS.notesPreview, (event, id: unknown) => {
    const parsed = noteIdArgument(id);
    if (!fromWindow(event) || parsed === undefined) return { ok: false, reason: "Preview unavailable." };
    return previewNote(hostSocketPath, parsed);
});
ipcMain.handle(CHANNELS.notesPin, (event, request: unknown) => {
    const parsed = notesPinArgument(request);
    if (!fromWindow(event) || parsed === undefined) return { ok: false, reason: "The search could not be pinned." };
    return pinNotesSearch(hostSocketPath, parsed);
});
ipcMain.handle(CHANNELS.artifactsList, (event) => {
    if (!fromWindow(event)) return { ok: false, reason: "Artifacts did not answer." };
    return listArtifacts(hostSocketPath);
});
ipcMain.handle(CHANNELS.schedulesList, (event) => {
    if (!fromWindow(event)) return { ok: false, reason: "The host did not list its schedules." };
    return listSchedules(hostSocketPath);
});
ipcMain.handle(CHANNELS.arc, async (event, name: unknown, params: unknown) => {
    const argument = { name, params };
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || !isArcArgument(argument)) {
        return { ok: false, code: "invalid_request", message: "Invalid Arc request" };
    }
    return callArc(hostSocketPath, argument.name, argument.params);
});
ipcMain.handle(CHANNELS.folderReveal, async (event, folder: unknown): Promise<boolean> => {
    if (!fromWindow(event) || typeof folder !== "string" || !isAbsolute(folder)) return false;
    return (await shell.openPath(folder)) === "";
});
ipcMain.handle(CHANNELS.skillsFolderOpen, async (event, scope: unknown, workspace: unknown): Promise<boolean> => {
    if (!fromWindow(event)) return false;
    const folder = await prepareSkillsFolder(selectedVeraHome(), scope, workspace);
    if (folder === undefined) return false;
    try {
        return (await shell.openPath(folder)) === "";
    } catch {
        return false;
    }
});
ipcMain.handle(CHANNELS.fileOpen, async (event, path: unknown): Promise<boolean> => {
    if (!fromWindow(event) || typeof path !== "string" || !isAbsolute(path)) return false;
    return (await shell.openPath(path)) === "";
});
ipcMain.handle(CHANNELS.extensionFailures, (event) =>
    fromWindow(event) ? readExtensionFailures(hostSocketPath) : { ok: false, reason: "The host is not running." });
ipcMain.handle(CHANNELS.notesView, async (event, view: unknown) => {
    if (!fromWindow(event) || hostSocketPath === undefined || (view !== undefined && view !== "tree" && view !== "split")) return undefined;
    try {
        const reply = await requestExtensionThroughHost(hostSocketPath, "vera.notes", "view", view === undefined ? {} : { view }, AbortSignal.timeout(5000));
        const saved = (reply as { view?: unknown } | null)?.view;
        return saved === "tree" || saved === "split" ? saved : undefined;
    } catch {
        return undefined;
    }
});
ipcMain.handle(CHANNELS.storageMeasure, (event, refresh: unknown) => {
    if (!fromWindow(event) || typeof refresh !== "boolean") return { ok: false, reason: "That is not a storage request." };
    return measureStorage(hostSocketPath, refresh);
});
ipcMain.handle(CHANNELS.storageCleanupPreview, (event, area: unknown, maxAgeDays: unknown) => {
    if (!fromWindow(event) || !isStorageCleanupArea(area) || !isStorageAgeDays(maxAgeDays)) {
        return { ok: false, reason: "That is not a storage request." };
    }
    return previewStorageCleanup(hostSocketPath, area, maxAgeDays);
});
ipcMain.handle(CHANNELS.storageCleanup, (event, area: unknown, maxAgeDays: unknown) => {
    if (!fromWindow(event) || !isStorageCleanupArea(area) || !isStorageAgeDays(maxAgeDays)) {
        return { ok: false, reason: "That is not a storage request." };
    }
    return runStorageCleanup(hostSocketPath, area, maxAgeDays);
});
ipcMain.handle(CHANNELS.newSessionAgents, (event, workspace: unknown) => {
    if (!fromWindow(event)) return { ok: false, reason: "The host is not running." };
    const folder = workspace === undefined ? undefined : workspaceArgument(workspace);
    if (workspace !== undefined && folder === undefined) return { ok: false, reason: "That is not a folder." };
    return readNewSessionAgents(hostSocketPath, folder);
});
ipcMain.handle(CHANNELS.folderCustomizations, (event, workspace: unknown) => {
    if (!fromWindow(event)) return { ok: false, reason: "The host is not running." };
    const folder = workspace === undefined ? undefined : workspaceArgument(workspace);
    if (workspace !== undefined && folder === undefined) return { ok: false, reason: "That is not a folder." };
    return readFolderCustomizations(hostSocketPath, folder);
});
ipcMain.handle(CHANNELS.desktopExtensionMain, (event, id: unknown) =>
    fromWindow(event) && typeof id === "string"
        ? extensionService.readMain(id)
        : { ok: false, reason: "That window cannot read extensions." });
ipcMain.on(CHANNELS.desktopExtensionLog, (event, id: unknown, level: unknown, text: unknown) => {
    if (!fromWindow(event) || !isFolderName(id) || typeof text !== "string") return;
    if (level !== "info" && level !== "warn" && level !== "error") return;
    extensionLogs.append(id, level, text.slice(0, MAX_EXTENSION_LOG_CHARS));
});
ipcMain.handle(CHANNELS.servedPages, async (event) => {
    if (!fromWindow(event)) return { ok: false, reason: "The host is not running." };
    const version = ++pageServerReadVersion;
    const result = await readServedPages(hostSocketPath);
    if (version !== pageServerReadVersion) return { ok: false, reason: "The host is not running." };
    if (result.ok && !pageServerGate.restore(selectedVeraHome(), result.url, result.pages.map((page) => page.path), result.extensionsFailure === undefined)) {
        return { ok: false, reason: result.extensionsFailure ?? "Extension pages are unavailable." };
    }
    pageServerUrl = result.ok ? result.url : undefined;
    browserPane?.setPageServerUrl(pageServerUrl);
    return result;
});
ipcMain.handle(CHANNELS.libraryItems, async (event, request: unknown): Promise<LibraryItemsResult> => {
    if (!fromWindow(event)) return { ok: false, reason: "The host is not running." };
    const parsed = parseLibraryRequest(request);
    if (parsed === undefined) return { ok: false, reason: "The library request is not valid." };
    if (pageServerUrl === undefined) return { ok: false, reason: "The host is not running." };
    return readLibraryItems(pageServerUrl, parsed);
});
ipcMain.handle(CHANNELS.libraryPreview, async (event, previewPath: unknown): Promise<string | undefined> => {
    if (!fromWindow(event) || pageServerUrl === undefined) return undefined;
    return readLibraryPreview(pageServerUrl, previewPath);
});
ipcMain.handle(CHANNELS.libraryItemAction, async (event, request: unknown): Promise<LibraryItemActionResult> => {
    if (!fromWindow(event)) return { ok: false, reason: "The host is not running." };
    const parsed = parseLibraryActionRequest(request);
    if (parsed === undefined) return { ok: false, reason: "The library action is not valid." };
    if (pageServerUrl === undefined) return { ok: false, reason: "The host is not running." };
    return libraryItemAction(pageServerUrl, parsed);
});
function verifyPageServerFrame(sender: WebContents, name: unknown, pagePath: unknown) {
    if (!fromWindow({ sender }) || !isPageServerFrameName(name)) return undefined;
    try {
        const matches = sender.mainFrame.framesInSubtree.filter((frame) => frame !== sender.mainFrame && frame.name === name);
        if (matches.length !== 1) return undefined;
        const frame = matches[0]!;
        if (frame.detached || !isPageServerFrameUrl(frame.url, pageServerUrl, pagePath)) return undefined;
        const generations = navigationGenerations.get(sender);
        if (generations === undefined) return undefined;
        const identity = `${frame.processId}:${frame.routingId}`;
        return { identity, ...generations.current(identity) };
    } catch {
        return undefined;
    }
}
ipcMain.handle(CHANNELS.pageServerFrameVerify, (event, name: unknown, pagePath: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return undefined;
    return verifyPageServerFrame(event.sender, name, pagePath);
});
ipcMain.handle(CHANNELS.pageServerSaveBegin, (event, name: unknown, page: unknown, filename: unknown, bounds: unknown, focused: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) throw new Error("This file could not be saved.");
    return pageServerSave.begin(event.sender, name, page, filename, bounds, focused, event.sender.getZoomFactor());
});
ipcMain.handle(CHANNELS.pageServerSaveComplete, (event, ticket: unknown, url: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) throw new Error("This file could not be saved.");
    return pageServerSave.complete(event.sender, ticket, url);
});
ipcMain.handle(CHANNELS.pageServerSaveCancel, (event, ticket: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) throw new Error("This file could not be saved.");
    pageServerSave.cancel(event.sender, ticket);
});
ipcMain.handle(CHANNELS.pageServerOpen, async (event, path: unknown): Promise<boolean> => {
    const address = pageServerUrl === undefined ? undefined : pageServerAddress(pageServerUrl, path);
    if (!fromWindow(event) || address === undefined) return false;
    await shell.openExternal(address);
    return true;
});
ipcMain.handle(CHANNELS.externalOpen, async (event, value: unknown): Promise<boolean> => {
    if (!fromWindow(event) || typeof value !== "string" || value.length > 2048) return false;
    let parsed: URL;
    try { parsed = new URL(value); } catch { return false; }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    await shell.openExternal(parsed.toString());
    return true;
});
ipcMain.handle(CHANNELS.browser, async (event, command: unknown, value: unknown) => {
    if (!fromWindow(event) || browserPane === undefined) return { tabs: [], active: null, toolsEnabled: false, toolsAvailable: false, toolsOffBehavior: "ask", defaultBrowser: "ask" };
    const pane = browserPane;
    const previousActive = pane.state().active;
    let opened: number | undefined;
    if (command === "open" && (value === undefined || typeof value === "string")) opened = pane.open(value);
    if (command === "navigate" && typeof value === "string") {
        if (pane.current() === undefined) pane.open(value);
        else await pane.navigate(value).catch(() => {});
    }
    if (command === "select" && (value === null || typeof value === "number")) pane.select(value);
    if (command === "close" && typeof value === "number") pane.close(value);
    if (pane.state().active !== previousActive) pageCommands.stop();
    if (command === "back" && pane.current()?.navigationHistory.canGoBack()) pane.current()?.navigationHistory.goBack();
    if (command === "forward" && pane.current()?.navigationHistory.canGoForward()) pane.current()?.navigationHistory.goForward();
    if (command === "reload") pane.current()?.reload();
    if (command === "external") {
        const url = pane.current()?.getURL();
        if (url !== undefined && /^https?:\/\//.test(url)) await shell.openExternal(url);
    }
    if (command === "tools" && typeof value === "boolean") await browserGateway?.settings({ enabled: value });
    if (command === "toolsOffBehavior" && (value === "ask" || value === "refuse")) {
        await browserGateway?.settings({ offBehavior: value });
    }
    if (command === "defaultBrowser" && (value === "ask" || value === "pane" || value === "chrome")) {
        await browserGateway?.settings({ defaultBrowser: value });
    }
    if (command === "tools-approval" && typeof value === "object" && value !== null && !Array.isArray(value)) {
        const answer = value as Record<string, unknown>;
        if (typeof answer.id === "string" && typeof answer.approved === "boolean") {
            await browserGateway?.answerToolsAsk(answer.id, answer.approved);
        }
    }
    if (command === "handoff" && typeof value === "object" && value !== null && !Array.isArray(value)) {
        const answer = value as Record<string, unknown>;
        if (typeof answer.id === "string" && (answer.result === "done" || answer.result === "skipped")) {
            browserHandoff?.complete(answer.id, answer.result);
        }
    }
    if (command === "bounds") {
        const rect = value as Record<string, unknown> | null;
        if (rect === null || typeof rect !== "object") pane.layout(undefined);
        else if ([rect.x, rect.y, rect.width, rect.height].every((part) => typeof part === "number" && Number.isFinite(part) && part >= 0 && part <= 10000)) {
            const zoom = event.sender.getZoomFactor();
            pane.layout({
                x: Math.round((rect.x as number) * zoom),
                y: Math.round((rect.y as number) * zoom),
                width: Math.round((rect.width as number) * zoom),
                height: Math.round((rect.height as number) * zoom),
            });
        }
    }
    return {
        ...pane.state(),
        toolsEnabled: browserGateway?.enabled ?? false,
        toolsAvailable: browserGateway?.available ?? false,
        toolsOffBehavior: browserGateway?.offBehavior ?? "ask",
        defaultBrowser: browserGateway?.defaultBrowser ?? "ask",
        ...(browserHandoff?.state() === undefined ? {} : { handoff: browserHandoff.state() }),
        ...(browserGateway?.pendingToolsAsk === undefined ? {} : { toolsAsk: browserGateway.pendingToolsAsk }),
        ...(opened === undefined ? {} : { opened }),
    };
});

function scaledPanelBounds(bounds: ProjectPanelBounds, zoom: number): ProjectPanelBounds {
    return {
        x: Math.round(bounds.x * zoom),
        y: Math.round(bounds.y * zoom),
        width: Math.round(bounds.width * zoom),
        height: Math.round(bounds.height * zoom),
    };
}

ipcMain.handle(CHANNELS.projectPanel, (event, command: unknown, value: unknown): ProjectPanelState => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || projectPanel === undefined) return { open: false };
    if (command === "open") {
        const bounds = parseProjectPanelBounds(value);
        if (bounds !== undefined) projectPanel.open(scaledPanelBounds(bounds, event.sender.getZoomFactor()));
    } else if (command === "bounds") {
        if (value === null) {
            projectPanel.hide();
        } else {
            const bounds = parseProjectPanelBounds(value);
            if (bounds !== undefined) {
                const scaled = scaledPanelBounds(bounds, event.sender.getZoomFactor());
                if (projectPanel.attachedView) projectPanel.setBounds(scaled);
                else projectPanel.open(scaled);
            }
        }
    } else if (command === "hide") {
        projectPanel.hide();
    } else if (command === "destroy") {
        projectPanel.destroy();
    }
    return { open: projectPanel.isOpen };
});

ipcMain.on(CHANNELS.projectPanelSnapshot, (event, value: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) return;
    projectPanel?.sendSnapshot(value);
});

ipcMain.on(CHANNELS.projectPanelCommand, (event, value: unknown) => {
    if (projectPanel === undefined || !projectPanel.acceptsCommand(event.sender, event.senderFrame === event.sender.mainFrame)) return;
    const command = parseProjectPanelCommand(value);
    if (command === undefined || window === undefined || window.isDestroyed()) return;
    // These open a menu or a dialog in this window, so the keys that follow must land here too.
    if ((command.type === "threadMenu" || command.type === "requestRenameProject")
        && window.isFocused() && !window.webContents.isDestroyed()) {
        window.webContents.focus();
    }
    window.webContents.send(CHANNELS.projectPanelForward, command, window.webContents.getZoomFactor());
});

ipcMain.on(CHANNELS.projectPanelReady, (event) => {
    if (projectPanel === undefined || !projectPanel.acceptsCommand(event.sender, event.senderFrame === event.sender.mainFrame)) return;
    projectPanel.resend();
});
const backdrop = windowBackdrop(process.platform, process.getSystemVersion());
ipcMain.on(CHANNELS.windowTranslucencySupported, (event) => {
    event.returnValue = fromWindow(event) && event.senderFrame === event.sender.mainFrame && backdrop !== undefined;
});
ipcMain.on(CHANNELS.windowBackground, (event, color: unknown, translucent: unknown) => {
    if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame || window === undefined) return;
    applyWindowBackground(window, backdrop, color, translucent);
});

app.on("will-quit", shutdown);
app.on("window-all-closed", () => app.quit());
app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
        try {
            const current = window;
            const contents = current === undefined || current.isDestroyed() ? undefined : current.webContents;
            const main = contents?.mainFrame;
            const frames = main?.framesInSubtree ?? [];
            if (pageServerGate.blocks(details.frame, main, frames)) { callback({ cancel: true }); return; }
            const owner = requestFrameOwner(details.frame, pageServerUrl);
            if (owner !== null) quitRequests.start(details.id, owner);
            callback({});
        } catch {
            callback({ cancel: true });
        }
    });
    session.defaultSession.webRequest.onCompleted(details => { quitRequests.finish(details.id); });
    session.defaultSession.webRequest.onErrorOccurred(details => { quitRequests.finish(details.id); });
    protocol.handle(LOCAL_PREVIEW_SCHEME, (request) => localPreviews.serve(request));
    startExtensions();
    themeService.load();
    installMenu();
    window = createWindow();
    runningDesktopShell()?.receiveLinks?.((link) => void openItems.openLink(link));
    watchDesktopPackages();
    projectPanel = new ProjectPanelView(window, {
        preload: join(import.meta.dirname, "project-panel-preload.cjs"),
        page: join(import.meta.dirname, "panel", "panel.html"),
        root: join(import.meta.dirname, "panel"),
        partition: "vera-project-panel",
        onFailed: (reason) => {
            console.warn(`Project panel failed: ${reason}`);
            if (window === undefined || window.isDestroyed() || window.webContents.isDestroyed()) return;
            window.webContents.send(CHANNELS.projectPanelFailed, reason);
        },
        onFocus: () => sendEvent({ type: "command", id: LAYOUT_COMMANDS.focusRightPane }),
        onPrimaryModifier: (down) => sendEvent({ type: "primary_modifier", down }),
        // The panel draws no shortcuts of its own, so one pressed there runs in this window.
        forwardShortcut: (command, source, input) => {
            if (window === undefined || window.isDestroyed()) return;
            if (window.isFocused() && !window.webContents.isDestroyed()) window.webContents.focus();
            sendCommand(command, window.webContents);
            restoreKeyUps(source, input);
        },
    });
    browserPane = new BrowserPane(window,
        (url, title) => sendEvent({ type: "browser_loaded", url, title }),
        (id, source, input) => {
            // Opening a chat takes the keyboard out of the web page, as it does from the project panel.
            if (isSessionCommand(id) && window !== undefined && !window.isDestroyed() && window.isFocused() && !window.webContents.isDestroyed()) {
                window.webContents.focus();
            }
            sendCommand(id, source);
            restoreKeyUps(source, input);
        },
        (contents) => followBrowserFind(contents),
        (down) => sendEvent({ type: "primary_modifier", down }),
    );
    browserHandoff = new BrowserHandoff(browserPane, () => sendEvent({ type: "command", id: BROWSER_STATE_CHANGED }));
    browserGateway = new BrowserGateway(
        new BrowserCdp(browserPane),
        () => sendEvent({ type: "command", id: "browser.reveal" }),
        () => sendEvent({ type: "command", id: BROWSER_STATE_CHANGED }),
        undefined,
        browserHandoff,
    );
});
