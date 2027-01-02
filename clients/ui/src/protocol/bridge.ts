import type { ArcOperationParams, ArcOperationErrorCode } from "../../../../packages/arc/src/index.ts";
import type { VeraPageArea } from "../../../../src/sdk/page-open.ts";
import type { OpenTarget } from "../../../../src/open-target.ts";
import type { CenterTabsConfig } from "../layout/center-config.ts";
import type { DesktopArcOperation } from "./arc-operations.ts";
import type {
    ArtifactListResult,
    NotesPinRequest,
    NotesPinResult,
    NotesPreviewResult,
    NotesSearchRequest,
    NotesSearchResult,
    ScheduleListResult,
} from "./palette-sources.ts";
import type { HostArcOperationResults } from "../../../../src/host/arc-result-types.ts";
import type { ToolLoadingPatch, ToolSettings } from "../../../../src/host/tool-settings.ts";
import type { ProviderDeclarationProtocol } from "../../../../src/providers/definitions.ts";
import type { LayoutState } from "../layout/model.ts";
import type { MessageSessionsOrigin, MessageSessionsResult } from "./message-sessions.ts";
import type { ContextReportRequest, ContextReportResult } from "./context-report.ts";
import type { PluginInstallPreview, PluginInstallResult as InstalledPluginResult } from "./plugin-install.ts";
import type { AssignAllResult, AssignmentChange, AssignmentsResult, AssignmentWriteResult } from "./assignments.ts";
import type { IncludedExtensionsResult } from "./included-extensions.ts";
import type { DesktopFlags, FlagPatch } from "../state/desktopFlags.ts";
import type { SessionPane } from "./panes.ts";
import type { SavedPins } from "./pins.ts";
import type { ProjectRequestName, ProjectsResult, StartProjectCoordinatorResult } from "./projects.ts";
import type { SavedSessionTags, SessionIcon, SessionTagColor } from "./session-tags.ts";
import type { MoveSessionOutcome } from "./sessionMove.ts";
import type { TrashSessionResult } from "../../../../src/host/session-trash-client.ts";
import type { ArcHomeSettings } from "./arcHomeSettings.ts";
import type { SidebarSettings } from "./sidebarSettings.ts";
import type { ImportedThemeSummary } from "../theme/imported.ts";
import type { ThemeChoice } from "../theme/tokens.ts";
import type { CatalogListResult, CatalogPreviewResult } from "./extension-catalog.ts";
import type { ExtensionChangeResult, ExtensionPreviewResult } from "./extensions.ts";
import type { ExtensionCommandResult } from "./extension-commands.ts";
import type { ExtensionLogLevel, ExtensionMainResult } from "./desktop-extensions.ts";
import type { BrowserBounds, BrowserHandoffAnswer, BrowserState, BrowserToolsApproval } from "../browser/native-types.ts";
import type { ProjectPanelBounds, ProjectPanelCommand, ProjectPanelSnapshot, ProjectPanelState } from "../projects/panel-protocol.ts";
import type { AgentInfo, SkillInfo, SourceInfo } from "../customize/wire.ts";
import type { UpdateAction, UpdateState } from "./updates.ts";
import type {
    StorageCleaned,
    StorageCleanupArea,
    StorageMeasured,
    StoragePreviewed,
} from "./storage.ts";
import type { FileLineChange, GitTask, GitTaskReply } from "../../../shared/git-wire.ts";
import type {
    SearchProviderAction,
    SearchProvidersResult,
    SearchProviderVerifyResult,
} from "./search-providers.ts";

export type {
    SearchProviderAction,
    SearchProviderChoice,
    SearchProviderKeySource,
    SearchProviderRow,
    SearchProvidersResult,
    SearchProvidersState,
    SearchProviderVerifyResult,
} from "./search-providers.ts";

export type { DesktopArcOperation } from "./arc-operations.ts";
export type DesktopArcResult<N extends DesktopArcOperation> =
    | { readonly ok: true; readonly result: HostArcOperationResults[N] }
    | { readonly ok: false; readonly code: ArcOperationErrorCode | "result_too_large" | "transport"; readonly message: string };

export type { FileLineChange } from "../../../shared/git-wire.ts";
export type { TrashSessionResult } from "../../../../src/host/session-trash-client.ts";

export type DesktopPhase = "starting" | "waiting" | "attached";

export interface LocalPreviewScope {
    readonly ok: true;
    readonly token: string;
    readonly url: string;
}

export type LocalPreviewResult = LocalPreviewScope | HostRequestFailure;

export type { ChatPane, SessionPane } from "./panes.ts";

export type DesktopEvent =
    | { readonly type: "phase"; readonly phase: DesktopPhase }
    | {
        readonly type: "ready";
        readonly pid: number;
        readonly socketPath: string;
        readonly buildId: string | null;
        readonly home: string;
    }
    | { readonly type: "question"; readonly id: string; readonly text: string }
    // Cmd (Ctrl) went down or up where the window's page cannot hear it.
    | { readonly type: "primary_modifier"; readonly down: boolean }
    | { readonly type: "boot_warning"; readonly detail: string }
    | { readonly type: "frame"; readonly text: string }
    // False while the window is hidden or minimized.
    | { readonly type: "window_shown"; readonly shown: boolean }
    // One line from the watch connection of a session being viewed.
    | { readonly type: "session_frame"; readonly pane: SessionPane; readonly agentId: string; readonly text: string }
    | { readonly type: "session_closed"; readonly pane: SessionPane; readonly agentId: string; readonly reason: string }
    | { readonly type: "disconnected"; readonly reason: string }
    | { readonly type: "failed"; readonly message: string }
    // A native menu item or shortcut asking the page to run one of its commands.
    | { readonly type: "command"; readonly id: string; readonly findTarget?: "main" | "browser" }
    | { readonly type: "browser_find_count"; readonly query: string; readonly current: number; readonly total: number }
    | { readonly type: "browser_loaded"; readonly url: string; readonly title: string }
    | {
        readonly type: "missing_cli";
        readonly message: string;
        readonly checked: readonly string[];
    }
    // The installed release is another build than this app, so the app did not start its host.
    | {
        readonly type: "build_changed";
        readonly message: string;
        readonly clientBuildId: string;
        readonly installedBuildId: string;
    }
    // The window was relaunched into the installed build; the page opens the session the last window showed,
    // and puts the composer text that window held back in its composer.
    | { readonly type: "reopen_session"; readonly agentId: string; readonly draft?: string }
    // Asks the window to show an item opened from outside the app, such as `vera open`.
    | { readonly type: "open_item"; readonly target: OpenTarget; readonly title: string; readonly workspace?: string; readonly chat?: boolean }
    | { readonly type: "open_item_failed"; readonly message: string }
    | { readonly type: "update_state"; readonly state: UpdateState };

// The most folder paths one existence check accepts.
export const MAX_FOLDER_CHECKS = 64;

// One folder lists at most this many entries.
export const MAX_FOLDER_ENTRIES = 500;

export interface FolderEntry {
    readonly name: string;
    readonly folder: boolean;
}

// `cut` is set when the folder had more entries than the list holds.
export type FolderListing =
    | { readonly ok: true; readonly entries: readonly FolderEntry[]; readonly cut: boolean }
    | { readonly ok: false; readonly reason: string };

// A file preview holds at most this many bytes from the start of the file.
export const MAX_FILE_PREVIEW_BYTES = 256 * 1024;

// `size` is the whole file's length in bytes; `cut` is set when the text stops before the end.
export type FilePreview =
    | { readonly ok: true; readonly text: string; readonly size: number; readonly cut: boolean }
    | { readonly ok: false; readonly reason: string };

// Editing reads and saves a whole text file, so it is bounded more tightly than a diff view.
export const MAX_FILE_EDIT_BYTES = 2 * 1024 * 1024;
// Edit mode renders every line, so a many-line file stays in the virtualized read-only viewer.
export const MAX_FILE_EDIT_LINES = 6_000;
// Loaded edit text across open tabs; drafts are never kept beyond their tabs.
export const MAX_FILE_EDIT_DRAFT_BYTES = 8 * 1024 * 1024;

export type FileEditLineEnding = "\n" | "\r\n" | "\r";

// `text` always uses \n. `revision` names the exact disk bytes and the file's identity.
export type FileEditRead =
    | {
        readonly ok: true;
        readonly text: string;
        readonly revision: string;
        readonly size: number;
        readonly lines: number;
        readonly bom: boolean;
        readonly eol: FileEditLineEnding;
    }
    | { readonly ok: false; readonly reason: string };

export interface FileEditDisk {
    readonly text: string;
    readonly revision: string;
}

export type FileEditSave =
    | { readonly ok: true; readonly revision: string; readonly size: number; readonly lines: number }
    | { readonly ok: false; readonly kind: "conflict"; readonly reason: string; readonly disk?: FileEditDisk }
    | { readonly ok: false; readonly kind: "error"; readonly reason: string };

export type ConfigFileRead =
    | { readonly ok: true; readonly name: string; readonly path: string; readonly text: string; readonly revision: string }
    | { readonly ok: false; readonly reason: string };

export interface CreatedSession {
    readonly ok: true;
    readonly agentId: string;
    readonly workspace: string;
}

export interface CreateSessionFailure {
    readonly ok: false;
    // Phrased for the person; never raw error text.
    readonly reason: string;
}

export type CreateSessionResult = CreatedSession | CreateSessionFailure;

export interface HostRequestFailure {
    readonly ok: false;
    // Phrased for the person; never raw error text.
    readonly reason: string;
}

export interface HostModelsAnswer {
    readonly ok: true;
    // The host's `model_settings`; the page parses it.
    readonly settings: unknown;
    // The change landed but the provider's model list could not be read.
    readonly warning?: string;
}

export type HostModelsResult = HostModelsAnswer | HostRequestFailure;

export type ModelOperationKind = "keep" | "unkeep" | "verify";

export interface ModelCheck {
    readonly provider: string;
    readonly model: string;
    readonly status: "passed" | "failed";
    readonly reason?: string;
}

export interface ModelOperationAnswer {
    readonly ok: true;
    readonly results: readonly ModelCheck[];
    readonly settings?: unknown;
}

export type ModelOperationResult = ModelOperationAnswer | HostRequestFailure;

export interface BranchedSession {
    readonly ok: true;
    readonly agentId: string;
    readonly workspace: string;
    // The text of the prompt the fork stopped before, for the composer.
    readonly prompt: string;
}

export type BranchSessionResult = BranchedSession | HostRequestFailure;

export interface ClosedSession {
    readonly ok: true;
    // False when the host dropped the conversation rather than keeping it to resume.
    readonly retained: boolean;
}

export type CloseSessionResult = ClosedSession | HostRequestFailure;

export interface OpenedSidekick {
    readonly ok: true;
    readonly agentId: string;
}

export type OpenSidekickResult = OpenedSidekick | HostRequestFailure;

export interface SyncedSidekick {
    readonly ok: true;
    // "stale": the primary was rewound past what the sidekick holds, so a new sidekick is needed.
    // "busy": the primary is mid-turn, so the sidekick was not caught up.
    readonly decision: "ok" | "stale" | "busy";
}

export type SyncSidekickResult = SyncedSidekick | HostRequestFailure;

export type SessionSearchKind = "user_message" | "agent_message" | "tool_command" | "file_edit";

export interface SessionSearchHit {
    readonly kind: SessionSearchKind;
    readonly snippet: string;
    readonly entryId: string | null;
}

export interface SessionSearchMatch {
    readonly agentId: string;
    readonly title: string;
    readonly workspace: string;
    // Milliseconds since the epoch; NaN when the host sent a time this client could not read.
    readonly updatedAt: number;
    readonly hits: readonly SessionSearchHit[];
}

export interface SessionSearchRequest {
    readonly query: string;
    readonly workspace?: string;
    // Searches only this session.
    readonly agentId?: string;
    // That session's file, which may be outside the session directory.
    readonly sessionPath?: string;
    // Set by the Search page. A query replaces only an older one from the same surface.
    readonly surface?: "page";
}

export interface SessionSearchAnswer {
    readonly ok: true;
    readonly matches: readonly SessionSearchMatch[];
    // True when more sessions matched than the host returns at once.
    readonly truncated: boolean;
}

export type SessionSearchResult = SessionSearchAnswer | HostRequestFailure;

export interface ExtensionFailure {
    // The manifest id, or the configured path when the manifest did not load.
    readonly extensionId: string;
    readonly message: string;
}

export interface ExtensionFailuresAnswer {
    readonly ok: true;
    readonly failures: readonly ExtensionFailure[];
}

export type ExtensionFailuresResult = ExtensionFailuresAnswer | HostRequestFailure;

export interface NewSessionAgentsAnswer {
    readonly ok: true;
    // The agent a session created there starts on.
    readonly startsOn: string;
    readonly agents: readonly AgentInfo[];
    readonly notices: readonly string[];
}

export type NewSessionAgentsResult = NewSessionAgentsAnswer | HostRequestFailure;

export interface FolderCustomizationsAnswer {
    readonly ok: true;
    readonly skills: readonly SkillInfo[];
    // The agent a session created there starts on.
    readonly startsOn: string;
    readonly agents: readonly AgentInfo[];
    readonly sources: readonly SourceInfo[];
    // What the skills, agents and sources each warned about, without repeats.
    readonly warnings: readonly string[];
    // What the skills loader warned about, without repeats.
    readonly skillWarnings: readonly string[];
    // True when the requested folder no longer exists or is not a folder.
    readonly folderMissing: boolean;
}

export type FolderCustomizationsResult = FolderCustomizationsAnswer | HostRequestFailure;

export interface ServedPage {
    readonly label: string;
    // A path on the page server, such as /usage or /x/<extension>/<page>.
    readonly path: string;
    // The extension that adds the page; Vera's own pages have none.
    readonly extensionId?: string;
    readonly pageId?: string;
    readonly about?: string;
    // True when the extension gave the page its own pane.
    readonly pane?: true;
    readonly preferredArea?: VeraPageArea;
    // "library" lists the page on the Library page, not in the sidebar.
    readonly place?: "library";
    readonly library?: ServedPageLibrary;
    // Part of Vera. An installed page is on the Library page and gets a sidebar row only when the user pins it.
    readonly shipped?: true;
}

export interface ServedPageLibrary {
    // A page route that lists the page's items in the Library.
    readonly items?: string;
    readonly new?: ServedPageLibraryNew;
    // A page route that deletes one item, posted `{ id }`.
    readonly delete?: string;
    // A page route that stars or unstars one item, posted `{ id, starred }`.
    readonly star?: string;
}

export interface ServedPageLibraryNew {
    readonly label: string;
    readonly query: Readonly<Record<string, string>>;
}

export interface LibraryItemsRequest {
    // 1 to 200.
    readonly limit: number;
    // `<extensionId>/<pageId>`; without it every library page is read.
    readonly page?: string;
    // Only starred items, read only from pages that declare `star`.
    readonly starred?: boolean;
}

export interface LibraryItemActionRequest {
    // `<extensionId>/<pageId>`.
    readonly page: string;
    readonly id: string;
    readonly action: "delete" | "star" | "unstar";
}

export type LibraryItemActionResult = { readonly ok: true } | HostRequestFailure;

export interface LibraryItem {
    readonly extensionId: string;
    readonly pageId: string;
    readonly id: string;
    readonly title: string;
    readonly updatedAt: string;
    // What opens the item in its page.
    readonly query: Readonly<Record<string, string>>;
    // Page-server path of an image, when the item has one.
    readonly previewPath?: string;
    readonly excerpt?: string;
    readonly starred?: boolean;
}

export interface LibraryItemsAnswer {
    readonly ok: true;
    // The page server base URL, ending in a slash.
    readonly url: string;
    // Newest first.
    readonly items: readonly LibraryItem[];
    readonly total: number;
    // Library pages whose items could not be read; they contribute no items.
    readonly failed: readonly { readonly extensionId: string; readonly pageId: string }[];
}

export type LibraryItemsResult = LibraryItemsAnswer | HostRequestFailure;

export interface ServedPagesAnswer {
    readonly ok: true;
    // The page server base URL, ending in a slash.
    readonly url: string;
    // Vera's own pages first, then the ones extensions add.
    readonly pages: readonly ServedPage[];
    // Set when the extension pages could not be listed; Vera's own pages are still there.
    readonly extensionsFailure?: string;
}

export type ServedPagesResult = ServedPagesAnswer | HostRequestFailure;

export interface UsageLifetime {
    // Cumulative prompt tokens, including cached and cache-write input.
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly calls: number;
    readonly compactions: number;
}

export type UsageLifetimeResult =
    | { readonly ok: true; readonly lifetime: UsageLifetime }
    | { readonly ok: false; readonly reason: string };

export interface ProviderStatus {
    readonly id: string;
    readonly name: string;
    readonly methods: readonly ("key" | "browser")[];
    readonly connected: boolean;
    readonly catalog_connected: boolean;
    readonly enabled: boolean;
    readonly connected_by?: "key" | "browser" | "environment" | "none";
    readonly endpoint?: string;
    readonly protocol?: ProviderDeclarationProtocol;
    readonly custom: boolean;
}
export interface ProviderSave {
    readonly provider: string;
    readonly key: string;
    readonly endpoint: string;
    readonly protocol: ProviderDeclarationProtocol;
    readonly custom: boolean;
    readonly editing?: string;
    readonly label?: string;
    readonly model_source?: string;
    readonly api_key_env?: string;
}
export interface DirectoryMatch {
    readonly id: string;
    readonly name: string;
    readonly host: string;
    readonly api: string;
    readonly protocol: ProviderDeclarationProtocol;
    readonly env?: string;
}
export type ProviderDirectoryResult = { readonly ok: true; readonly matches: readonly DirectoryMatch[]; readonly total: number } | HostRequestFailure;
export type ProviderListResult = { readonly ok: true; readonly providers: readonly ProviderStatus[]; readonly needsSetup: boolean } | HostRequestFailure;
export type ProviderResult = { readonly ok: true; readonly provider: ProviderStatus } | HostRequestFailure;

export interface FeedbackSaveRequest {
    readonly kind: "bug" | "feature";
    readonly title: string;
    readonly description: string;
    readonly image_paths: readonly string[];
    readonly session_id?: string;
}
export type FeedbackSaveResult = { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string };

export type PluginInstallPreviewResult =
    | { readonly ok: true; readonly token: string; readonly preview: PluginInstallPreview }
    | { readonly ok: false; readonly cancelled: true }
    | { readonly ok: false; readonly reason: string };

// What the one install picker may hand back: a folder, a package file, or either. Outside macOS "any" is a folder.
export type InstallChooserSource = "any" | "folder" | "file";

// The preview of whatever the picker held, tagged with the flow it goes to; cancelling gives `cancelled` only.
export type PluginInstallChoice =
    | ({ readonly kind: "plugin" } & PluginInstallPreviewResult)
    | ({ readonly kind: "extension" } & ExtensionPreviewResult)
    | { readonly kind: "cancelled" };

export type PluginInstallResult =
    | { readonly ok: true; readonly result: InstalledPluginResult }
    | { readonly ok: false; readonly reason: string };

// An id from the catalog in clients/ui/src/plugins/catalog.ts.
export type PluginCatalogId = string;

export interface PluginRecordState {
    readonly name: string;
    readonly version?: string;
    readonly description?: string;
    readonly enabled: boolean;
    /** The installed copy's folder, for "Open folder". */
    readonly installed_path?: string;
    /** True only when the install was opened from the catalog id that matches this plugin's name. */
    readonly from_catalog: boolean;
    /** Names of the OAuth HTTP servers the package declares. */
    readonly sign_in_servers: readonly string[];
}

export type PluginStateResult =
    | { readonly ok: true; readonly record: PluginRecordState | null }
    | HostRequestFailure;

export type PluginActionAnswer =
    | { readonly ok: true; readonly enabled?: boolean; readonly warning?: string }
    | HostRequestFailure;

export interface McpLoginState {
    readonly signedIn: boolean;
    /** What a live check of the stored credential found, when one ran. */
    readonly status?: "ok" | "expired" | "unreachable" | "renewing";
}

export type McpLoginResult =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: string };

export type McpSignOutResult =
    | { readonly ok: true; readonly revoked?: boolean }
    | { readonly ok: false; readonly reason: string };

/**
 * The host restarted and answers again, or the reason it did not. `restarted`
 * is false when the old host is still connected, and true when a new host was
 * started but was not up in time.
 */
export type IdleReconnectResult =
    | { readonly ok: true }
    | { readonly ok: false; readonly restarted: boolean; readonly reason: string };

export interface CutShortRecord {
    readonly session_id: string;
    readonly cause: "stop" | "update" | "crash";
    readonly at: string;
}

export type ArcAssessResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

export interface DesktopBridge {
    listCutShort(): Promise<readonly CutShortRecord[]>;
    dismissAllCutShort(): Promise<boolean>;
    reportCutShortOpened(agentId: string): void;
    arc<N extends DesktopArcOperation>(name: N, params: ArcOperationParams[N]): Promise<DesktopArcResult<N>>;
    // Settles when the assessment is saved, refused or cancelled. The report is read with `get_health`.
    assessArc(noteIds: readonly string[]): Promise<ArcAssessResult>;
    cancelArcAssessment(): void;
    // The host's project records; the page parses the reply.
    // Absent when vera.projects is in disabled_included_extensions.
    // `desktop.centerTabs` from Home config, read when the desktop started.
    readonly centerTabs?: CenterTabsConfig;
    projects?(name: ProjectRequestName, payload: Record<string, unknown>): Promise<ProjectsResult<unknown>>;
    startProjectCoordinator?(projectId: string): Promise<StartProjectCoordinatorResult>;
    // Absent when experimental.feedback is off in config.json.
    captureFeedback?(): Promise<string | undefined>;
    saveFeedback?(request: FeedbackSaveRequest): Promise<FeedbackSaveResult>;
    readonly platform: string;
    readonly windowTranslucencySupported?: boolean;
    consumeWindowClose(): boolean;
    start(): void;
    reconnect(): void;
    // Stops the host once its turns end, then starts a fresh one.
    reconnectWhenIdle(): Promise<IdleReconnectResult>;
    answer(id: string, yes: boolean): void;
    send(text: string): void;
    // Opens the pane's watch connection for a session, closing any earlier one in that pane.
    watchSession(pane: SessionPane, agentId: string): void;
    // Sends one request line on the pane's watch connection, such as a history page request.
    sendSession(pane: SessionPane, text: string): void;
    unwatchSession(pane: SessionPane): void;
    // Tells the shell which session the page shows, so a relaunch can reopen it. Undefined on any other page.
    reportSessionShown(agentId: string | undefined): void;
    // Tells the shell the window listens for `open_item`, so it can hand over requests it held.
    openItemsReady(): void;
    // Tells the shell what the main composer of the shown session holds, so an update relaunch can hand it to the next window.
    reportComposerDraft(agentId: string | undefined, text: string): void;
    // The shell's current update state; later changes arrive as `update_state` events.
    updateState(): Promise<UpdateState | undefined>;
    updateAct(action: UpdateAction): void;
    // Starts a new session holding the conversation before one of the source session's prompts.
    branchSession(agentId: string, boundaryId: string): Promise<BranchSessionResult>;
    // Starts a new session holding a copy of the whole conversation. The result's prompt is empty.
    cloneSession(agentId: string): Promise<BranchSessionResult>;
    // Opens the readonly sidekick the terminal's /btw opens: a hidden-boundary branch of the whole conversation that is deleted once nothing holds it open.
    openSidekick(primaryAgentId: string): Promise<OpenSidekickResult>;
    // Catches a sidekick up with its primary's finished turns.
    syncSidekick(sidekickAgentId: string): Promise<SyncSidekickResult>;
    // Stops a session and parks it, as closing its last window would.
    closeSession(agentId: string): Promise<CloseSessionResult>;
    // Opens the native folder picker and asks the host to move the session to the folder chosen; a chat's files go with it.
    // The host ends the session's watch connections while it moves, so the page attaches again after "moved".
    moveSession(agentId: string): Promise<MoveSessionOutcome>;
    setSessionArchived(agentId: string, archived: boolean): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
    // Moves the session's files to the system Trash. A session that is still working is refused with
    // reason "busy" unless force is set, which stops it and its live descendants first.
    trashSession(agentId: string, force?: boolean): Promise<TrashSessionResult>;
    // Asks the attached host to create a session in an absolute folder, in the approval mode given or the host default.
    // With no folder the host creates a chat, a session that works in a folder of its own.
    // With notesOffer true the session may offer to keep notes; the host fixes that when it creates the session.
    createSession(workspace: string | undefined, approvalMode?: string, notesOffer?: boolean): Promise<CreateSessionResult>;
    messageSessions(sessionIds: readonly string[], text: string, origin: MessageSessionsOrigin): Promise<MessageSessionsResult>;
    contextReport(agentId: string, request: ContextReportRequest): Promise<ContextReportResult>;
    // The open session's cumulative work, read from its session file by the page server.
    // Include subagents counts delegated sessions and leaves forks out.
    usageLifetime(agentId: string, includeSubagents: boolean): Promise<UsageLifetimeResult>;
    // The host's models, shortlist and connected providers for a folder, or the host's own folder.
    // A session whose role is coordinator reports its own context ceiling.
    readModelSettings(workspace?: string, sessionId?: string): Promise<HostModelsResult>;
    listProviders(): Promise<ProviderListResult>;
    searchProviderDirectory(query: string): Promise<ProviderDirectoryResult>;
    saveProvider(input: ProviderSave): Promise<ProviderResult>;
    signInProvider(provider: string): Promise<ProviderResult>;
    selectProviderModel(provider: string, model: string): Promise<{ readonly ok: true } | HostRequestFailure>;
    cancelProviderSignIn(): void;
    // Asks one provider for its model list again.
    refreshCatalog(provider: string, workspace?: string): Promise<HostModelsResult>;
    // Removes a provider's saved connection and what Vera learned about its models.
    forgetProvider(provider: string, workspace?: string): Promise<HostModelsResult>;
    // Keeps a provider's setup but stops new use, or uses it again and reads its models.
    setProviderEnabled(provider: string, enabled: boolean, workspace?: string): Promise<HostModelsResult>;
    // Adds a model to the shortlist, removes it, or probes it with a live request.
    operateModel(operation: ModelOperationKind, provider: string, model: string, workspace?: string): Promise<ModelOperationResult>;
    // Sets the context limit in tokens, or removes the override with null. A project coordinator's
    // session writes its project's key; every other session and no session write the global key.
    setContextLimit(tokens: number | null, workspace?: string, sessionId?: string): Promise<HostModelsResult>;
    // Every tool a new session could have, and the home's tool_loading setting. Needs no session.
    readToolSettings(): Promise<ToolSettings>;
    // Saves tool_loading entries, null removing one, and answers with the list as it reads afterwards.
    setToolLoading(patch: ToolLoadingPatch): Promise<ToolSettings | undefined>;
    // The home's model assignments, read from its config.json by the shell rather than the host.
    readAssignments(): Promise<AssignmentsResult>;
    // Which included extensions config.json turns off. Each call runs one short task process.
    readIncludedExtensions(): Promise<IncludedExtensionsResult>;
    // Writes one assignment change to the home's config.json; the host picks it up on its next read.
    editAssignment(change: AssignmentChange): Promise<AssignmentWriteResult>;
    // Writes one model to every assignment. Subagents keep the rest of their list, the classifier its failsafe.
    assignToAll(provider: string, model: string): Promise<AssignAllResult>;
    // Searches what was said in the home's sessions; titles are not searched.
    searchSessions(request: SessionSearchRequest): Promise<SessionSearchResult>;
    // The palette's other tabs. Notes and Artifacts go through the page server, Scheduled through the host.
    searchNotes(request: NotesSearchRequest): Promise<NotesSearchResult>;
    previewNote(id: string): Promise<NotesPreviewResult>;
    pinNotesSearch(request: NotesPinRequest): Promise<NotesPinResult>;
    listArtifacts(): Promise<ArtifactListResult>;
    listSchedules(): Promise<ScheduleListResult>;
    // Reads the Notes view, or saves it when given one. Undefined when Notes does not answer.
    notesView?(view?: "tree" | "split"): Promise<"tree" | "split" | undefined>;
    // Extensions the host tried to load at start and could not.
    readExtensionFailures(): Promise<ExtensionFailuresResult>;
    // The agents a session created in a folder would offer, or in a chat when there is no folder.
    // A host that predates the request answers with a failure.
    readNewSessionAgents(workspace: string | undefined): Promise<NewSessionAgentsResult>;
    // What a session created in a folder would load, or in a chat when there is no folder, read without a session.
    // A host that predates the request answers with a failure.
    readFolderCustomizations(workspace: string | undefined): Promise<FolderCustomizationsResult>;
    // Measures the home now, or answers with the last measurement unless refresh is true.
    measureStorage(refresh: boolean): Promise<StorageMeasured>;
    // What cleaning one area would remove, counting only items idle at least this many days.
    previewStorageCleanup(area: StorageCleanupArea, maxAgeDays: number): Promise<StoragePreviewed>;
    // Removes those items; the host re-checks each one is still stale and unowned.
    runStorageCleanup(area: StorageCleanupArea, maxAgeDays: number): Promise<StorageCleaned>;
    // The host's page server address and the pages it serves.
    readServedPages(): Promise<ServedPagesResult>;
    // Items of the Library pages, read by the host from the page server.
    readLibraryItems(request: LibraryItemsRequest): Promise<LibraryItemsResult>;
    // Deletes, stars or unstars one Library item through its page's declared route.
    libraryItemAction(request: LibraryItemActionRequest): Promise<LibraryItemActionResult>;
    // The text of one item preview, from the path the item named; undefined when it cannot be read as a small SVG.
    readLibraryPreview(previewPath: string): Promise<string | undefined>;
    verifyPageServerFrame(name: string, pagePath: string): Promise<{ readonly identity: string; readonly generation: number; readonly documentGeneration: number } | undefined>;
    beginPageServerFileSave(frameName: string, pagePath: string, name: string, bounds: { x: number; y: number; width: number; height: number }, focused: boolean): Promise<string | undefined>;
    completePageServerFileSave(ticket: string, url: string): Promise<void>;
    cancelPageServerFileSave(ticket: string): Promise<void>;
    // Opens a page server path in the system browser; false when there is no page server to open it on.
    openServedPage(path: string): Promise<boolean>;
    // Opens an http or https address in the system browser; false when it was refused.
    openExternalUrl(url: string): Promise<boolean>;
    browser(command: string, value?: string | number | boolean | null | BrowserBounds | BrowserHandoffAnswer | BrowserToolsApproval): Promise<BrowserState>;
    // The native surface the project panel renders into. Bounds are CSS pixels of this window.
    // A snapshot is pushed down; the other commands open, move, hide or destroy the view.
    projectPanel(command: "snapshot", value: ProjectPanelSnapshot): void;
    projectPanel(command: "open" | "bounds" | "hide" | "destroy", value?: ProjectPanelBounds | null): Promise<ProjectPanelState>;
    // Commands the panel sent up, already parsed by the main process. Zoom is this window's zoom factor.
    onProjectPanelCommand(listener: (command: ProjectPanelCommand, zoom: number) => void): () => void;
    // The native panel view failed to load or crashed; the window draws the panel itself.
    onProjectPanelFailure(listener: (reason: string) => void): () => void;
    searchBrowserFind(query: string): void;
    moveBrowserFind(forward: boolean): void;
    closeBrowserFind(restoreFocus: boolean): void;
    // Opens a folder in the system file manager; false when it could not be opened.
    revealFolder(folder: string): Promise<boolean>;
    openSkillsFolder(scope: "home" | "folder", workspace?: string): Promise<boolean>;
    // Opens a file with the system default application; false when it could not be opened.
    openFile(path: string): Promise<boolean>;
    // The given absolute paths that exist as directories, at most MAX_FOLDER_CHECKS of them.
    existingFolders(folders: readonly string[]): Promise<readonly string[]>;
    // Opens the native folder picker; undefined when cancelled.
    chooseFolder(): Promise<string | undefined>;
    // The folder dialog with several folders selectable; empty when cancelled.
    chooseFolders(): Promise<readonly string[]>;
    // Whether the running host can give a session extra folders.
    sessionFoldersSupported?(): Promise<boolean>;
    // Opens the native picker for image files; empty when cancelled.
    chooseImages(): Promise<readonly string[]>;
    checkComposerFile(path: string, workspace: string | undefined, chat: boolean): Promise<{ readonly kind?: "file" | "folder"; readonly error?: string }>;
    prepareComposerFiles(paths: readonly string[], workspace: string, chat: boolean): Promise<{ readonly paths?: readonly string[]; readonly error?: string }>;
    // The file's path on disk, or undefined for data with no file behind it, such as a pasted bitmap.
    pathForFile(file: File): string | undefined;
    // Writes pasted image bytes to a file the host can read; undefined when the type or size is refused.
    savePastedImage(data: Uint8Array, mediaType: string): Promise<string | undefined>;
    // The checked-out branch of a folder's git repository, or undefined when none.
    readBranch(folder: string): Promise<string | undefined>;
    // Reads Git state, changes, paths or search results in a one-request task process.
    gitRead(task: GitTask): Promise<GitTaskReply>;
    // Reads changed line ranges against HEAD in the Vera Git task; null means unavailable.
    readFileChanges(folder: string, path: string): Promise<FileLineChange[] | null>;
    // One level of a folder on this machine, read by the window rather than the host.
    listFolder(folder: string): Promise<FolderListing>;
    // The start of a text file on this machine, read by the window rather than the host.
    // With a root, a path whose real path leaves it is refused.
    readFilePreview(path: string, root?: string): Promise<FilePreview>;
    // Reads a whole file for editing only when the host says it belongs to this session.
    readFileForEdit(agentId: string, path: string): Promise<FileEditRead>;
    // Saves a draft when the disk revision still matches; never overwrites a changed file.
    saveFileEdit(agentId: string, path: string, revision: string, text: string): Promise<FileEditSave>;
    // Reads config.json from the selected Vera home for the config editor.
    readConfigFile(): Promise<ConfigFileRead>;
    // Saves one of those files; main refuses text that is not a JSON object.
    saveConfigFile(revision: string, text: string): Promise<FileEditSave>;
    // Lets the window route Cmd+F to the editor only while its surface holds focus.
    reportFilesEditorFocus(focused: boolean): void;
    openLocalPreview(root: string, path: string): Promise<LocalPreviewResult>;
    closeLocalPreview(token: string): void;
    // Tells the shell how tall the drawn title bar is so native window controls can center in it.
    setTitleBarHeight(height: number): void;
    // Tells the shell the page surface color so the native window matches it while it resizes.
    setWindowBackground(color: string, translucent: boolean): void;
    // Tells the shell which theme is active so the View menu can check it.
    setTheme(choice: ThemeChoice): void;
    // The imported themes saved under the home, read again from disk.
    loadImportedThemes(): Promise<readonly ImportedThemeSummary[]>;
    // Runs a command of an enabled extension included with Vera in a task process. A command with a file filter
    // opens the native picker first. `pick` is a key from the command's last `pick` answer.
    runExtensionCommand(command: string, pick?: string, onProgress?: (result: ExtensionCommandResult) => void, frameName?: string): Promise<ExtensionCommandResult>;
    // The desktop extensions, installed and included, and the themes of the enabled ones, read again from disk.
    listDesktopExtensions(): Promise<ExtensionChangeResult>;
    // Opens the native picker for a package, unpacks it in a task process and returns what it holds; nothing is installed yet.
    // Installs the package the preview named, replacing an installed extension of the same id.
    installDesktopExtension(token: string): Promise<ExtensionChangeResult>;
    // Deletes the unpacked package the preview named.
    cancelDesktopExtension(token: string): void;
    // Opens a native folder picker and previews the chosen plugin; the token cannot select another path.
    // A catalog id previews that build's own package instead, without a picker.
    previewPluginInstall(source?: PluginCatalogId): Promise<PluginInstallPreviewResult>;
    // Opens one picker for a plugin folder or a desktop extension package and previews what was chosen. Nothing is
    // installed yet; the existing confirm and cancel calls finish it. The renderer never supplies a path.
    choosePluginToInstall(from: InstallChooserSource): Promise<PluginInstallChoice>;
    // Installs only the source folder retained for the preview token.
    installPlugin(token: string): Promise<PluginInstallResult>;
    // Names of installed, turned-on plugins with an OAuth server that has no usable stored sign-in. Reads the stored
    // tokens only and makes no network request.
    pluginsNeedingSignIn(): Promise<readonly string[]>;
    // The installed record the shell holds for a plugin, or null when it is not installed.
    readPluginState(name: string): Promise<PluginStateResult>;
    // The same registry change `vera plugin enable` and `disable` make.
    setPluginEnabled(name: string, enabled: boolean): Promise<PluginActionAnswer>;
    // The same registry change `vera plugin remove` makes.
    removePlugin(name: string): Promise<PluginActionAnswer>;
    // Whether the MCP token store has a token for this server.
    readMcpLogin(server: string): Promise<McpLoginState>;
    // Runs the OAuth login for an installed plugin server in a task process and writes the vera.mcp token store.
    mcpLogin(server: string): Promise<McpLoginResult>;
    // Stops a sign-in that is waiting on the browser and releases its loopback port.
    mcpLoginCancel(): void;
    // Deletes the stored token; the host drops the server's tools at its next start.
    mcpSignOut(server: string): Promise<McpSignOutResult>;
    setDesktopExtensionEnabled(id: string, enabled: boolean): Promise<ExtensionChangeResult>;
    // Deletes an installed extension. An extension included with Vera is refused.
    removeDesktopExtension(id: string): Promise<ExtensionChangeResult>;
    // Fetches the extension catalog this build names, in a task process. Called when Discover opens; the list is not kept.
    openExtensionCatalog(): Promise<CatalogListResult>;
    // Downloads one theme from the opened catalog, checks it and unpacks it. Install it with `installDesktopExtension`
    // or drop it with `cancelDesktopExtension`, as for a package chosen from a file.
    previewCatalogTheme(id: string): Promise<CatalogPreviewResult>;
    // Drops the list the main process holds. Called when Discover closes.
    closeExtensionCatalog(): void;
    // The main file of an enabled installed extension, read from its own folder.
    readDesktopExtensionMain(id: string): Promise<ExtensionMainResult>;
    // Appends one line to the extension's output log under the home.
    logDesktopExtension(id: string, level: ExtensionLogLevel, text: string): void;
    // The saved layout, or undefined when none is saved or the file was unreadable.
    loadLayout(): Promise<LayoutState | undefined>;
    saveLayout(layout: LayoutState): void;
    // Pinned sessions from the desktop's own directory under the home; none when there is no file.
    loadPins(): Promise<SavedPins>;
    savePins(pins: SavedPins): void;
    loadSessionTags(): Promise<SavedSessionTags>;
    updateSessionTag(id: string, field: "color" | "icon", value: SessionTagColor | SessionIcon | undefined): Promise<SavedSessionTags>;
    showEmojiPanel(): void;
    // The sidebar's own settings, beside pins and the layout; the build's default when there is no file.
    loadSidebarSettings(): Promise<SidebarSettings>;
    saveSidebarSettings(settings: SidebarSettings): void;
    loadArcHomeSettings(): Promise<ArcHomeSettings>;
    saveArcHomeSettings(settings: ArcHomeSettings): void;
    // The desktop's flags from its own directory under the home, each at the file's value or the build default.
    loadFlags(): Promise<DesktopFlags>;
    // Writes the chosen flags and resolves to every flag after the change; undefined when the change was not saved.
    saveFlags(patch: FlagPatch): Promise<DesktopFlags | undefined>;
    // Tells the shell which commands the window has taken out of its menus.
    reportHiddenCommands(ids: readonly string[]): void;
    // The web search providers in fallback order with their key source, and the ones not connected yet.
    readSearchProviders(): Promise<SearchProvidersResult>;
    // Connects, removes, reorders, enables or disables a provider, or sets or removes its key. Answers the new list.
    changeSearchProviders(action: SearchProviderAction): Promise<SearchProvidersResult>;
    // Runs one small real search through the host, which can incur service charges. Answers how many results came back.
    verifySearchProvider(id: string): Promise<SearchProviderVerifyResult>;
    getWindowShown(): boolean | undefined;
    onEvent(listener: (event: DesktopEvent) => void): () => void;
}

declare global {
    interface Window {
        readonly veraDesktop: DesktopBridge;
    }
}
