import type { HostOverrideSettingsPatch } from "./tool-settings-request.ts";
import type { ToolSettings } from "./tool-settings.ts";
import { AttachmentToolCalls } from "./attachment-tool-calls.ts";
import { HOST_CAPABILITY_AGENT_OVERVIEW, HOST_CAPABILITY_AGENT_SESSION_PATH, HOST_CAPABILITY_CLIENT_TOOLS } from "./capabilities.ts";
import { isArcRequest } from "./arc-wire.ts";
import { executeHostArc, type HostArcOwner } from "./arc-operations.ts";
import { contextReport } from "./context-report.ts";
import { ProviderSignInCoordinator } from "./provider-sign-in.ts";
import type { ProviderSignInService } from "../providers/provider-sign-in.ts";
import type { JsonValue, SessionEndReason } from "../sdk/hooks.ts";
import { OVERVIEW_RESPONSE_MAX_BYTES, type ExtensionLoadFailure, type ModelOperationRequest } from "./protocol.ts";
import type { ModelOperationResult, ModelOperationStep } from "../model/model-operations.ts";
import type { ModelTurnSettings } from "../engine/model-settings.ts";
import { isCatalogRefreshRefusal, type CatalogRefreshRefusal } from "./catalog-refresh-refusal.ts";
import { sessionScratchDir } from "../session-scratch.ts";
import { createServer, type Server, type Socket } from "node:net";
import { timingSafeEqual } from "node:crypto";
import { chmod, link, lstat, mkdir, mkdtemp, rmdir, stat, unlink } from "node:fs/promises";
import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import type { HostLogEntry } from "./host-log.ts";

import {
    createHostLockfile,
    defaultHostLockPath,
    defaultHostSocketPath,
    inspectHostLockFile,
    publishHostLockIfAbsent,
    refuseDamagedHostLock,
    type HostLockRecord,
} from "./lockfile.ts";
import type { SessionFactName } from "../store/session-facts.ts";
import { pageSessionListing } from "./session-listing.ts";
import { createSessionArchiveIndex } from "./session-archive.ts";
import {
    checkRecordIdentity,
    processIsAlive,
} from "./process-identity.ts";
import {
    HOST_MIN_COMPATIBLE_PROTOCOL_VERSION,
    HOST_PROTOCOL_VERSION,
    INVALID_ARC_ENVELOPE,
    parseAttachedClientMessage,
    parseHostRequestFrame,
    requestHostIdentity,
    type HostIdentity,
    type HostRequester,
    type HostRequest,
    type AgentLocationFailedResponse,
    type AgentLocationResponse,
    type ShutdownIfIdleResponse,
    type ShutdownForReplacementResponse,
    type StopHostResponse,
    type RestartRecordWire,
    stopWaitWireMessage,
    type CatalogRefreshOutcome,
    type BlockSessionRequest,
    type UnblockSessionRequest,
    type MessageSessionResult,
    type MessageSessionsRequest,
    type StartProjectCoordinatorRequest,
    type AgentReadyResponse,
    type AgentStartFailedResponse,
} from "./protocol.ts";
import type { StopWaitEvent, StopWhenIdleControl } from "./stop-when-idle.ts";
import { OpenItems } from "./open-items.ts";
import type {
    StorageCleanupArea,
    StorageCleanupPreview,
    StorageCleanupResult,
    StorageMeasurement,
} from "./storage-protocol.ts";
import { thisProcessBuildId } from "../release/stamp.ts";
import type {
    CreateRegisteredAgentOptions,
    BranchedRegisteredAgent,
    BranchRegisteredAgentOptions,
    RegisteredAgentSummary,
    RenameSessionOutcome,
} from "./agent-registry.ts";
import type { MoveSessionInput, MoveSessionOutcome } from "./agent-registry/move.ts";
import type { NewSessionAgents } from "./agent-registry/select.ts";
import type { FolderCustomizations } from "./agent-registry/folder-customizations.ts";
import type {
    ImportableSessionListing,
    SessionImportOutcome,
} from "./session-import-service.ts";
import type { AgentAttachment, ResidentAgent } from "./resident-agent.ts";
import { unattendedFromWire } from "./unattended.ts";
import { limitsFromWire } from "./session-limits.ts";
import { CLIENT_ATTACHMENT_QUEUE_LIMITS } from "./attachment-update-queue.ts";
import type { HistoryPageResult } from "./history-page.ts";
import {
    backgroundAgentsSnapshot,
    sameBackgroundAgents,
    NO_BACKGROUND_AGENTS,
    type BackgroundAgentsSnapshot,
} from "./background-agents.ts";
import {
    EMPTY_WORK_INDEX,
    sameWorkIndex,
    type WorkIndexSnapshot,
} from "./work-index.ts";
import type {
    SessionSearchQuery,
    SessionSearchResults,
} from "../store/session-search.ts";
import { acquireHostStartupClaim, type HostStartupClaim } from "./startup-claim.ts";
import { selectedVeraHome, veraRuntimeDirectoryIn } from "../profile-paths.ts";
import { startupClaimPath } from "./windows-pipe.ts";
import {
    ExtensionCommandUnavailableError,
    InvalidExtensionCommandResultError,
    parseExtensionCommandResult,
    type ExtensionCommandDescriptor,
} from "../extensions/commands.ts";
import { ExtensionOperationTimeoutError } from "../extensions/operation.ts";
import { ExtensionRequestError } from "../extensions/request-error.ts";
import {
    ProviderUnavailableError,
    UserFacingError,
    userFacingMessage,
} from "../user-facing-error.ts";
import type { ScheduleOperation } from "../scheduler/types.ts";
import {
    HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
    HOST_CAPABILITY_AGENT_ATTACH_RESUME,
    HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT,
    HOST_CAPABILITY_AGENT_BRANCH_COMPACTION_BARRIERS,
    HOST_CAPABILITY_AGENT_BRANCH_INITIAL_MESSAGES,
    HOST_CAPABILITY_AGENT_BRANCH_OPTIONS,
    HOST_CAPABILITY_AGENT_CONTEXT_SYNC,
    HOST_CAPABILITY_AGENT_HISTORY_PAGING,
    HOST_CAPABILITY_AGENT_IMAGE_READ,
    HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA,
    HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
    HOST_CAPABILITY_AGENT_SUBAGENT_NAME,
    HOST_CAPABILITY_AGENT_TOOL_CALL_IDS,
    HOST_CAPABILITY_AGENT_TOOL_TRUNCATION,
    HOST_CAPABILITY_AGENT_TURN_RESULT,
    HOST_CAPABILITY_SESSION_LIMITS,
    HOST_CAPABILITY_SESSION_UNATTENDED,
    HOST_CAPABILITY_SESSION_SHOW_TERMINAL,
    HOST_CAPABILITY_SESSION_SHOW_WINDOW,
    HOST_CAPABILITY_PROJECT_SESSIONS,
    HOST_CAPABILITY_PROJECT_CHANGES,
    HOST_CAPABILITY_SESSION_TITLE,
    HOST_CAPABILITY_SESSION_ROUTING,
    HOST_CAPABILITY_STOP_WAIT,
    HOST_CAPABILITY_WORK_INDEX,
    negotiateHostCapabilities,
    parseHostCapabilities,
} from "./capabilities.ts";
import type { ImageReadResult } from "../attachments/service.ts";
import { MAX_PENDING_IMAGE_READS } from "./image-read-requests.ts";
import { MAX_FRAME_BYTES } from "./connection.ts";
import { LineBuffer } from "./line-buffer.ts";
import { forwardSessionConnection } from "./pool/forward.ts";
import type { SessionShowHub } from "./session-show.ts";
import type { ProjectSessionHub } from "./project-sessions.ts";
import type { ProjectChangeHub } from "./project-changes.ts";
import { InteractiveAttachmentCoordinator, type AttachmentCoordinator } from "./attachment-coordinator.ts";
import { withAttachedClients } from "./interactive-attachments.ts";

// Both directions share one ceiling: a client that may send a frame this large must not meet a server that silently drops it at a smaller one.
const MAX_REQUEST_BYTES = MAX_FRAME_BYTES;
const MAX_PENDING_EXTENSION_REQUESTS = 16;
const MAX_PENDING_HISTORY_PAGES = 1;
const MAX_PENDING_OVERVIEW_REQUESTS = 2;
const MAX_PENDING_BACKGROUND_COMMAND_COUNTS = 4;
// Idle time, not elapsed time: a frame carrying a large transcript or an attachment streams for longer than this and must not be mistaken for a stalled client.
const REQUEST_TIMEOUT_MS = 1_000;
const REQUEST_CEILING_MS = 60_000;
const INTERACTIVE_DISCONNECT_GRACE_MS = 6_000;

export interface CloseAgentOutcome {
    readonly status: "closed" | "not_found" | "not_owned" | "failed" | "busy";
    readonly sessionRetained?: boolean;
}

export type BlockSessionOutcome =
    | { readonly status: "blocked"; readonly sessionIds: readonly string[] }
    | { readonly status: "rejected"; readonly reason: "not_found" | "failed" };

export type UnblockSessionOutcome =
    | {
        readonly status: "unblocked";
        readonly sessionIds: readonly string[];
        readonly unconfirmedSessionIds?: readonly string[];
    }
    | { readonly status: "rejected"; readonly reason: "not_found" | "failed" };

export interface ProviderEnabledOutcome {
    readonly settings?: ModelTurnSettings;
    /** The change landed but the provider's model list could not be read. */
    readonly warning?: string;
}

export type ExtensionRequestHandler = (
    extensionId: string,
    name: string,
    payload: JsonValue,
    signal: AbortSignal,
) => Promise<JsonValue>;

export interface PageServerExtensionCalls {
    readonly credential: string;
    readonly handlePageRequest: (
        extensionId: string,
        pageId: string,
        name: string,
        payload: JsonValue,
        signal: AbortSignal,
    ) => Promise<JsonValue>;
    readonly handle: (
        callerExtensionId: string,
        extensionId: string,
        name: string,
        payload: JsonValue,
        signal: AbortSignal,
    ) => Promise<JsonValue>;
}

export interface RestartRecordsPort {
    list(): readonly RestartRecordWire[] | Promise<readonly RestartRecordWire[]>;
    dismiss(sessionId: string | null): number | Promise<number>;
}

type ForwardableHostRequest = Extract<HostRequest, { readonly type: "attach" | "branch_agent" | "get_context_report" }>;

function isHostOnlyRequest(request: HostRequest): boolean {
    if (isArcRequest(request)) return true;
    switch (request.type) {
        case "message_sessions":
        case "create_agent":
        case "start_project_coordinator":
        case "resume_agent":
        case "list_agents":
        case "get_work_rows":
        case "background_commands":
        case "locate_agent":
        case "shutdown_if_idle":
        case "shutdown_for_replacement":
        case "stop_host":
        case "cut_stop_wait":
        case "receive_open_items":
        case "answer_open_item":
        case "open_item":
        case "ask_stop_wait_wrap_up":
        case "restart_records":
        case "restart_record_dismiss":
        case "provider_list":
        case "provider_directory":
        case "provider_save":
        case "provider_select_model":
        case "provider_sign_in":
        case "provider_sign_in_cancel":
        case "provider_forget":
        case "provider_set_enabled":
        case "model_operation":
        case "model_settings":
        case "catalog_refresh":
        case "override_settings_update":
        case "refresh_catalogs":
        case "page_server_url":
        case "extension_load_failures":
        case "extension_call":
        case "extension_page_request":
        case "storage_measure":
        case "storage_cleanup_preview":
        case "storage_cleanup":
        case "new_session_agents":
        case "folder_customizations":
        case "list_tool_settings":
        case "list_extension_commands":
        case "checkpoint_stores":
        case "search_sessions":
        case "schedule_operation":
        case "sync_agent_context":
        case "trash_session":
        case "close_agent":
        case "block_session":
        case "unblock_session":
        case "import_session":
        case "list_importable_sessions":
        case "rename_session":
        case "set_session_archived":
        case "move_session":
            return true;
        default:
            return false;
    }
}

export interface StartHostServerOptions {
    readonly arcOwner?: HostArcOwner;
    readonly arcAssessor?: import("./arc-assessor.ts").ArcAssessor;
    readonly readSessionTitles?: import("./session-titles.ts").SessionTitleLookup;
    readonly readSessionWorkspace?: import("./session-workspaces.ts").SessionWorkspaceLookup;
    // How long an open_item request waits for the window to answer.
    readonly openItemWaitMs?: number;
    readonly messageSessions?: (request: MessageSessionsRequest) => Promise<readonly MessageSessionResult[]>;
    readonly scratchDirectory?: (sessionId: string) => string;
    readonly readExtensionState?: (sessionId: string) => import("../extensions/session-state.ts").ExtensionSessionStates;
    readonly socketPath?: string;
    readonly home?: string;
    readonly lockPath?: string;
    readonly pid?: number;
    readonly startedAt?: string;
    readonly buildId?: string;
    readonly log?: (entry: HostLogEntry) => void;
    readonly poolWorkerCount?: number;
    readonly repoRoot?: string;
    readonly startupClaimPath?: string;
    readonly startupClaim?: HostStartupClaim;
    readonly publishBeforeWorkers?: boolean;
    readonly onListening?: (identity: HostIdentity) => Promise<void>;
    // Runs after the startup claim, before this host publishes its lock.
    readonly recoverPrevious?: () => Promise<void>;
    readonly capabilities?: readonly string[];
    readonly locateAgent?: (agentId: string) => Promise<AgentLocationResponse | AgentLocationFailedResponse>;
    readonly readyLocation?: (agentId: string) => Promise<AgentLocationResponse | undefined>;
    readonly readWorkersReady?: () => number;
    readonly readApprovalDefault?: () => string | undefined;
    readonly readUnavailableWorkers?: () => readonly string[];
    readonly readWorkerHealth?: () => readonly { readonly id: string; readonly reason?: string }[];
    readonly forwardHostRequest?: (
        request: HostRequest,
        send: (message: object) => Promise<void>,
        signal: AbortSignal,
    ) => Promise<void>;
    readonly routeRequest?: (request: ForwardableHostRequest) => Promise<string | undefined>;
    readonly attachmentCoordinator?: AttachmentCoordinator;
    readonly limits?: {
        readonly maxRequestBytes?: number;
        readonly requestIdleMs?: number;
        readonly requestCeilingMs?: number;
        readonly interactiveDisconnectGraceMs?: number;
    };
    readonly findAgent?: (
        agentId: string,
    ) => ResidentAgent | undefined | Promise<ResidentAgent | undefined>;
    readonly findResidentAgent?: (agentId: string) => ResidentAgent | undefined;
    readonly readAgentTree?: (rootAgentId: string) => readonly string[];
    /** The attached agent's own live background command count, undefined when the host has no entry for it. */
    readonly readBackgroundCommandCount?: (agentId: string) => number | undefined;
    readonly listAgents?: () =>
        | readonly RegisteredAgentSummary[]
        | Promise<readonly RegisteredAgentSummary[]>;
    readonly readWorkRows?: (ids: readonly string[]) => Promise<Readonly<Record<string, import("./protocol.ts").WorkRowFacts>>>;
    readonly backgroundCommands?: (request: import("./background-commands.ts").BackgroundCommandRequest) => Promise<import("./background-commands.ts").BackgroundCommandResult>;
    readonly listAgentsWithAvailability?: () => Promise<{
        readonly agents: readonly RegisteredAgentSummary[];
        readonly unavailableWorkers: readonly string[];
    }>;
    readonly readModelSettings?: (
        workspace?: string,
        sessionId?: string,
    ) => ModelTurnSettings | undefined | Promise<ModelTurnSettings | undefined>;
    readonly refreshCatalog?: (
        provider: string,
        workspace?: string,
    ) => Promise<ModelTurnSettings | CatalogRefreshRefusal | undefined>;
    readonly refreshCatalogs?: () => Promise<readonly CatalogRefreshOutcome[]>;
    /** Writes the override patch (null clears every lever) and answers with the settings after it; rejects when the write is refused. A sessionId routes a coordinator's contextLimit patch to its project key. */
    readonly updateOverrides?: (
        patch: HostOverrideSettingsPatch | null,
        workspace?: string,
        sessionId?: string,
    ) => Promise<ModelTurnSettings | undefined>;
    readonly handleExtensionRequest?: ExtensionRequestHandler;
    readonly pageServerExtensionCalls?: PageServerExtensionCalls;
    readonly providerSignIn?: ProviderSignInService;
    readonly selectProviderModel?: (provider: string, model: string, signal?: AbortSignal) => Promise<void>;
    readonly forgetProvider?: (provider: string, workspace?: string) => Promise<ModelTurnSettings | undefined>;
    readonly setProviderEnabled?: (provider: string, enabled: boolean, workspace?: string) => Promise<ProviderEnabledOutcome>;
    readonly stopWhenIdle?: StopWhenIdleControl;
    readonly stopWaitObserver?: Pick<StopWhenIdleControl, "observe">;
    readonly restartRecords?: RestartRecordsPort;
    readonly operateModels?: (request: ModelOperationRequest, onResult: (result: ModelOperationResult) => void, onStep: (step: ModelOperationStep) => void) => Promise<ModelTurnSettings | undefined>;
    readonly readPageServer?: () =>
        | { readonly url: string }
        | { readonly unavailable: string }
        | undefined;
    readonly readExtensionLoadFailures?: () => readonly ExtensionLoadFailure[];
    readonly storageMeasure?: (refresh: boolean) => Promise<StorageMeasurement>;
    readonly storageCleanupPreview?: (
        area: StorageCleanupArea,
        maxAgeDays: number,
    ) => Promise<StorageCleanupPreview>;
    readonly storageCleanup?: (
        area: StorageCleanupArea,
        maxAgeDays: number,
    ) => Promise<StorageCleanupResult>;
    readonly readNewSessionAgents?: (workspace: string | undefined) => Promise<NewSessionAgents>;
    readonly readFolderCustomizations?: (workspace: string | undefined) => Promise<FolderCustomizations>;
    /** Every tool a new session could have; needs no session. */
    readonly readToolSettings?: () => Promise<ToolSettings>;
    readonly checkpointStores?: (
        destination: string,
    ) => Promise<{
        readonly takenAt: string;
        readonly databases: readonly string[];
    }>;
    readonly readSessionFacts?: (
        sessions: readonly RegisteredAgentSummary[],
        include: readonly SessionFactName[],
    ) => Promise<readonly RegisteredAgentSummary[]>;
    readonly listBackgroundAgents?: () => readonly RegisteredAgentSummary[];
    readonly readWorkIndex?: () => WorkIndexSnapshot;
    /** Scan the transcripts on disk. Absent when the host has no session directory, which answers `unavailable` rather than an empty result: a client must not tell someone their past. */
    readonly searchSessions?: (
        query: SessionSearchQuery,
    ) => Promise<SessionSearchResults>;
    readonly runScheduleOperation?: (
        operation: ScheduleOperation,
    ) => Promise<Record<string, unknown>>;
    readonly onRosterChanged?: (listener: () => void) => () => void;
    /** Where a show request for an attached session is heard. Absent when nothing can ask a client to open a screen. */
    readonly subscribeSessionShow?: SessionShowHub["subscribe"];
    /** Where a project gaining a session is heard. Absent when projects are off. */
    readonly subscribeProjectSessions?: ProjectSessionHub["subscribe"];
    /** Where a project record change is heard. Absent when projects are off. */
    readonly subscribeProjectChanges?: ProjectChangeHub["subscribe"];
    readonly createAgent?: (
        options: Pick<
            CreateRegisteredAgentOptions,
            "workspace" | "approvalMode" | "ephemeral" | "startupProfile" | "notesOffer" | "writeRoots" | "readRoots" | "agentName" | "title" | "projectRole" | "model" | "effort" | "unattended" | "limits"
        >,
    ) => Promise<Pick<ResidentAgent, "id" | "workspace">>;
    readonly startProjectCoordinator?: (
        request: StartProjectCoordinatorRequest,
    ) => Promise<AgentReadyResponse | AgentStartFailedResponse>;
    readonly resumeAgent?: (sessionPath: string) => Promise<Pick<ResidentAgent, "id" | "workspace">>;
    readonly branchAgent?: (
        options: BranchRegisteredAgentOptions,
    ) => Promise<BranchedRegisteredAgent | undefined>;
    readonly discardBranch?: (agentId: string) => Promise<void>;
    readonly commitBranch?: (agentId: string) => boolean;
    readonly syncAgentContext?: (agentId: string) => Promise<{
        readonly status:
            | "synced"
            | "unchanged"
            | "busy"
            | "stale_cursor"
            | "not_found";
        readonly turns: number;
    }>;
    readonly trashSession?: (
        targetAgentId: string,
        force?: boolean,
    ) => Promise<"trashed" | "busy" | "not_found" | "failed">;
    readonly closeAgent?: (
        targetAgentId: string,
        reason?: SessionEndReason,
    ) => Promise<CloseAgentOutcome>;
    readonly blockSession?: (
        request: BlockSessionRequest,
    ) => Promise<BlockSessionOutcome>;
    readonly unblockSession?: (
        request: UnblockSessionRequest,
    ) => Promise<UnblockSessionOutcome>;
    readonly setSessionArchived?: (targetAgentId: string, archived: boolean) => Promise<"updated" | "not_found" | "failed">;
    readonly renameSession?: (
        targetAgentId: string,
        name: string | null,
    ) => Promise<RenameSessionOutcome>;
    readonly moveSession?: (
        targetAgentId: string,
        request: MoveSessionInput,
    ) => Promise<MoveSessionOutcome>;
    readonly importSession?: (path: string) => Promise<SessionImportOutcome>;
    readonly listImportableSessions?: (
        workspace: string | undefined,
    ) => Promise<ImportableSessionListing>;
    readonly listExtensionCommands?: () =>
        readonly ExtensionCommandDescriptor[];
    readonly runExtensionCommand?: (
        name: string,
        argumentsText: string,
        workspace: string,
        signal: AbortSignal,
        sessionId?: string,
    ) => Promise<unknown>;
    readonly canShutdown?: () => boolean | Promise<boolean>;
    readonly canReplace?: () => boolean | Promise<boolean>;
    readonly onShutdownAccepted?: (
        reason?: "shutdown_if_idle" | "shutdown_for_replacement",
        requester?: HostRequester,
    ) => void | Promise<void>;
    readonly onAgentStartFailure?: (
        operation: "create" | "resume",
        error: unknown,
    ) => void;
}

export interface HostListener {
    readonly identity: HostIdentity;
    readonly socketPath: string;
    close(): Promise<void>;
}

export interface HostServer extends HostListener {
    readonly lock: HostLockRecord;
    stopLockRestoration(): Promise<void>;
}

interface HostLimits {
    readonly maxRequestBytes: number;
    readonly requestIdleMs: number;
    readonly requestCeilingMs: number;
    readonly interactiveDisconnectGraceMs: number;
}

function resolveHostLimits(
    limits: StartHostServerOptions["limits"],
): HostLimits {
    return {
        maxRequestBytes: limits?.maxRequestBytes ?? MAX_REQUEST_BYTES,
        requestIdleMs: limits?.requestIdleMs ?? REQUEST_TIMEOUT_MS,
        requestCeilingMs: limits?.requestCeilingMs ?? REQUEST_CEILING_MS,
        interactiveDisconnectGraceMs: limits?.interactiveDisconnectGraceMs
            ?? INTERACTIVE_DISCONNECT_GRACE_MS,
    };
}

export function windowsListenerClaimPath(home: string | undefined, workerIndex?: number): string {
    const selectedHome = selectedVeraHome(home);
    return workerIndex === undefined ? startupClaimPath(selectedHome)
        : join(veraRuntimeDirectoryIn(selectedHome), `w${workerIndex}.sock.starting`);
}

export async function startHostServer(
    options: StartHostServerOptions = {},
): Promise<HostServer> {
    return await startListener(options) as HostServer;
}

export async function startWorkerServer(
    options: StartHostServerOptions,
    worker: { readonly id: string; readonly index: number; readonly count: number; readonly generation: number },
): Promise<HostListener> {
    return await startListener(options, worker);
}

async function startListener(
    options: StartHostServerOptions,
    worker?: { readonly id: string; readonly index: number; readonly count: number; readonly generation: number },
): Promise<HostListener | HostServer> {
    const socketPath = options.socketPath ?? defaultHostSocketPath();
    // Attach is pages only, so every host pages history whatever else it offers.
    const capabilities = parseHostCapabilities([
        ...new Set([...(options.capabilities ?? []), HOST_CAPABILITY_AGENT_HISTORY_PAGING]),
    ]);
    if (capabilities === undefined) {
        throw new Error("Host capabilities are invalid");
    }
    const buildId = options.buildId ?? thisProcessBuildId();
    const identity: HostIdentity & { readonly build_id: string } = {
        pid: options.pid ?? process.pid,
        started_at: options.startedAt ?? currentProcessStartedAt(),
        protocol_version: HOST_PROTOCOL_VERSION,
        build_id: buildId,
        ...(worker === undefined ? options.poolWorkerCount === undefined ? {} : {
            role: "host" as const,
            worker_count: options.poolWorkerCount,
        } : {
            role: "worker" as const,
            worker_id: worker.id,
            worker_generation: worker.generation,
            worker_index: worker.index,
            worker_count: worker.count,
        }),
    };
    const startupClaim = options.startupClaim ?? await acquireHostStartupClaim({
        path: options.startupClaimPath ?? (process.platform === "win32"
            ? windowsListenerClaimPath(options.home, worker?.index)
            : `${socketPath}.starting`),
        pid: identity.pid,
    });
    const sockets = new Set<Socket>();
    const openItems = new OpenItems(options.openItemWaitMs);
    const providerSignIn = options.providerSignIn === undefined ? undefined : new ProviderSignInCoordinator(options.providerSignIn);
    const closeAgent = options.closeAgent ?? (() => Promise.resolve({ status: "not_found" as const }));
    const interactiveAttachments = options.attachmentCoordinator ?? new InteractiveAttachmentCoordinator(
        async () => options.readAgentTree ?? ((agentId) => [agentId]),
        (id) => closeAgent(id, "detached"),
    );
    // An attach or detach reaches attached clients the same way a roster change does.
    const watchRoster = (listener: () => void): (() => void) => {
        const stopRoster = options.onRosterChanged?.(listener);
        const stopCounts = interactiveAttachments.onCountsChanged?.(listener);
        return () => {
            stopRoster?.();
            stopCounts?.();
        };
    };
    let shutdownFenced = false;
    let activeAttachments = 0;
    let activeServerOperations = 0;
    let shutdownNotified = false;
    const operationOpened = (): (() => void) => {
        activeServerOperations += 1;
        let closed = false;
        return (): void => {
            if (closed) return;
            closed = true;
            activeServerOperations -= 1;
        };
    };
    const requestShutdown = async (
        requested: HostIdentity & { readonly requester_protocol_version: number },
    ): Promise<ShutdownIfIdleResponse> => {
        if (
            requested.pid !== identity.pid
            || requested.started_at !== identity.started_at
        ) {
            return {
                type: "shutdown_if_idle_refused",
                reason: "identity_mismatch",
            };
        }
        if (requested.requester_protocol_version < HOST_PROTOCOL_VERSION) {
            return {
                type: "shutdown_if_idle_refused",
                reason: "requester_not_newer",
            };
        }
        if (shutdownFenced) {
            return { type: "shutdown_if_idle_refused", reason: "busy" };
        }

        shutdownFenced = true;
        await pauseLockRestoration();
        let idle = false;
        try {
            idle = activeAttachments === 0 && activeServerOperations === 0
                && await (options.canShutdown?.() ?? true)
                && activeAttachments === 0 && activeServerOperations === 0;
        } catch {
            idle = false;
        }
        if (!idle) {
            shutdownFenced = false;
            startLockRestoration();
            return { type: "shutdown_if_idle_refused", reason: "busy" };
        }
        return {
            type: "shutdown_if_idle_accepted",
            pid: identity.pid,
            started_at: identity.started_at,
        };
    };
    const attachmentOpened = (): (() => void) => {
        activeAttachments += 1;
        let closed = false;
        return (): void => {
            if (closed) {
                return;
            }
            closed = true;
            activeAttachments -= 1;
        };
    };
    const requestReplacement = async (
        requested: HostIdentity & { readonly requester_protocol_version: number },
    ): Promise<ShutdownForReplacementResponse> => {
        if (
            requested.pid !== identity.pid
            || requested.started_at !== identity.started_at
        ) {
            return {
                type: "shutdown_for_replacement_refused",
                reason: "identity_mismatch",
            };
        }
        if (requested.requester_protocol_version < HOST_PROTOCOL_VERSION) {
            return {
                type: "shutdown_for_replacement_refused",
                reason: "requester_not_newer",
            };
        }
        if (shutdownFenced || activeServerOperations > 0) {
            return { type: "shutdown_for_replacement_refused", reason: "busy" };
        }
        shutdownFenced = true;
        await pauseLockRestoration();
        let replaceable = false;
        try {
            replaceable = await (options.canReplace?.() ?? false) && activeServerOperations === 0;
        } catch {
            replaceable = false;
        }
        if (!replaceable) {
            shutdownFenced = false;
            startLockRestoration();
            return { type: "shutdown_for_replacement_refused", reason: "busy" };
        }
        return {
            type: "shutdown_for_replacement_accepted",
            pid: identity.pid,
            started_at: identity.started_at,
        };
    };
    const notifyShutdownAccepted = (reason: "shutdown_if_idle" | "shutdown_for_replacement", requester?: HostRequester): void => {
        if (shutdownNotified) {
            return;
        }
        shutdownNotified = true;
        void options.onShutdownAccepted?.(reason, requester);
    };
    const server = createServer((socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        receiveConnection(
            socket,
            identity,
            socketPath,
            capabilities,
            options.findAgent ?? (() => undefined),
            options.findResidentAgent ?? (() => undefined),
            options.locateAgent,
            options.readyLocation,
            options.readWorkersReady,
            options.readApprovalDefault,
            options.readUnavailableWorkers,
            options.readWorkerHealth,
            options.forwardHostRequest,
            options.messageSessions,
            options.routeRequest,
            options.listAgents ?? (() => []),
            options.listAgentsWithAvailability,
            options.readWorkRows,
            options.backgroundCommands,
            options.readSessionFacts ?? ((sessions) => Promise.resolve(sessions)),
            options.listBackgroundAgents ?? (() => {
                const agents = options.listAgents?.();
                return Array.isArray(agents) ? agents : [];
            }),
            options.runScheduleOperation ?? (() => Promise.reject(
                new UserFacingError("Scheduling is unavailable"),
            )),
            options.createAgent ?? (() => Promise.reject(
                new Error("Agent creation is unavailable"),
            )),
            options.startProjectCoordinator,
            options.resumeAgent ?? (() => Promise.reject(
                new Error("Agent resume is unavailable"),
            )),
            options.branchAgent ?? (() => Promise.resolve(undefined)),
            options.discardBranch ?? (() => Promise.resolve()),
            options.commitBranch ?? (() => false),
            options.syncAgentContext ?? (() => Promise.resolve({
                status: "not_found" as const,
                turns: 0,
            })),
            options.trashSession ?? (() => Promise.resolve("not_found")),
            closeAgent,
            options.blockSession
                ?? (() => Promise.resolve({ status: "rejected" as const, reason: "failed" as const })),
            options.unblockSession
                ?? (() => Promise.resolve({ status: "rejected" as const, reason: "failed" as const })),
            options.renameSession
                ?? (() => Promise.resolve({ status: "not_found" })),
            options.setSessionArchived ?? (() => Promise.resolve("not_found")),
            options.moveSession
                ?? (() => Promise.resolve({ status: "failed" })),
            options.importSession
                ?? (() => Promise.resolve({
                    status: "rejected" as const,
                    reason: "failed" as const,
                })),
            options.listImportableSessions
                ?? (() => Promise.resolve({ sessions: [], truncated: false })),
            options.readExtensionState ?? (() => ({})),
            options.listExtensionCommands ?? (() => []),
            options.runExtensionCommand ?? (() => Promise.reject(
                new Error("Extension commands are unavailable"),
            )),
            () => shutdownFenced,
            requestShutdown,
            requestReplacement,
            attachmentOpened,
            operationOpened,
            notifyShutdownAccepted,
            watchRoster,
            options.onAgentStartFailure ?? (() => undefined),
            options.readWorkIndex ?? (() => EMPTY_WORK_INDEX),
            options.searchSessions,
            interactiveAttachments,
            options.readModelSettings ?? (() => undefined),
            options.refreshCatalog,
            options.refreshCatalogs,
            options.updateOverrides,
            options.operateModels,
            options.forgetProvider,
            options.setProviderEnabled,
            providerSignIn,
            options.selectProviderModel,
            options.readPageServer,
            options.readExtensionLoadFailures,
            options.storageMeasure,
            options.storageCleanupPreview,
            options.storageCleanup,
            options.readNewSessionAgents,
            options.readFolderCustomizations,
            options.readToolSettings,
            options.readBackgroundCommandCount,
            options.checkpointStores,
            options.handleExtensionRequest,
            options.pageServerExtensionCalls,
            options.stopWhenIdle,
            options.stopWaitObserver ?? options.stopWhenIdle,
            options.restartRecords ?? { list: () => [], dismiss: () => 0 },
            resolveHostLimits(options.limits),
            options.subscribeSessionShow,
            options.subscribeProjectSessions,
            options.subscribeProjectChanges,
            options.scratchDirectory ?? sessionScratchDir,
            options.arcOwner,
            options.arcAssessor,
            options.readSessionTitles,
            options.readSessionWorkspace,
            openItems,
        );
    });
    let ownedSocketStat: Stats | undefined;
    let lockRestoreTimer: ReturnType<typeof setInterval> | undefined;
    let lockRestorePending: Promise<void> | undefined;
    let lockRestoreRecord: HostLockRecord | undefined;
    let closing = false;
    let restorationPermanentlyStopped = false;
    const pauseLockRestoration = async (): Promise<void> => {
        closing = true;
        if (lockRestoreTimer !== undefined) {
            clearInterval(lockRestoreTimer);
            lockRestoreTimer = undefined;
        }
        await lockRestorePending;
    };
    const stopLockRestoration = async (): Promise<void> => {
        restorationPermanentlyStopped = true;
        await pauseLockRestoration();
    };
    const startLockRestoration = (): void => {
        if (restorationPermanentlyStopped || shutdownFenced) return;
        closing = false;
        if (lockRestoreTimer !== undefined || lockRestoreRecord === undefined) return;
        lockRestoreTimer = setInterval(() => {
            if (closing || lockRestorePending !== undefined) return;
            lockRestorePending = restoreMissingHostLock(
                options.lockPath ?? defaultHostLockPath(),
                socketPath,
                ownedSocketStat,
                lockRestoreRecord!,
                () => !closing && !shutdownFenced && !restorationPermanentlyStopped,
                options.log,
                () => server.listening,
            ).catch(() => {}).finally(() => { lockRestorePending = undefined; });
        }, 1_000);
        lockRestoreTimer.unref();
    };
    try {
        if (process.platform === "win32") {
            try {
                await listen(server, socketPath);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
                    throw new Error(`Host pipe is already in use: ${socketPath}`, { cause: error });
                }
                throw error;
            }
        } else {
            await prepareSocketDirectory(socketPath);
            ownedSocketStat = await listenAfterRemovingStaleSocket(
                server,
                socketPath,
                options.lockPath ?? defaultHostLockPath(),
            );
        }
        const publish = () => worker === undefined ? createHostLockfile({
            path: options.lockPath ?? defaultHostLockPath(),
            socketPath,
            pid: identity.pid,
            startedAt: identity.started_at,
            buildId,
            ...(options.poolWorkerCount === undefined ? {} : {
                role: "host" as const,
                workerCount: options.poolWorkerCount,
            }),
            ...(options.repoRoot === undefined
                ? {}
                : { repoRoot: options.repoRoot }),
        }).publish() : Promise.resolve(undefined);
        let lock: HostLockRecord | undefined;
        if (worker === undefined && options.publishBeforeWorkers === true) {
            await options.recoverPrevious?.();
            lock = await publish();
            if (options.onListening !== undefined) await options.onListening(identity);
        } else {
            if (options.onListening !== undefined) await options.onListening(identity);
            await options.recoverPrevious?.();
            lock = await publish();
        }
        await startupClaim.release();
        lockRestoreRecord = lock;
        startLockRestoration();

        return {
            identity,
            ...(lock === undefined ? {} : { lock }),
            socketPath,
            stopLockRestoration,
            async close(): Promise<void> {
                await stopLockRestoration();
                for (const socket of sockets) {
                    socket.destroy();
                }
                await closeServer(server);
                await removeOwnedSocket(socketPath, ownedSocketStat);
            },
        };
    } catch (error) {
        await stopLockRestoration();
        for (const socket of sockets) {
            socket.destroy();
        }
        await closeServer(server);
        await removeOwnedSocket(socketPath, ownedSocketStat);
        try {
            await startupClaim.release();
        } catch {
        }
        throw error;
    }
}

async function restoreMissingHostLock(
    lockPath: string,
    socketPath: string,
    ownedSocket: Stats | undefined,
    record: HostLockRecord,
    canRestore: () => boolean,
    log?: (entry: HostLogEntry) => void,
    listening: () => boolean = () => false,
): Promise<void> {
    const owned = ownedSocket;
    if (owned === undefined && process.platform !== "win32") return;
    try {
        if (!canRestore()) return;
        try {
            await lstat(lockPath);
            return;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        const ownsSocket = async (): Promise<boolean> => {
            if (!canRestore()) return false;
            if (process.platform === "win32") return listening() && canRestore();
            if (owned === undefined) return false;
            const current = await lstat(socketPath);
            return current.isSocket()
                && current.dev === owned.dev
                && current.ino === owned.ino
                && canRestore();
        };
        if (!await ownsSocket()) return;
        const published = await publishHostLockIfAbsent(lockPath, record, ownsSocket);
        if (published) {
            log?.({ type: "host_lock_restored", pid: record.pid, started_at: record.started_at });
        }
    } catch {
    }
}

async function removeOwnedSocket(path: string, owned: Stats | undefined): Promise<void> {
    if (owned === undefined) return;
    try {
        const current = await lstat(path);
        if (current.isSocket() && current.dev === owned.dev && current.ino === owned.ino) {
            await unlink(path);
        }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
}

async function answerLocateAgent(
    agentId: string,
    findAgent: (
        agentId: string,
    ) => ResidentAgent | undefined | Promise<ResidentAgent | undefined>,
    socketPath: string,
    buildId: string,
): Promise<AgentLocationResponse | AgentLocationFailedResponse> {
    let agent: ResidentAgent | undefined;
    try {
        agent = await findAgent(agentId);
    } catch (error) {
        return {
            type: "agent_location_failed",
            reason: "worker_unavailable",
            message: userFacingMessage(error)
                ?? "The session could not be loaded.",
        };
    }
    if (agent === undefined) {
        return {
            type: "agent_location_failed",
            reason: "not_found",
            message: "No session with this id is on this host.",
        };
    }
    if (agent.closed) {
        return {
            type: "agent_location_failed",
            reason: "worker_unavailable",
            message: "The session is closed.",
        };
    }
    return {
        type: "agent_location",
        socket_path: socketPath,
        worker_id: "host",
        worker_generation: 1,
        build_id: buildId,
    };
}

function receiveConnection(
    socket: Socket,
    identity: HostIdentity & { readonly build_id: string },
    socketPath: string,
    capabilities: readonly string[],
    findAgent: (
        agentId: string,
    ) => ResidentAgent | undefined | Promise<ResidentAgent | undefined>,
    findResidentAgent: NonNullable<StartHostServerOptions["findResidentAgent"]>,
    locateAgent: StartHostServerOptions["locateAgent"],
    readyLocation: StartHostServerOptions["readyLocation"],
    readWorkersReady: StartHostServerOptions["readWorkersReady"],
    readApprovalDefault: StartHostServerOptions["readApprovalDefault"],
    readUnavailableWorkers: StartHostServerOptions["readUnavailableWorkers"],
    readWorkerHealth: StartHostServerOptions["readWorkerHealth"],
    forwardHostRequest: StartHostServerOptions["forwardHostRequest"],
    messageSessions: StartHostServerOptions["messageSessions"],
    routeRequest: StartHostServerOptions["routeRequest"],
    listAgents: () =>
        | readonly RegisteredAgentSummary[]
        | Promise<readonly RegisteredAgentSummary[]>,
    listAgentsWithAvailability: StartHostServerOptions["listAgentsWithAvailability"],
    readWorkRows: StartHostServerOptions["readWorkRows"],
    backgroundCommands: StartHostServerOptions["backgroundCommands"],
    readSessionFacts: (
        sessions: readonly RegisteredAgentSummary[],
        include: readonly SessionFactName[],
    ) => Promise<readonly RegisteredAgentSummary[]>,
    listBackgroundAgents: () => readonly RegisteredAgentSummary[],
    runScheduleOperation: (
        operation: ScheduleOperation,
    ) => Promise<Record<string, unknown>>,
    createAgent: (
        options: Pick<
            CreateRegisteredAgentOptions,
            "workspace" | "approvalMode" | "ephemeral" | "startupProfile" | "notesOffer" | "writeRoots" | "readRoots" | "agentName" | "model" | "effort" | "unattended" | "limits"
        >,
    ) => Promise<Pick<ResidentAgent, "id" | "workspace">>,
    startProjectCoordinator: StartHostServerOptions["startProjectCoordinator"],
    resumeAgent: (sessionPath: string) => Promise<Pick<ResidentAgent, "id" | "workspace">>,
    branchAgent: (
        options: BranchRegisteredAgentOptions,
    ) => Promise<BranchedRegisteredAgent | undefined>,
    discardBranch: (agentId: string) => Promise<void>,
    commitBranch: (agentId: string) => boolean,
    syncAgentContext: (agentId: string) => Promise<{
        readonly status:
            | "synced"
            | "unchanged"
            | "busy"
            | "stale_cursor"
            | "not_found";
        readonly turns: number;
    }>,
    trashSession: (
        targetAgentId: string,
        force?: boolean,
    ) => Promise<"trashed" | "busy" | "not_found" | "failed">,
    closeAgent: (
        targetAgentId: string,
        reason?: SessionEndReason,
    ) => Promise<CloseAgentOutcome>,
    blockSession: (request: BlockSessionRequest) => Promise<BlockSessionOutcome>,
    unblockSession: (request: UnblockSessionRequest) => Promise<UnblockSessionOutcome>,
    renameSession: (
        targetAgentId: string,
        name: string | null,
    ) => Promise<RenameSessionOutcome>,
    setSessionArchived: (targetAgentId: string, archived: boolean) => Promise<"updated" | "not_found" | "failed">,
    moveSession: (
        targetAgentId: string,
        request: MoveSessionInput,
    ) => Promise<MoveSessionOutcome>,
    importSession: (path: string) => Promise<SessionImportOutcome>,
    listImportableSessions: (
        workspace: string | undefined,
    ) => Promise<ImportableSessionListing>,
    readExtensionState: (sessionId: string) => import("../extensions/session-state.ts").ExtensionSessionStates,
    listExtensionCommands: () => readonly ExtensionCommandDescriptor[],
    runExtensionCommand: (
        name: string,
        argumentsText: string,
        workspace: string,
        signal: AbortSignal,
        sessionId?: string,
    ) => Promise<unknown>,
    isShutdownFenced: () => boolean,
    requestShutdown: (
        identity: HostIdentity & { readonly requester_protocol_version: number },
    ) => Promise<ShutdownIfIdleResponse>,
    requestReplacement: (
        identity: HostIdentity & { readonly requester_protocol_version: number },
    ) => Promise<ShutdownForReplacementResponse>,
    attachmentOpened: () => () => void,
    operationOpened: () => () => void,
    notifyShutdownAccepted: (reason: "shutdown_if_idle" | "shutdown_for_replacement", requester?: HostRequester) => void,
    onRosterChanged: (listener: () => void) => () => void,
    onAgentStartFailure: (
        operation: "create" | "resume",
        error: unknown,
    ) => void,
    readWorkIndex: () => WorkIndexSnapshot,
    searchSessions:
        | ((query: SessionSearchQuery) => Promise<SessionSearchResults>)
        | undefined,
    interactiveAttachments: AttachmentCoordinator,
    readModelSettings: (workspace?: string, sessionId?: string) => ModelTurnSettings | undefined | Promise<ModelTurnSettings | undefined>,
    refreshCatalog: ((
        provider: string,
        workspace?: string,
    ) => Promise<ModelTurnSettings | CatalogRefreshRefusal | undefined>) | undefined,
    refreshCatalogs: (() => Promise<readonly CatalogRefreshOutcome[]>) | undefined,
    updateOverrides: StartHostServerOptions["updateOverrides"],
    operateModels: StartHostServerOptions["operateModels"],
    forgetProvider: StartHostServerOptions["forgetProvider"],
    setProviderEnabled: StartHostServerOptions["setProviderEnabled"],
    providerSignIn: ProviderSignInCoordinator | undefined,
    selectProviderModel: StartHostServerOptions["selectProviderModel"],
    readPageServer: (() =>
        | { readonly url: string }
        | { readonly unavailable: string }
        | undefined) | undefined,
    readExtensionLoadFailures: StartHostServerOptions["readExtensionLoadFailures"],
    storageMeasure: StartHostServerOptions["storageMeasure"],
    storageCleanupPreview: StartHostServerOptions["storageCleanupPreview"],
    storageCleanup: StartHostServerOptions["storageCleanup"],
    readNewSessionAgents: StartHostServerOptions["readNewSessionAgents"],
    readFolderCustomizations: StartHostServerOptions["readFolderCustomizations"],
    readToolSettings: StartHostServerOptions["readToolSettings"],
    readBackgroundCommandCount: StartHostServerOptions["readBackgroundCommandCount"],
    checkpointStores: ((
        destination: string,
    ) => Promise<{
        readonly takenAt: string;
        readonly databases: readonly string[];
    }>) | undefined,
    handleExtensionRequest: ExtensionRequestHandler | undefined,
    pageServerExtensionCalls: PageServerExtensionCalls | undefined,
    stopWhenIdle: StopWhenIdleControl | undefined,
    stopWaitObserver: Pick<StopWhenIdleControl, "observe"> | undefined,
    restartRecords: RestartRecordsPort,
    limits: HostLimits,
    subscribeSessionShow: SessionShowHub["subscribe"] | undefined,
    subscribeProjectSessions: ProjectSessionHub["subscribe"] | undefined,
    subscribeProjectChanges: ProjectChangeHub["subscribe"] | undefined,
    scratchDirectory: (sessionId: string) => string,
    arcOwner: HostArcOwner | undefined,
    arcAssessor: import("./arc-assessor.ts").ArcAssessor | undefined,
    readSessionTitles: import("./session-titles.ts").SessionTitleLookup | undefined,
    readSessionWorkspace: import("./session-workspaces.ts").SessionWorkspaceLookup | undefined,
    openItems: OpenItems,
): void {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let ceilingTimer: ReturnType<typeof setTimeout> | undefined;
    function armDeadline(): void {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(deferIdleClose, limits.requestIdleMs);
        ceilingTimer ??= setTimeout(
            () => socket.destroy(),
            limits.requestCeilingMs,
        );
    }
    // An expired idle timer can run before a request that arrived during a stall is read.
    // The close waits one turn so the pending read runs first.
    function deferIdleClose(): void {
        idleTimer = setTimeout(() => socket.destroy(), 0);
    }
    function clearDeadline(): void {
        clearTimeout(idleTimer);
        idleTimer = undefined;
        clearTimeout(ceilingTimer);
        ceilingTimer = undefined;
    }
    armDeadline();
    let attachment: AgentAttachment | undefined;
    let clientToolCalls: AttachmentToolCalls | undefined;
    let forwarded: Socket | undefined;
    let forwardBlocked = false;
    let attachedAgent: ResidentAgent | undefined;
    let pendingHistoryPages = 0;
    let pendingImageReads = 0;
    let pendingOverviewRequests = 0;
    const lines = new LineBuffer({ maxLineBytes: limits.maxRequestBytes });
    let finished = false;
    let initialRequestPending = false;
    let writes: Promise<void> = Promise.resolve();
    let attachmentClosed: (() => void) | undefined;
    let interactiveAttachment: string | undefined;
    let attachedAgentId: string | undefined;
    let attachedClientId: string | undefined;
    let attachedCapabilities: readonly string[] = [];
    let attachedWorkspace: string | undefined;
    let stopWatchingRoster: (() => void) | undefined;
    let stopWatchingStopWait: (() => void) | undefined;
    let stopWatchingShow: (() => void) | undefined;
    let stopWatchingProjectSessions: (() => void) | undefined;
    let stopWatchingProjectChanges: (() => void) | undefined;
    let sentWorkIndex: WorkIndexSnapshot | undefined;
    let sentAttachedClientsKey = "";
    let sentBackgroundAgents = NO_BACKGROUND_AGENTS;
    let sentSessionTitle: { readonly title: string | undefined } | undefined;
    const extensionRequests = new Set<AbortController>();
    const extensionRequestIds = new Set<string>();
    const backgroundCommandCountIds = new Set<string>();
    let pendingBranchId: string | undefined;

    const send = (
        message: object | (() => object | undefined),
        shouldSend: () => boolean = () => true,
    ): Promise<void> => {
        const next = writes.then(() => {
            if (shouldSend()) {
                const ready = typeof message === "function" ? message() : message;
                if (ready !== undefined) return writeSocketMessage(socket, ready);
            }
        });
        writes = next.catch(() => undefined);
        return next;
    };

    socket.once("close", () => {
        clearDeadline();
        forwarded?.destroy();
        stopWatchingRoster?.();
        stopWatchingRoster = undefined;
        stopWatchingStopWait?.();
        stopWatchingStopWait = undefined;
        clientToolCalls?.close();
        stopWatchingShow?.();
        stopWatchingShow = undefined;
        stopWatchingProjectSessions?.();
        stopWatchingProjectSessions = undefined;
        stopWatchingProjectChanges?.();
        stopWatchingProjectChanges = undefined;
        attachment?.detach();
        attachment = undefined;
        attachedAgent = undefined;
        const abandonedAgentId = attachedAgentId;
        attachedAgentId = undefined;
        attachedClientId = undefined;
        attachedCapabilities = [];
        const abandonedInteractiveAttachment = interactiveAttachment;
        interactiveAttachment = undefined;
        if (abandonedAgentId !== undefined
            && abandonedInteractiveAttachment !== undefined) {
            abandonInteractive(abandonedInteractiveAttachment, abandonedAgentId);
        }
        attachedWorkspace = undefined;
        for (const controller of extensionRequests) {
            controller.abort();
        }
        extensionRequests.clear();
        extensionRequestIds.clear();
        backgroundCommandCountIds.clear();
        attachmentClosed?.();
        attachmentClosed = undefined;
        if (pendingBranchId !== undefined) {
            discardPendingBranch();
        }
    });
    socket.once("error", () => socket.destroy());
    socket.once("end", () => {
        if (attachment !== undefined || forwarded !== undefined) socket.destroy();
    });
    function abandonInteractive(leaseId: string, agentId: string): void {
        void interactiveAttachments.abandon(leaseId, agentId).catch(() => undefined);
        const timer = setTimeout(() => {
            void interactiveAttachments.ready(agentId).then((roots) => {
                for (const rootId of roots) void interactiveAttachments.closeIfReady(rootId).catch(() => undefined);
            }).catch(() => undefined);
        }, limits.interactiveDisconnectGraceMs);
        timer.unref();
    }
    socket.on("data", (chunk: Buffer) => {
        if (finished) {
            return;
        }
        lines.push(chunk);
        if (idleTimer !== undefined) armDeadline();
        receiveLines();
    });

    function receiveLines(): void {
        while (!finished && !initialRequestPending && !forwardBlocked) {
            const result = lines.next();
            if (result.kind === "need-more") {
                return;
            }
            if (result.kind === "oversized") {
                refuseOversizedFrame();
                continue;
            }
            const line = decode(result.bytes);
            if (line === undefined) {
                socket.destroy();
                return;
            }
            receiveLine(line);
        }
    }

    function refuseOversizedFrame(): void {
        void send({ type: "protocol_error", reason: "frame_too_large" })
            .catch(() => socket.destroy());
    }

    async function sendHistoryPage(
        requestId: string,
        before: string,
        around?: string,
    ): Promise<void> {
        const pageAgent = attachedAgent;
        if (pageAgent === undefined) {
            await send({
                type: "history_page_failed",
                request_id: requestId,
                reason: "unavailable",
            }).catch(() => undefined);
            return;
        }
        let result: HistoryPageResult | { readonly kind: "unavailable" };
        try {
            result = await pageAgent.historyPage(before, around);
        } catch {
            result = { kind: "unavailable" };
        }
        // The page stays in flight until it is written, so a client holds at most one.
        await send(result.kind === "page"
            ? {
                type: "history_page",
                request_id: requestId,
                before,
                entries: result.entries,
                page: result.page,
            }
            : {
                type: "history_page_failed",
                request_id: requestId,
                reason: result.kind,
            }).catch(() => undefined);
    }

    async function sendImageAttachment(requestId: string, attachmentId: string): Promise<void> {
        let result: ImageReadResult = { kind: "unavailable" };
        try {
            if (attachedAgent !== undefined && attachedCapabilities.includes(HOST_CAPABILITY_AGENT_IMAGE_READ)) {
                result = await attachedAgent.readImageAttachment(attachmentId);
            }
        } catch {
            // The failed reply below is the answer.
        }
        await send(result.kind === "image"
            ? {
                type: "image_attachment",
                request_id: requestId,
                attachment_id: attachmentId,
                media_type: result.mediaType,
                data_base64: Buffer.from(result.data).toString("base64"),
            }
            : {
                type: "image_attachment_read_failed",
                request_id: requestId,
                reason: result.kind,
            }).catch(() => undefined);
    }

    async function sendSessionOverview(
        requestId: string,
        request: {
            readonly sourceOffset: number;
            readonly sourceLimit: number;
            readonly editLimit: number;
        },
    ): Promise<void> {
        const overviewAgent = attachedAgent;
        if (overviewAgent === undefined) {
            await send({
                type: "session_overview_failed",
                request_id: requestId,
                reason: "unavailable",
            }).catch(() => undefined);
            return;
        }
        let result: Awaited<ReturnType<ResidentAgent["sessionOverview"]>>;
        try {
            result = await overviewAgent.sessionOverview(request);
        } catch {
            result = undefined;
        }
        if (result === undefined) {
            await send({
                type: "session_overview_failed",
                request_id: requestId,
                reason: "unavailable",
            }).catch(() => undefined);
            return;
        }
        // Counts alone let a page of long edited paths outgrow the frame ceiling.
        const sources: Array<(typeof result.sources)[number]> = [];
        const editedPaths: string[] = [];
        let bytes = 240;
        for (const source of result.sources) {
            const size = Buffer.byteLength(JSON.stringify(source)) + 1;
            if (bytes + size > OVERVIEW_RESPONSE_MAX_BYTES) break;
            sources.push(source);
            bytes += size;
        }
        for (const path of result.editedPaths) {
            const size = Buffer.byteLength(JSON.stringify(path)) + 1;
            if (bytes + size > OVERVIEW_RESPONSE_MAX_BYTES) break;
            editedPaths.push(path);
            bytes += size;
        }
        await send({
            type: "session_overview",
            request_id: requestId,
            sources,
            source_total: result.sourceTotal,
            edited_paths: editedPaths,
            edited_path_total: result.editedPathTotal,
        }).catch(() => undefined);
    }

    function receiveLine(line: string): void {
        if (forwarded !== undefined) {
            if (!forwarded.write(`${line}\n`)) {
                forwardBlocked = true;
                socket.pause();
                forwarded.once("drain", () => {
                    forwardBlocked = false;
                    socket.resume();
                    receiveLines();
                });
            }
            return;
        }
        if (attachment === undefined) {
            initialRequestPending = true;
            void receiveInitialRequest(line).catch(() => socket.destroy())
                .finally(() => {
                    initialRequestPending = false;
                    receiveLines();
                });
            return;
        }

        const message = parseAttachedClientMessage(line);
        if (message === undefined) {
            finished = true;
            attachment.detach();
            attachment = undefined;
            void send({
                type: "protocol_error",
                reason: "unsupported_or_invalid_command",
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (message.type === "client_tool_reply") {
            clientToolCalls?.receive(message);
            return;
        }
        if (message.type === "detach") {
            finished = true;
            stopWatchingRoster?.();
            stopWatchingRoster = undefined;
            stopWatchingStopWait?.();
            stopWatchingStopWait = undefined;
            clientToolCalls?.close();
            stopWatchingShow?.();
            stopWatchingShow = undefined;
            stopWatchingProjectSessions?.();
            stopWatchingProjectSessions = undefined;
            stopWatchingProjectChanges?.();
            stopWatchingProjectChanges = undefined;
            const detachedAgentId = attachedAgentId;
            attachment.detach();
            attachment = undefined;
            const detachedInteractive = interactiveAttachment;
            interactiveAttachment = undefined;
            attachedAgentId = undefined;
            attachedClientId = undefined;
            attachedCapabilities = [];
            const deferredStops = detachedAgentId !== undefined && detachedInteractive !== undefined
                ? interactiveAttachments.detach(detachedInteractive, detachedAgentId)
                : Promise.resolve([]);
            attachedWorkspace = undefined;
            for (const controller of extensionRequests) {
                controller.abort();
            }
            extensionRequests.clear();
            extensionRequestIds.clear();
            backgroundCommandCountIds.clear();
            void deferredStops.catch(() => []).then((roots) => {
                for (const rootId of roots) void interactiveAttachments.closeIfReady(rootId).catch(() => undefined);
                return send({ type: "detached" });
            }).then(
                () => socket.end(),
                () => socket.destroy(),
            );
            return;
        }
        if (message.type === "release_attachment") {
            if (
                interactiveAttachment === undefined
                || attachedAgentId === undefined
                || attachedClientId === undefined
                || !attachedCapabilities.includes(
                    HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
                )
            ) {
                finished = true;
                attachment.detach();
                attachment = undefined;
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            finished = true;
            stopWatchingRoster?.();
            stopWatchingRoster = undefined;
            stopWatchingStopWait?.();
            stopWatchingStopWait = undefined;
            clientToolCalls?.close();
            stopWatchingShow?.();
            stopWatchingShow = undefined;
            stopWatchingProjectSessions?.();
            stopWatchingProjectSessions = undefined;
            stopWatchingProjectChanges?.();
            stopWatchingProjectChanges = undefined;
            const releasedAgentId = attachedAgentId;
            const releasedClientId = attachedClientId;
            const releasedLease = interactiveAttachment;
            attachment.detach();
            attachment = undefined;
            attachedAgentId = undefined;
            attachedClientId = undefined;
            attachedCapabilities = [];
            interactiveAttachment = undefined;
            attachedWorkspace = undefined;
            for (const controller of extensionRequests) controller.abort();
            extensionRequests.clear();
            extensionRequestIds.clear();
            backgroundCommandCountIds.clear();
            void interactiveAttachments.release(releasedLease, releasedAgentId, releasedClientId, message.policy).then(
                async ({ remaining, rootsToStop, ignoredLeaseIds }) => {
                    if (rootsToStop.length === 0) {
                        return send({
                            type: "attachment_released", agent_id: releasedAgentId,
                            outcome: "detached", remaining_interactive_clients: remaining,
                        });
                    }
                    const results = await Promise.all(rootsToStop.map((rootId) =>
                        interactiveAttachments.closeIfReady(rootId, message.policy === "force_stop", ignoredLeaseIds)
                    ));
                    const attached = results.find((result) => result.status === "attached");
                    if (attached?.status === "attached") {
                        return send({
                            type: "attachment_released", agent_id: releasedAgentId,
                            outcome: "detached", remaining_interactive_clients: attached.remaining,
                        });
                    }
                    return results.every((result) => result.status === "closed")
                        ? send({
                            type: "attachment_released", agent_id: releasedAgentId, outcome: "stopped",
                            remaining_interactive_clients: remaining,
                            session_retained: results.every((result) => result.status === "closed" && result.sessionRetained !== false),
                        })
                        : send({
                            type: "attachment_release_rejected", agent_id: releasedAgentId,
                            reason: results.find((result) => result.status !== "closed")?.status ?? "failed",
                        });
                },
            ).catch(() => send({
                    type: "attachment_release_rejected",
                    agent_id: releasedAgentId,
                    reason: "failed",
            })).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (isShutdownFenced()) {
            socket.destroy();
            return;
        }
        if (message.type === "list_extension_commands") {
            if (
                extensionRequestIds.has(message.request_id)
                || extensionRequestIds.size >= MAX_PENDING_EXTENSION_REQUESTS
            ) {
                socket.destroy();
                return;
            }
            extensionRequestIds.add(message.request_id);
            void send(extensionCommandListResponse(listExtensionCommands, message.request_id), () =>
                !finished
                && extensionRequestIds.has(message.request_id)
            ).catch(() => socket.destroy()).finally(() => {
                extensionRequestIds.delete(message.request_id);
            });
            return;
        }
        if (message.type === "read_background_command_count") {
            const countedAgentId = attachedAgentId;
            if (
                countedAgentId === undefined
                || !attachedCapabilities.includes(HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT)
            ) {
                finished = true;
                attachment.detach();
                attachment = undefined;
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            if (
                backgroundCommandCountIds.has(message.request_id)
                || backgroundCommandCountIds.size >= MAX_PENDING_BACKGROUND_COMMAND_COUNTS
            ) {
                socket.destroy();
                return;
            }
            backgroundCommandCountIds.add(message.request_id);
            void send(() => {
                const count = readBackgroundCommandCount?.(countedAgentId);
                return {
                    type: "background_command_count",
                    request_id: message.request_id,
                    ...(count === undefined ? {} : { count }),
                };
            }, () =>
                !finished
                && backgroundCommandCountIds.has(message.request_id)
            ).catch(() => socket.destroy()).finally(() => {
                backgroundCommandCountIds.delete(message.request_id);
            });
            return;
        }
        if (message.type === "run_extension_command") {
            if (
                extensionRequestIds.has(message.request_id)
                || extensionRequestIds.size >= MAX_PENDING_EXTENSION_REQUESTS
            ) {
                socket.destroy();
                return;
            }
            extensionRequestIds.add(message.request_id);
            const workspace = attachedWorkspace;
            const commandSessionId = attachedAgentId;
            if (workspace === undefined) {
                socket.destroy();
                return;
            }
            const controller = new AbortController();
            const operationClosed = operationOpened();
            extensionRequests.add(controller);
            let source = message.command;
            try {
                const descriptor = listExtensionCommands().find(
                    (command) => command.name === message.command,
                );
                if (descriptor !== undefined) {
                    source = `${descriptor.source}/${descriptor.name}`;
                }
            } catch {
                extensionRequests.delete(controller);
                void send({
                    type: "extension_command_failed",
                    request_id: message.request_id,
                    failure: {
                        source,
                        reason: "unavailable",
                        message: "Extension commands are unavailable",
                    },
                }, () =>
                    !finished
                    && extensionRequestIds.has(message.request_id)
                ).catch(() => socket.destroy()).finally(() => {
                    extensionRequestIds.delete(message.request_id);
                    operationClosed();
                });
                return;
            }
            void Promise.resolve().then(() => runExtensionCommand(
                message.command,
                message.arguments_text,
                workspace,
                controller.signal,
                commandSessionId,
            )).then(
                (value) => {
                    if (!finished) {
                        const result = parseExtensionCommandResult(value);
                        if (
                            result === undefined
                            || result.source !== source
                        ) {
                            return send({
                                type: "extension_command_failed",
                                request_id: message.request_id,
                                failure: {
                                    source,
                                    reason: "invalid_result",
                                    message:
                                        "Extension returned an invalid command result",
                                },
                            }, () =>
                                !finished
                                && extensionRequestIds.has(message.request_id)
                            );
                        }
                        return send({
                            type: "extension_command_result",
                            request_id: message.request_id,
                            result: { ...result, ...(commandSessionId === undefined ? {} : sessionStateFields(commandSessionId)) },
                        }, () =>
                            !finished
                            && extensionRequestIds.has(message.request_id)
                        );
                    }
                },
                (error) => {
                    if (!finished) {
                        return send({
                            type: "extension_command_failed",
                            request_id: message.request_id,
                            failure: extensionCommandFailure(
                                source,
                                error,
                            ),
                        }, () =>
                            !finished
                            && extensionRequestIds.has(message.request_id)
                        );
                    }
                },
            ).catch(() => socket.destroy()).finally(() => {
                extensionRequests.delete(controller);
                extensionRequestIds.delete(message.request_id);
                operationClosed();
            });
            return;
        }
        if (message.type === "session_overview") {
            if (!attachedCapabilities.includes(HOST_CAPABILITY_AGENT_OVERVIEW)) {
                void send({
                    type: "session_overview_failed",
                    request_id: message.request_id,
                    reason: "unavailable",
                });
                return;
            }
            if (pendingOverviewRequests >= MAX_PENDING_OVERVIEW_REQUESTS) {
                void send({
                    type: "session_overview_failed",
                    request_id: message.request_id,
                    reason: "busy",
                });
                return;
            }
            pendingOverviewRequests += 1;
            void sendSessionOverview(message.request_id, {
                sourceOffset: message.source_offset,
                sourceLimit: message.source_limit,
                editLimit: message.edit_limit,
            }).finally(() => {
                pendingOverviewRequests -= 1;
            });
            return;
        }
        if (message.type === "read_image_attachment") {
            if (pendingImageReads >= MAX_PENDING_IMAGE_READS) {
                void send({
                    type: "image_attachment_read_failed",
                    request_id: message.request_id,
                    reason: "busy",
                });
                return;
            }
            pendingImageReads += 1;
            void sendImageAttachment(message.request_id, message.attachment_id)
                .finally(() => {
                    pendingImageReads -= 1;
                });
            return;
        }
        if (message.type === "history_page") {
            if (pendingHistoryPages >= MAX_PENDING_HISTORY_PAGES) {
                void send({
                    type: "history_page_failed",
                    request_id: message.request_id,
                    reason: "busy",
                });
                return;
            }
            pendingHistoryPages += 1;
            void sendHistoryPage(message.request_id, message.before, message.around)
                .finally(() => {
                    pendingHistoryPages -= 1;
                });
            return;
        }
        try {
            attachment.send(message);
        } catch {
            socket.destroy();
        }
    }

    async function receiveInitialRequest(line: string): Promise<void> {
        const request = parseHostRequestFrame(line);
        if (request === INVALID_ARC_ENVELOPE) {
            await send({ type: "protocol_error", reason: "unsupported_or_invalid_command" })
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "attach"
            && request.requested_capabilities?.includes(HOST_CAPABILITY_AGENT_HISTORY_PAGING) !== true) {
            clearDeadline();
            finished = true;
            void send({
                type: "attach_failed",
                agent_id: request.agent_id,
                reason: "history_paging_required",
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request !== undefined && forwardHostRequest !== undefined && isHostOnlyRequest(request)) {
            clearDeadline();
            finished = true;
            const controller = new AbortController();
            socket.once("close", () => controller.abort());
            void forwardHostRequest(request, send, controller.signal)
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request !== undefined && isArcRequest(request) && arcOwner !== undefined) {
            clearDeadline();
            if (isShutdownFenced()) { socket.destroy(); return; }
            const operationClosed = request.type === "arc_status" ? undefined : operationOpened();
            try {
                const assessmentAbort = new AbortController();
                socket.once("close", () => assessmentAbort.abort());
                const response = await executeHostArc(arcOwner, request, () => socket.destroyed, readSessionTitles, readSessionWorkspace, {
                    assessor: arcAssessor,
                    signal: assessmentAbort.signal,
                });
                if (response !== undefined && !socket.destroyed) await send(response);
                if (!socket.destroyed) socket.end();
            } catch {
                socket.destroy();
            } finally {
                operationClosed?.();
            }
            return;
        }
        if ((request?.type === "attach" || request?.type === "branch_agent")
            && routeRequest !== undefined && !isShutdownFenced()) {
            clearDeadline();
            let destination: string | undefined;
            try {
                destination = await routeRequest(request);
            } catch {
                clearDeadline();
                finished = true;
                const failure = request.type === "attach"
                    ? { type: "attach_failed", agent_id: request.agent_id, reason: "unavailable" }
                    : { type: "agent_branch_failed", reason: "failed" };
                await send(failure).then(() => socket.end(), () => socket.destroy());
                return;
            }
            if (isShutdownFenced()) {
                socket.destroy();
                return;
            }
            if (destination !== undefined) {
                if (request.type === "attach" && identity.role === "worker"
                    && request.requested_capabilities?.includes(HOST_CAPABILITY_SESSION_ROUTING)) {
                    finished = true;
                    void send({ type: "agent_location_changed", socket_path: destination })
                        .then(() => socket.end(), () => socket.destroy());
                    return;
                }
                attachmentClosed = operationOpened();
                try {
                    forwarded = await forwardSessionConnection(
                        socket, destination, line, identity.role !== "worker" && request.type === "attach",
                    );
                } catch {
                    attachmentClosed();
                    attachmentClosed = undefined;
                    finished = true;
                    const failure = request.type === "attach"
                        ? { type: "attach_failed", agent_id: request.agent_id, reason: "unavailable" }
                        : { type: "agent_branch_failed", reason: "failed" };
                    void send(failure).then(() => socket.end(), () => socket.destroy());
                }
                return;
            }
        }
        if (request?.type === "host_identity") {
            clearDeadline();
            finished = true;
            let approvalDefault: string | undefined;
            if (request.include_approval_default === true) {
                try {
                    approvalDefault = readApprovalDefault?.();
                } catch {}
            }
            void send({
                type: "host_identity",
                pid: identity.pid,
                started_at: identity.started_at,
                protocol_version: HOST_PROTOCOL_VERSION,
                minimum_compatible_protocol_version:
                    HOST_MIN_COMPATIBLE_PROTOCOL_VERSION,
                build_id: identity.build_id,
                role: identity.role ?? "host",
                ...(identity.worker_id === undefined ? {} : { worker_id: identity.worker_id }),
                ...(identity.worker_generation === undefined ? {} : { worker_generation: identity.worker_generation }),
                ...(identity.worker_index === undefined ? {} : { worker_index: identity.worker_index }),
                ...(identity.worker_count === undefined ? {} : { worker_count: identity.worker_count }),
                ...(readWorkersReady === undefined ? {} : { workers_ready: readWorkersReady() }),
                ...(approvalDefault === undefined ? {} : { approval_default: approvalDefault }),
                capabilities,
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "stop_host") {
            clearDeadline();
            finished = true;
            if (request.pid !== identity.pid || request.started_at !== identity.started_at) {
                void send({
                    type: "stop_host_refused",
                    reason: "identity_mismatch",
                    message: "The request names a different host than this one.",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            if (stopWhenIdle === undefined) {
                void send({
                    type: "stop_host_refused",
                    reason: "unavailable",
                    message: "This host cannot wait for its turns to end.",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            const result = stopWhenIdle.request((event) => {
                const response: StopHostResponse = event.type === "stopped"
                    ? { type: "stop_host_stopped", pid: identity.pid, started_at: identity.started_at }
                    : event.type === "abandoned"
                        ? { type: "stop_host_abandoned", message: event.message }
                        : { type: "stop_host_waiting", waiting_on: event.waiting_on };
                return send(response).then(
                    () => { if (event.type !== "waiting") socket.end(); },
                    () => { socket.destroy(); },
                );
            }, request.target_build_id ?? null, { cutFirst: request.force === true, update: request.update === true, requester: request.requester });
            if (!result.accepted) {
                void send({
                    type: "stop_host_refused",
                    reason: result.reason,
                    message: result.message,
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            socket.once("close", result.unsubscribe);
            return;
        }
        if (request?.type === "cut_stop_wait") {
            clearDeadline();
            finished = true;
            void (stopWhenIdle === undefined
                ? Promise.resolve({
                    status: "refused" as const,
                    reason: "no_wait" as const,
                    message: "No stop is waiting, so there is nothing to cut.",
                })
                : stopWhenIdle.cutWait(request.requester)
            ).then((result) => result.status === "done"
                ? send({ type: "cut_stop_wait_done", cut: result.cut, failed: result.failed })
                : send({ type: "cut_stop_wait_refused", reason: result.reason, message: result.message })
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "receive_open_items") {
            clearDeadline();
            finished = true;
            void send({ type: "open_items_receiving" }).catch(() => socket.destroy());
            if (socket.destroyed) return;
            const removeReceiver = openItems.addReceiver((requestId, target) => {
                void send({ type: "open_item_requested", request_id: requestId, target })
                    .catch(() => socket.destroy());
            });
            socket.once("close", removeReceiver);
            return;
        }
        if (request?.type === "answer_open_item") {
            clearDeadline();
            finished = true;
            const accepted = openItems.answer(request.request_id, request.outcome);
            void send({ type: "open_item_answered", accepted })
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "open_item") {
            clearDeadline();
            finished = true;
            const controller = new AbortController();
            socket.once("close", () => controller.abort());
            void openItems.open(request.target, controller.signal)
                .then((outcome) => send({ type: "open_item_result", outcome }))
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "ask_stop_wait_wrap_up") {
            clearDeadline();
            finished = true;
            void (stopWhenIdle === undefined
                ? Promise.resolve({
                    status: "refused" as const,
                    reason: "no_wait" as const,
                    message: "No stop is waiting, so there is nothing to ask.",
                })
                : stopWhenIdle.askToWrapUp(request.notes)
            ).then((result) => result.status === "done"
                ? send({ type: "ask_stop_wait_wrap_up_done", offered: result.offered })
                : send({ type: "ask_stop_wait_wrap_up_refused", reason: result.reason, message: result.message })
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "shutdown_if_idle") {
            clearDeadline();
            finished = true;
            void requestShutdown({
                pid: request.pid,
                started_at: request.started_at,
                protocol_version: HOST_PROTOCOL_VERSION,
                requester_protocol_version:
                    request.requester_protocol_version,
            }).then(async (response) => {
                await send(response);
                if (response.type === "shutdown_if_idle_accepted") {
                    socket.once("close", () => notifyShutdownAccepted("shutdown_if_idle", request.requester));
                }
                socket.end();
            }).catch(() => socket.destroy());
            return;
        }
        if (request?.type === "shutdown_for_replacement") {
            clearDeadline();
            finished = true;
            void requestReplacement({
                pid: request.pid,
                started_at: request.started_at,
                protocol_version: HOST_PROTOCOL_VERSION,
                requester_protocol_version:
                    request.requester_protocol_version,
            }).then(async (response) => {
                await send(response);
                if (response.type === "shutdown_for_replacement_accepted") {
                    socket.once("close", () => notifyShutdownAccepted("shutdown_for_replacement", request.requester));
                }
                socket.end();
            }).catch(() => socket.destroy());
            return;
        }
        if (request?.type === "restart_records") {
            clearDeadline();
            finished = true;
            void Promise.resolve().then(() => restartRecords.list())
                .then((records) => send({ type: "restart_records_list", records }))
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "restart_record_dismiss") {
            clearDeadline();
            finished = true;
            const sessionId = request.session_id;
            void Promise.resolve()
                .then(() => restartRecords.dismiss(sessionId))
                .then(
                    (removed) => send({
                        type: "restart_record_dismissed",
                        session_id: sessionId,
                        removed,
                    }),
                    () => send({
                        type: "restart_record_dismiss_failed",
                        session_id: sessionId,
                    }),
                )
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "provider_select_model") {
            clearDeadline(); finished = true;
            const operationClosed = operationOpened();
            const controller = new AbortController();
            const cancel = () => controller.abort();
            socket.once("close", cancel);
            try {
                if (selectProviderModel === undefined) throw new Error("Model selection is unavailable");
                await selectProviderModel(request.provider, request.model, controller.signal);
                await send({ type: "provider_select_model_result", request_id: request.request_id });
            } catch (error) {
                await send({ type: "provider_request_failed", request_id: request.request_id, reason: error instanceof Error ? error.message : "Could not select model" }).catch(() => {});
            } finally { socket.off("close", cancel); operationClosed(); socket.end(); }
            return;
        }
        if (request?.type === "provider_list" || request?.type === "provider_directory" || request?.type === "provider_save"
            || request?.type === "provider_sign_in" || request?.type === "provider_sign_in_cancel") {
            clearDeadline();
            finished = true;
            const operationClosed = operationOpened();
            const controller = new AbortController();
            socket.once("close", () => controller.abort());
            if (providerSignIn === undefined) {
                await send({ type: "provider_request_failed", request_id: request.request_id, reason: "Provider sign-in is unavailable" }).catch(() => {});
            } else {
                await providerSignIn.handle(request, send, controller.signal);
            }
            operationClosed();
            socket.end();
            return;
        }
        if (request?.type === "provider_forget") {
            clearDeadline(); finished = true;
            const operationClosed = operationOpened();
            void (async () => {
                try {
                    if (forgetProvider === undefined) throw new Error("This host does not support forgetting providers.");
                    const settings = await forgetProvider(request.provider, request.workspace);
                    await send({ type: "model_operation_complete", settings });
                } catch (error) {
                    await send({ type: "model_operation_complete", error: error instanceof Error ? error.message : String(error) }).catch(() => {});
                } finally { operationClosed(); socket.end(); }
            })();
            return;
        }
        if (request?.type === "provider_set_enabled") {
            clearDeadline(); finished = true;
            const operationClosed = operationOpened();
            void (async () => {
                try {
                    if (setProviderEnabled === undefined) throw new Error("This host does not support turning providers off.");
                    const outcome = await setProviderEnabled(request.provider, request.enabled, request.workspace);
                    await send({
                        type: "model_operation_complete",
                        settings: outcome.settings,
                        ...(outcome.warning === undefined ? {} : { warning: outcome.warning }),
                    });
                } catch (error) {
                    await send({ type: "model_operation_complete", error: error instanceof Error ? error.message : String(error) }).catch(() => {});
                } finally { operationClosed(); socket.end(); }
            })();
            return;
        }
        if (request?.type === "model_operation") {
            const operationClosed = operationOpened();
            clearDeadline();
            finished = true;
            let sending = Promise.resolve();
            const onResult = (result: ModelOperationResult) => {
                sending = sending.then(() => send({ type: "model_operation_result", result })).catch(() => {});
            };
            const onStep = (step: ModelOperationStep) => {
                sending = sending.then(() => send({ type: "model_operation_step", step })).catch(() => {});
            };
            void (async () => {
                try {
                    if (operateModels === undefined) throw new Error("This host does not support model operations.");
                    const settings = await operateModels(request, onResult, onStep);
                    await sending;
                    await send({ type: "model_operation_complete", settings });
                } catch (error) {
                    await send({ type: "model_operation_complete", error: error instanceof Error ? error.message : String(error) }).catch(() => {});
                } finally { operationClosed(); socket.end(); }
            })();
            return;
        }
        if (request?.type === "list_extension_commands") {
            clearDeadline();
            finished = true;
            void send(extensionCommandListResponse(listExtensionCommands, request.request_id))
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "model_settings") {
            clearDeadline();
            finished = true;
            const settings = await readModelSettings(request.workspace, request.sessionId);
            void send(
                settings === undefined
                    ? {
                        type: "protocol_error",
                        reason: "unsupported_or_invalid_command",
                    }
                    : { type: "model_settings", settings },
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "extension_call" || request?.type === "extension_page_request") {
            clearDeadline();
            finished = true;
            if (!validPageServerCredential(pageServerExtensionCalls?.credential, request.credential)) {
                void send({
                    type: "extension_request_failed",
                    code: "credential_invalid",
                    message: "The page server credential is invalid",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            const operationClosed = operationOpened();
            const controller = new AbortController();
            socket.once("close", () => controller.abort());
            const extensionCall = request;
            void (async () => {
                try {
                    const value = extensionCall.type === "extension_call"
                        ? await pageServerExtensionCalls!.handle(
                            extensionCall.callerExtensionId,
                            extensionCall.extensionId,
                            extensionCall.name,
                            extensionCall.payload,
                            controller.signal,
                        )
                        : await pageServerExtensionCalls!.handlePageRequest(
                            extensionCall.extensionId,
                            extensionCall.pageId,
                            extensionCall.name,
                            extensionCall.payload,
                            controller.signal,
                        );
                    await send({ type: "extension_response", value });
                } catch (error) {
                    await send({
                        type: "extension_request_failed",
                        message: error instanceof Error ? error.message : String(error),
                        ...(error instanceof ExtensionRequestError ? { code: error.code } : {}),
                    }).catch(() => {});
                } finally {
                    operationClosed();
                    socket.end();
                }
            })();
            return;
        }
        if (request?.type === "extension_request") {
            clearDeadline();
            finished = true;
            const operationClosed = operationOpened();
            const controller = new AbortController();
            socket.once("close", () => controller.abort());
            const extensionRequest = request;
            void (async () => {
                try {
                    if (handleExtensionRequest === undefined) throw new Error("This host cannot run extension requests");
                    const value = await handleExtensionRequest(
                        extensionRequest.extensionId,
                        extensionRequest.name,
                        extensionRequest.payload,
                        controller.signal,
                    );
                    await send({ type: "extension_response", value });
                } catch (error) {
                    await send({ type: "extension_request_failed", message: error instanceof Error ? error.message : String(error) }).catch(() => {});
                } finally { operationClosed(); socket.end(); }
            })();
            return;
        }
        if (request?.type === "catalog_refresh") {
            clearDeadline();
            finished = true;
            if (refreshCatalog === undefined) {
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            const refreshRequest = request;
            void refreshCatalog(
                refreshRequest.provider,
                refreshRequest.workspace,
            ).then(
                (settings) => send(
                    settings === undefined || isCatalogRefreshRefusal(settings)
                        ? {
                            type: "catalog_refresh_failed",
                            provider: refreshRequest.provider,
                            ...(settings === undefined ? {} : { reason: settings.reason }),
                        }
                        : { type: "catalog_refresh", settings },
                ),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "override_settings_update") {
            clearDeadline();
            finished = true;
            if (updateOverrides === undefined) {
                void send({
                    type: "override_settings_update_failed",
                    reason: "unavailable",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            const updateRequest = request;
            void updateOverrides(updateRequest.patch, updateRequest.workspace, updateRequest.sessionId).then(
                (settings) => send(
                    settings === undefined
                        ? { type: "override_settings_update_failed", reason: "unavailable" }
                        : { type: "override_settings_update", settings },
                ),
                () => send({ type: "override_settings_update_failed", reason: "invalid" }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "refresh_catalogs") {
            clearDeadline();
            finished = true;
            if (refreshCatalogs === undefined) {
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            const operationClosed = operationOpened();
            void refreshCatalogs().then(
                (outcomes) => send({ type: "refresh_catalogs_result", outcomes }),
                (error: unknown) => send({
                    type: "refresh_catalogs_failed",
                    reason: userFacingMessage(error)
                        ?? "Catalog refresh failed",
                }),
            ).then(() => socket.end(), () => socket.destroy())
                .finally(operationClosed);
            return;
        }
        if (request?.type === "page_server_url") {
            clearDeadline();
            finished = true;
            const pageServer = readPageServer?.();
            void send(
                pageServer === undefined
                    ? {
                        type: "protocol_error",
                        reason: "unsupported_or_invalid_command",
                    }
                    : "url" in pageServer
                        ? { type: "page_server_url", url: pageServer.url }
                        : { type: "page_server_unavailable", reason: pageServer.unavailable },
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "extension_load_failures") {
            clearDeadline();
            finished = true;
            void send(
                readExtensionLoadFailures === undefined
                    ? {
                        type: "protocol_error",
                        reason: "unsupported_or_invalid_command",
                    }
                    : {
                        type: "extension_load_failures",
                        failures: readExtensionLoadFailures(),
                    },
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "storage_measure") {
            clearDeadline();
            finished = true;
            if (storageMeasure === undefined) {
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            void storageMeasure(request.refresh).then(
                (measurement) => send({ type: "storage_measured", measurement }),
                () => send({
                    type: "storage_failed",
                    operation: "measure",
                    reason: "failed",
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "storage_cleanup_preview" || request?.type === "storage_cleanup") {
            clearDeadline();
            finished = true;
            const operation = request.type === "storage_cleanup_preview" ? "preview" : "cleanup";
            const cleanupOptions = { area: request.area, maxAgeDays: request.max_age_days };
            if (storageCleanupPreview === undefined || storageCleanup === undefined) {
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            void (operation === "preview"
                ? storageCleanupPreview(cleanupOptions.area, cleanupOptions.maxAgeDays)
                    .then((preview) => send({ type: "storage_cleanup_previewed", preview }))
                : storageCleanup(cleanupOptions.area, cleanupOptions.maxAgeDays)
                    .then((result) => send({ type: "storage_cleaned", result }))
            ).catch(() => send({
                type: "storage_failed",
                operation,
                reason: "failed",
            })).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "new_session_agents") {
            clearDeadline();
            finished = true;
            if (readNewSessionAgents === undefined) {
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            void readNewSessionAgents(request.workspace).then(
                (listing) => send({
                    type: "new_session_agents",
                    starts_on: listing.startsOn,
                    agents: listing.agents,
                    notices: listing.notices,
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "list_tool_settings") {
            clearDeadline();
            finished = true;
            if (readToolSettings === undefined) {
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            void readToolSettings()
                .then((settings) => send({ type: "tool_settings", settings }))
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "folder_customizations") {
            clearDeadline();
            finished = true;
            if (readFolderCustomizations === undefined) {
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            void readFolderCustomizations(request.workspace).then(
                (read) => send({
                    type: "folder_customizations",
                    skills: read.skills,
                    agents: {
                        starts_on: read.agents.startsOn,
                        agents: read.agents.agents,
                        notices: read.agents.notices,
                    },
                    sources: read.sources,
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "checkpoint_stores") {
            clearDeadline();
            finished = true;
            if (checkpointStores === undefined) {
                void send({
                    type: "protocol_error",
                    reason: "unsupported_or_invalid_command",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            void checkpointStores(request.destination).then(
                (result) => send({
                    type: "checkpoint_stores_finished",
                    taken_at: result.takenAt,
                    databases: result.databases,
                }),
                (error: unknown) => send({
                    type: "checkpoint_stores_failed",
                    ...reasonOf(error),
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "background_commands") {
            clearDeadline();
            finished = true;
            const operationClosed = operationOpened();
            void Promise.resolve().then(async () => {
                if (backgroundCommands === undefined) throw new Error("Background commands are unavailable.");
                return await backgroundCommands(request.request);
            }).then(
                (result) => send({ type: "background_commands_result", request_id: request.request_id, result }),
                () => send({ type: "background_commands_result", request_id: request.request_id, error: "Background commands are unavailable." }),
            ).then(() => socket.end(), () => socket.destroy()).finally(operationClosed);
            return;
        }
        if (request?.type === "get_work_rows") {
            clearDeadline();
            finished = true;
            if (readWorkRows === undefined) {
                void send({ type: "protocol_error", reason: "unsupported_or_invalid_command" })
                    .then(() => socket.end(), () => socket.destroy());
                return;
            }
            void readWorkRows(request.session_ids.slice(0, 100))
                .then((sessions) => send({ type: "work_rows", sessions }))
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "list_agents") {
            clearDeadline();
            finished = true;
            const listRequest = request;
            void Promise.resolve().then(async () => {
                if (listAgentsWithAvailability !== undefined) return await listAgentsWithAvailability();
                return { agents: await listAgents(), unavailableWorkers: readUnavailableWorkers?.() ?? [] };
            }).then(async ({ agents, unavailableWorkers }) => {
                const archive = createSessionArchiveIndex(agents);
                const page = pageSessionListing(agents, listRequest);
                const pageAgents = page.agents.map((agent) => ({
                    ...agent,
                    archived: archive.effectiveArchived(agent.id),
                }));
                const listed = listRequest.include === undefined
                    ? pageAgents
                    : await readSessionFacts(pageAgents, listRequest.include);
                const reasons = (readWorkerHealth?.() ?? []).flatMap((worker) =>
                    unavailableWorkers.includes(worker.id) && worker.reason !== undefined
                        ? [{ id: worker.id, reason: worker.reason }] : []);
                const attachments = interactiveAttachments.counts?.();
                const rows = attachments === undefined
                    ? listed
                    : withAttachedClients(listed, attachments);
                return send({
                    type: "agent_list",
                    agents: rows,
                    ...(page.next_cursor === undefined
                        ? {}
                        : { next_cursor: page.next_cursor }),
                    total: page.total,
                    ...(attachments === undefined
                        ? {}
                        : { connected_clients: attachments.connected }),
                    ...(unavailableWorkers.length === 0 ? {} : { unavailable_workers: unavailableWorkers }),
                    ...(reasons.length === 0 ? {} : { unavailable_worker_reasons: reasons }),
                });
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (isShutdownFenced()) {
            socket.destroy();
            return;
        }
        if (request?.type === "message_sessions") {
            clearDeadline();
            finished = true;
            if (messageSessions === undefined) {
                void send({ type: "protocol_error", reason: "unsupported_or_invalid_command" })
                    .then(() => socket.end(), () => socket.destroy());
                return;
            }
            const operationClosed = operationOpened();
            void Promise.resolve().then(() => messageSessions(request))
                .then((results) => send({ type: "message_sessions_result", request_id: request.request_id, results }))
                .then(() => socket.end(), () => socket.destroy())
                .finally(operationClosed);
            return;
        }
        if (request?.type === "locate_agent") {
            clearDeadline();
            finished = true;
            const operationClosed = operationOpened();
            void (locateAgent?.(request.agent_id) ?? answerLocateAgent(
                request.agent_id, findAgent, socketPath, identity.build_id,
            ))
                .then((reply) => send(reply))
                .then(() => socket.end(), () => socket.destroy())
                .finally(operationClosed);
            return;
        }
        if (request?.type === "search_sessions") {
            clearDeadline();
            finished = true;
            const operationClosed = operationOpened();
            const scan = searchSessions === undefined
                ? Promise.resolve(undefined)
                : searchSessions(request.query).catch(() => undefined);
            void scan.then((results) => send(results === undefined
                ? { type: "session_search_unavailable" }
                : { type: "session_search_results", results }))
                .then(() => socket.end(), () => socket.destroy())
                .finally(operationClosed);
            return;
        }
        if (request?.type === "schedule_operation") {
            clearDeadline();
            finished = true;
            const operationClosed = operationOpened();
            void runScheduleOperation(request.operation).then(
                (result) => send({ type: "schedule_result", result }),
                (error) => send({
                    type: "schedule_failed",
                    reason: userFacingMessage(error) ?? "Schedule operation failed",
                }),
            ).then(() => socket.end(), () => socket.destroy())
                .finally(operationClosed);
            return;
        }
        if (request?.type === "start_project_coordinator") {
            clearDeadline();
            finished = true;
            const start = startProjectCoordinator;
            if (start === undefined) {
                void send({
                    type: "agent_start_failed",
                    operation: "create",
                    reason: "The coordinator could not be started.",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            const operationClosed = operationOpened();
            void start(request).then(
                (reply) => send(reply),
                () => send({
                    type: "agent_start_failed",
                    operation: "create",
                    reason: "The coordinator could not be started.",
                }),
            ).then(() => socket.end(), () => socket.destroy())
                .finally(operationClosed);
            return;
        }
        if (request?.type === "create_agent") {
            clearDeadline();
            finished = true;
            startAgent("create", async () => {
                // registry.create allows hidden agents for extensions, so a client is held to the listed ones here.
                if (request.agent !== undefined && readNewSessionAgents !== undefined) {
                    const listing = await readNewSessionAgents(request.workspace);
                    if (!listing.agents.some((agent) => agent.name === request.agent)) {
                        throw new UserFacingError(`Agent "${request.agent}" was not found.`);
                    }
                }
                return await createAgent({
                    ...(request.workspace === undefined
                        ? {}
                        : { workspace: request.workspace }),
                    ...(request.approval_mode === undefined
                        ? {}
                        : { approvalMode: request.approval_mode }),
                    ...(request.lifetime === "ephemeral"
                        ? { ephemeral: true }
                        : {}),
                    ...(request.startup_profile === undefined
                        ? {}
                        : { startupProfile: request.startup_profile }),
                    ...(request.notes_offer === true ? { notesOffer: true } : {}),
                    ...(request.write_roots === undefined
                        ? {}
                        : { writeRoots: request.write_roots }),
                    ...(request.read_roots === undefined
                        ? {}
                        : { readRoots: request.read_roots }),
                    ...(request.agent === undefined
                        ? {}
                        : { agentName: request.agent }),
                    ...(request.model === undefined
                        ? {}
                        : { model: request.model }),
                    ...(request.effort === undefined
                        ? {}
                        : { effort: request.effort }),
                    ...(request.unattended === undefined
                        ? {}
                        : { unattended: unattendedFromWire(request.unattended) }),
                    ...(request.limits === undefined ? {} : { limits: limitsFromWire(request.limits) }),
                });
            });
            return;
        }
        if (request?.type === "resume_agent") {
            clearDeadline();
            finished = true;
            startAgent("resume", () => resumeAgent(request.session_path));
            return;
        }
        if (request?.type === "branch_agent") {
            clearDeadline();
            finished = true;
            const hasOptions = request.approval_mode !== undefined
                || request.lifetime === "ephemeral"
                || (request.initial_messages?.length ?? 0) > 0
                || request.hide_inherited_messages === true;
            const requiresCommit = request.lifetime === "ephemeral";
            if (
                hasOptions
                && !capabilities.includes(HOST_CAPABILITY_AGENT_BRANCH_OPTIONS)
            ) {
                void send({
                    type: "agent_branch_failed",
                    reason: "unsupported_options",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            if (
                (request.initial_messages?.length ?? 0) > 0
                && !capabilities.includes(
                    HOST_CAPABILITY_AGENT_BRANCH_INITIAL_MESSAGES,
                )
            ) {
                void send({
                    type: "agent_branch_failed",
                    reason: "unsupported_options",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            if (
                request.hide_inherited_messages === true
                && !capabilities.includes(HOST_CAPABILITY_AGENT_CONTEXT_SYNC)
            ) {
                void send({
                    type: "agent_branch_failed",
                    reason: "unsupported_options",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            if (
                request.initial_messages?.some((message) =>
                    message.compactionBarrier === true
                ) === true
                && !capabilities.includes(
                    HOST_CAPABILITY_AGENT_BRANCH_COMPACTION_BARRIERS,
                )
            ) {
                void send({
                    type: "agent_branch_failed",
                    reason: "unsupported_options",
                }).then(() => socket.end(), () => socket.destroy());
                return;
            }
            const branchAbort = new AbortController();
            socket.once("close", () => branchAbort.abort());
            void branchAgent({
                sourceId: request.source_agent_id,
                position: request.position,
                ...(request.entry_id === undefined
                    ? {}
                    : { entryId: request.entry_id }),
                ...(request.approval_mode === undefined
                    ? {}
                    : { approvalMode: request.approval_mode }),
                ...(request.lifetime === "ephemeral"
                    ? { ephemeral: true }
                    : {}),
                ...(request.initial_messages === undefined
                    ? {}
                    : { initialMessages: request.initial_messages }),
                ...(request.hide_inherited_messages === true
                    ? { hideInheritedMessages: true }
                    : {}),
                signal: branchAbort.signal,
                ...(requiresCommit ? { deferPublication: true } : {}),
            }).then(
                (result) => result === undefined
                    ? send({
                        type: "agent_branch_failed",
                        reason: "source_unavailable",
                    })
                    : requiresCommit
                        ? beginBranchCommit(result)
                        : send({
                            type: "agent_branched",
                            agent_id: result.agent.id,
                            workspace: result.agent.workspace,
                            ...(result.prompt === undefined
                                ? {}
                                : { prompt: result.prompt }),
                        }),
                () => send({ type: "agent_branch_failed", reason: "failed" }),
            ).then(() => {
                if (!requiresCommit || pendingBranchId === undefined) {
                    socket.end();
                }
            }, () => {
                discardPendingBranch();
                socket.destroy();
            });
            return;
        }
        if (request?.type === "sync_agent_context") {
            clearDeadline();
            finished = true;
            void syncAgentContext(request.agent_id).then(
                (result) => send({
                    type: "agent_context_synced",
                    outcome: result.status,
                    turns: result.turns,
                }),
                () => send({
                    type: "agent_context_synced",
                    outcome: "failed",
                    turns: 0,
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "commit_agent_branch") {
            if (request.agent_id !== pendingBranchId) {
                socket.destroy();
                return;
            }
            const committedId = pendingBranchId;
            if (!commitBranch(committedId)) {
                socket.destroy();
                return;
            }
            clearDeadline();
            pendingBranchId = undefined;
            finished = true;
            void send({
                type: "agent_branch_committed",
                agent_id: committedId,
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "trash_session") {
            clearDeadline();
            finished = true;
            void trashSession(
                request.target_agent_id,
                request.force === true,
            ).then(
                (result) => result === "trashed"
                    ? send({
                        type: "session_trashed",
                        agent_id: request.target_agent_id,
                    })
                    : send({
                        type: "session_trash_rejected",
                        agent_id: request.target_agent_id,
                        reason: result,
                    }),
                () => send({
                    type: "session_trash_rejected",
                    agent_id: request.target_agent_id,
                    reason: "failed",
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "close_agent") {
            clearDeadline();
            finished = true;
            void closeAgent(
                request.target_agent_id,
            ).then(
                (result) => result.status === "closed"
                    ? send({
                        type: "agent_closed",
                        agent_id: request.target_agent_id,
                        session_retained: result.sessionRetained !== false,
                    })
                    : send({
                        type: "agent_close_rejected",
                        agent_id: request.target_agent_id,
                        reason: result.status,
                    }),
                () => send({
                    type: "agent_close_rejected",
                    agent_id: request.target_agent_id,
                    reason: "failed",
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "block_session") {
            clearDeadline();
            finished = true;
            void blockSession(request).then(
                (result) => result.status === "blocked"
                    ? send({
                        type: "session_blocked",
                        agent_id: request.target_agent_id,
                        session_ids: result.sessionIds,
                    })
                    : send({
                        type: "session_block_rejected",
                        agent_id: request.target_agent_id,
                        reason: result.reason,
                    }),
                () => send({
                    type: "session_block_rejected",
                    agent_id: request.target_agent_id,
                    reason: "failed",
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "unblock_session") {
            clearDeadline();
            finished = true;
            void unblockSession(request).then(
                (result) => result.status === "unblocked"
                    ? send({
                        type: "session_unblocked",
                        agent_id: request.target_agent_id,
                        session_ids: result.sessionIds,
                        ...(result.unconfirmedSessionIds === undefined
                            || result.unconfirmedSessionIds.length === 0
                            ? {}
                            : { unconfirmed_session_ids: result.unconfirmedSessionIds }),
                    })
                    : send({
                        type: "session_unblock_rejected",
                        agent_id: request.target_agent_id,
                        reason: result.reason,
                    }),
                () => send({
                    type: "session_unblock_rejected",
                    agent_id: request.target_agent_id,
                    reason: "failed",
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "import_session") {
            clearDeadline();
            finished = true;
            void importSession(request.path).then(
                (result) => result.status === "imported"
                    ? send({
                        type: "session_imported",
                        agent_id: result.sessionId,
                        session_path: result.sessionPath,
                        existing: result.existing,
                    })
                    : send({
                        type: "session_import_rejected",
                        reason: result.reason,
                    }),
                () => send({
                    type: "session_import_rejected",
                    reason: "failed",
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "list_importable_sessions") {
            clearDeadline();
            finished = true;
            void listImportableSessions(request.workspace)
                .then((listing) => send({ type: "importable_sessions", ...listing }))
                .then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "set_session_archived") {
            clearDeadline();
            finished = true;
            void (async () => {
                const index = createSessionArchiveIndex(await listAgents());
                const root = index.rootAgentId(request.target_agent_id);
                if (root === undefined) return "not_found" as const;
                return await setSessionArchived(root, request.archived);
            })().then(
                (result) => result === "updated"
                    ? send({ type: "session_archived", agent_id: request.target_agent_id, archived: request.archived })
                    : send({ type: "session_archive_rejected", agent_id: request.target_agent_id, reason: result }),
                () => send({ type: "session_archive_rejected", agent_id: request.target_agent_id, reason: "failed" }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "rename_session") {
            clearDeadline();
            finished = true;
            void renameSession(
                request.target_agent_id,
                request.name,
            ).then(
                (result) => result.status === "renamed"
                    ? send({
                        type: "session_renamed",
                        agent_id: request.target_agent_id,
                        name: result.name,
                    })
                    : send({
                        type: "session_rename_rejected",
                        agent_id: request.target_agent_id,
                        reason: result.status,
                    }),
                () => send({
                    type: "session_rename_rejected",
                    agent_id: request.target_agent_id,
                    reason: "failed",
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "move_session") {
            clearDeadline();
            finished = true;
            void moveSession(
                request.session_id,
                { workspace: request.workspace },
            ).then(
                (result) => result.status === "moved"
                    ? send({
                        type: "session_moved",
                        session_id: request.session_id,
                        workspace: result.workspace,
                    })
                    : send({
                        type: "session_move_rejected",
                        session_id: request.session_id,
                        reason: result.status,
                    }),
                () => send({
                    type: "session_move_rejected",
                    session_id: request.session_id,
                    reason: "failed",
                }),
            ).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request?.type === "get_context_report") {
            clearDeadline();
            try {
                if (routeRequest !== undefined && !isShutdownFenced()) {
                    const destination = await routeRequest(request);
                    if (isShutdownFenced()) {
                        socket.destroy();
                        return;
                    }
                    if (destination !== undefined) {
                        forwarded = await forwardSessionConnection(socket, destination, line, identity.role !== "worker");
                        return;
                    }
                }
                const agent = findResidentAgent(request.agent_id);
                finished = true;
                await send(await contextReport(request, agent?.closed ? undefined : agent?.contextReportSource));
                socket.end();
            } catch {
                finished = true;
                await send({ type: "context_report_failed", reason: "unavailable" }).then(() => socket.end(), () => socket.destroy());
            }
            return;
        }
        if (request?.type !== "attach") {
            socket.destroy();
            return;
        }
        clearDeadline();

        let agent: ResidentAgent | undefined;
        try {
            agent = await findAgent(request.agent_id);
        } catch (error) {
            finished = true;
            void send({
                type: "attach_failed",
                agent_id: request.agent_id,
                reason: "unavailable",
                ...(error instanceof ProviderUnavailableError
                    ? {
                        unavailable_reason: "provider_unavailable" as const,
                        provider: error.provider,
                    }
                    : {}),
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (agent === undefined) {
            if (routeRequest !== undefined && !isShutdownFenced()) {
                let destination: string | undefined;
                try {
                    destination = await routeRequest(request);
                } catch {
                    finished = true;
                    await send({ type: "attach_failed", agent_id: request.agent_id, reason: "unavailable" })
                        .then(() => socket.end(), () => socket.destroy());
                    return;
                }
                if (isShutdownFenced()) {
                    socket.destroy();
                    return;
                }
                if (destination !== undefined) {
                    attachmentClosed = operationOpened();
                    try {
                        forwarded = await forwardSessionConnection(socket, destination, line, identity.role !== "worker");
                    } catch {
                        attachmentClosed();
                        attachmentClosed = undefined;
                        finished = true;
                        void send({ type: "attach_failed", agent_id: request.agent_id, reason: "unavailable" })
                            .then(() => socket.end(), () => socket.destroy());
                    }
                    return;
                }
            }
            finished = true;
            void send({
                type: "attach_failed",
                agent_id: request.agent_id,
                reason: "not_found",
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }

        if (agent.closed) {
            finished = true;
            void send({
                type: "attach_failed",
                agent_id: request.agent_id,
                reason: "unavailable",
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (socket.destroyed || socket.readableEnded) return;
        if (request.after_seq !== undefined
            && (!request.requested_capabilities?.includes(
                HOST_CAPABILITY_AGENT_ATTACH_RESUME,
            )
                || !capabilities.includes(
                    HOST_CAPABILITY_AGENT_ATTACH_RESUME,
                ))) {
            finished = true;
            void send({
                type: "attach_failed",
                agent_id: request.agent_id,
                reason: "unavailable",
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }
        const negotiated = negotiateHostCapabilities(
            request.requested_capabilities ?? [],
            capabilities,
        ).filter((capability) =>
            capability !== HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE
            || request.attachment_kind === "interactive"
        );
        let lease: string | undefined;
        if (request.attachment_kind === "interactive") {
            try {
                lease = await interactiveAttachments.open(agent.id, request.client_id!);
            } catch {
                finished = true;
                void send({ type: "attach_failed", agent_id: request.agent_id, reason: "unavailable" })
                    .then(() => socket.end(), () => socket.destroy());
                return;
            }
            if (socket.destroyed || finished || agent.closed) {
                void interactiveAttachments.detach(lease, agent.id).then((roots) => {
                    for (const rootId of roots) void interactiveAttachments.closeIfReady(rootId).catch(() => undefined);
                }).catch(() => undefined);
                if (!socket.destroyed && !finished) {
                    finished = true;
                    void send({ type: "attach_failed", agent_id: request.agent_id, reason: "unavailable" })
                        .then(() => socket.end(), () => socket.destroy());
                }
                return;
            }
        }
        let attached: AgentAttachment;
        try {
            if (negotiated.includes(HOST_CAPABILITY_CLIENT_TOOLS) && request.client_tools?.length) {
                clientToolCalls = new AttachmentToolCalls(request.client_tools, (call) => send(call, () => !finished && attachment !== undefined));
            }
            attached = agent.attach(request.after_seq, CLIENT_ATTACHMENT_QUEUE_LIMITS, {
                reasoningProgress: negotiated.includes(HOST_CAPABILITY_AGENT_REASONING_PROGRESS),
                facts: {
                    turnResult: negotiated.includes(HOST_CAPABILITY_AGENT_TURN_RESULT),
                    toolCallIds: negotiated.includes(HOST_CAPABILITY_AGENT_TOOL_CALL_IDS),
                    toolTruncation: negotiated.includes(HOST_CAPABILITY_AGENT_TOOL_TRUNCATION),
                    subagentName: negotiated.includes(HOST_CAPABILITY_AGENT_SUBAGENT_NAME),
                    unattended: negotiated.includes(HOST_CAPABILITY_SESSION_UNATTENDED),
                    outputSchema: negotiated.includes(HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA),
                    limits: negotiated.includes(HOST_CAPABILITY_SESSION_LIMITS),
                },
            }, clientToolCalls);
        } catch {
            if (lease !== undefined) {
                void interactiveAttachments.detach(lease, agent.id).then((roots) => {
                    for (const rootId of roots) void interactiveAttachments.closeIfReady(rootId).catch(() => undefined);
                }).catch(() => undefined);
            }
            finished = true;
            void send({
                type: "attach_failed",
                agent_id: request.agent_id,
                reason: "unavailable",
            }).then(() => socket.end(), () => socket.destroy());
            return;
        }
        if (request.attachment_kind === "interactive") agent.interactiveOpened();
        attachment = attached;
        attachedAgent = agent;
        attachedAgentId = agent.id;
        attachedClientId = request.client_id;
        attachedWorkspace = agent.workspace;
        attachmentClosed = attachmentOpened();
        const attachedId = agent.id;
        attachedCapabilities = negotiated;
        interactiveAttachment = lease;
        sentBackgroundAgents = readBackgroundAgents(attachedId);
        const wantsWorkIndex = negotiated.includes(HOST_CAPABILITY_WORK_INDEX);
        const wantsSessionTitle = negotiated.includes(
            HOST_CAPABILITY_SESSION_TITLE,
        );
        const wantsStopWait = negotiated.includes(HOST_CAPABILITY_STOP_WAIT);
        stopWatchingRoster = onRosterChanged(() => {
            sendBackgroundAgents(attachedId);
            if (wantsWorkIndex) sendWorkIndex();
            if (wantsSessionTitle) sendSessionTitle(attachedId);
        });
        stopWatchingShow = watchSessionShow(attachedId, negotiated);
        stopWatchingProjectSessions = watchProjectSessions(negotiated);
        stopWatchingProjectChanges = watchProjectChanges(negotiated);
        void send({
            type: "attached",
            agent_id: attachedId,
            workspace: agent.workspace,
            scratch_directory: scratchDirectory(attachedId),
            ...(agent.failed ? { failed: true as const } : {}),
            background_agents: sentBackgroundAgents,
            capabilities: negotiated,
            ...(negotiated.includes(HOST_CAPABILITY_AGENT_SESSION_PATH)
                ? {
                    session_id: attachedId,
                    ...(agent.sessionPath === undefined ? {} : { session_path: agent.sessionPath }),
                }
                : {}),
        }).then(
            () => {
                if (wantsWorkIndex) sendWorkIndex();
                if (wantsSessionTitle) sendSessionTitle(attachedId);
                if (wantsStopWait && stopWaitObserver !== undefined) {
                    stopWatchingStopWait = stopWaitObserver.observe(sendStopWaitEvent);
                }
                return forwardAgentUpdates(agent, attached);
            },
            () => socket.destroy(),
        );
    }

    function beginBranchCommit(
        result: BranchedRegisteredAgent,
    ): Promise<void> {
        pendingBranchId = result.agent.id;
        return send({
            type: "agent_branched",
            agent_id: result.agent.id,
            workspace: result.agent.workspace,
            requires_commit: true,
            ...(result.prompt === undefined ? {} : { prompt: result.prompt }),
        }).then(() => {
            finished = false;
            armDeadline();
            receiveLines();
        });
    }

    function discardPendingBranch(): void {
        const id = pendingBranchId;
        pendingBranchId = undefined;
        if (id !== undefined) {
            void discardBranch(id);
        }
    }

    function readBackgroundAgents(
        attachedAgentId: string,
    ): BackgroundAgentsSnapshot {
        try {
            return backgroundAgentsSnapshot(
                listBackgroundAgents(),
                attachedAgentId,
            );
        } catch {
            return NO_BACKGROUND_AGENTS;
        }
    }

    function sendBackgroundAgents(attachedAgentId: string): void {
        if (finished || attachment === undefined) {
            return;
        }
        const next = readBackgroundAgents(attachedAgentId);
        if (sameBackgroundAgents(next, sentBackgroundAgents)) {
            return;
        }
        sentBackgroundAgents = next;
        void send({
            type: "background_agents",
            running: next.running,
            children: next.children,
            has_parent: next.has_parent,
        }, () => !finished && attachment !== undefined)
            .catch(() => socket.destroy());
    }

    function sendWorkIndex(): void {
        if (finished || attachment === undefined) {
            return;
        }
        let next: WorkIndexSnapshot;
        try {
            next = readWorkIndex();
        } catch {
            return;
        }
        // A client re-reads the session list on each work index, so a changed
        // attach count sends one even when the rows are the same.
        const attached = attachedClientsKey();
        if (
            sentWorkIndex !== undefined
            && sameWorkIndex(next, sentWorkIndex)
            && attached === sentAttachedClientsKey
        ) {
            return;
        }
        sentWorkIndex = next;
        sentAttachedClientsKey = attached;
        void send({ type: "work_index", index: next },
            () => !finished && attachment !== undefined)
            .catch(() => socket.destroy());
    }

    /** Changes whenever the number of clients on any conversation does. */
    function attachedClientsKey(): string {
        const counts = interactiveAttachments.counts?.();
        // A session process holds no counts; its copy of the roster carries them.
        const perSession = counts === undefined
            ? listBackgroundAgents().map((agent) => [agent.id, agent.attached_clients ?? 0] as const)
            : [...counts.bySession];
        return perSession
            .filter(([, clients]) => clients > 0)
            .map(([id, clients]) => `${id}:${clients}`)
            .sort()
            .join(" ");
    }

    function sendStopWaitEvent(event: StopWaitEvent): Promise<void> | undefined {
        if (finished || attachment === undefined) {
            return;
        }
        return send(stopWaitWireMessage(event), () => !finished && attachment !== undefined)
            .catch(() => { socket.destroy(); });
    }

    function watchSessionShow(
        attachedAgentId: string,
        negotiated: readonly string[],
    ): (() => void) | undefined {
        if (subscribeSessionShow === undefined) return undefined;
        const stops: (() => void)[] = [];
        const surfaces = [
            [HOST_CAPABILITY_SESSION_SHOW_WINDOW, "window"],
            [HOST_CAPABILITY_SESSION_SHOW_TERMINAL, "terminal"],
        ] as const;
        for (const [capability, surface] of surfaces) {
            if (!negotiated.includes(capability)) continue;
            stops.push(subscribeSessionShow(attachedAgentId, surface, (target) => {
                void send({
                    type: "session_show",
                    agent_id: attachedAgentId,
                    target: target.id,
                }, () => !finished && attachment !== undefined)
                    .catch(() => socket.destroy());
            }));
        }
        return stops.length === 0 ? undefined : () => stops.forEach((stop) => stop());
    }

    function watchProjectSessions(
        negotiated: readonly string[],
    ): (() => void) | undefined {
        if (subscribeProjectSessions === undefined
            || !negotiated.includes(HOST_CAPABILITY_PROJECT_SESSIONS)) {
            return undefined;
        }
        return subscribeProjectSessions((added) => {
            void send({
                type: "project_session_added",
                project_id: added.project_id,
                session_id: added.session_id,
                title: added.title,
            }, () => !finished && attachment !== undefined)
                .catch(() => socket.destroy());
        });
    }

    function watchProjectChanges(
        negotiated: readonly string[],
    ): (() => void) | undefined {
        if (subscribeProjectChanges === undefined
            || !negotiated.includes(HOST_CAPABILITY_PROJECT_CHANGES)) {
            return undefined;
        }
        return subscribeProjectChanges((change) => {
            void send({
                type: "project_changed",
                project_id: change.project_id,
                change: change.change,
            }, () => !finished && attachment !== undefined)
                .catch(() => socket.destroy());
        });
    }

    function sendSessionTitle(attachedAgentId: string): void {
        if (finished || attachment === undefined) {
            return;
        }
        let title: string | undefined;
        try {
            title = listBackgroundAgents()
                .find((summary) => summary.id === attachedAgentId)?.title;
        } catch {
            return;
        }
        if (sentSessionTitle !== undefined && sentSessionTitle.title === title) {
            return;
        }
        sentSessionTitle = { title };
        void send({
            type: "session_title",
            agent_id: attachedAgentId,
            ...(title === undefined ? {} : { title }),
        }, () => !finished && attachment !== undefined)
            .catch(() => socket.destroy());
    }

    function startAgent(
        operation: "create" | "resume",
        start: () => Promise<Pick<ResidentAgent, "id" | "workspace">>,
    ): void {
        void Promise.resolve().then(start).then(async (agent) => {
            const location = await readyLocation?.(agent.id);
            return send({
                type: "agent_ready",
                agent_id: agent.id,
                workspace: agent.workspace,
                ...(location === undefined ? {} : {
                    socket_path: location.socket_path,
                    worker_id: location.worker_id,
                    worker_generation: location.worker_generation,
                }),
            }).then(() => socket.end(), () => socket.destroy());
        }).catch((error: unknown) => {
            if (userFacingMessage(error) === undefined) {
                try {
                    onAgentStartFailure(operation, error);
                } catch {
                }
            }
            return send({
                type: "agent_start_failed",
                operation,
                ...reasonOf(error),
            }).then(
                () => socket.end(),
                () => socket.destroy(),
            );
        });
    }

    function reasonOf(error: unknown): {
        readonly reason?: string;
        readonly reason_code?: "provider_unavailable";
        readonly provider?: string;
    } {
        const reason = userFacingMessage(error);
        return {
            ...(reason === undefined ? {} : { reason }),
            ...(error instanceof ProviderUnavailableError
                ? {
                    reason_code: "provider_unavailable" as const,
                    provider: error.provider,
                }
                : {}),
        };
    }

    function sessionStateFields(sessionId: string) {
        const state = readExtensionState(sessionId);
        return Object.keys(state).length === 0 ? {} : { extensionState: state };
    }

    async function forwardAgentUpdates(
        agent: ResidentAgent,
        attached: AgentAttachment,
    ): Promise<void> {
        let first = true;
        try {
            while (attachment === attached) {
                const pending = await attached.receivePending();
                const initial = first;
                first = false;
                const stateFields = pending.type === "history" || pending.type === "turn_finished"
                    ? sessionStateFields(agent.id)
                    : {};
                await send(() => {
                    const update = pending.take();
                    if (update === undefined) return undefined;
                    return update.type === "history" || update.type === "turn_finished"
                        ? {
                            ...update,
                            ...(initial && update.type === "history" && update.status === undefined
                                && identity.role === "worker" && (identity.worker_generation ?? 1) > 1
                                ? { status: "idle" as const } : {}),
                            ...stateFields,
                        }
                        : update;
                });
            }
        } catch {
            if (attachment === attached && !agent.failed) {
                socket.destroy();
            }
        }
    }

    function decode(bytes: Buffer): string | undefined {
        try {
            return decoder.decode(bytes);
        } catch {
            return undefined;
        }
    }
}

function validPageServerCredential(expected: string | undefined, received: string | undefined): boolean {
    if (expected === undefined || received === undefined) return false;
    const expectedBytes = Buffer.from(expected, "utf8");
    const receivedBytes = Buffer.from(received, "utf8");
    return expectedBytes.length > 0
        && expectedBytes.length === receivedBytes.length
        && timingSafeEqual(expectedBytes, receivedBytes);
}

function writeSocketMessage(socket: Socket, message: object): Promise<void> {
    if (socket.destroyed) {
        return Promise.reject(new Error("Host socket is closed"));
    }
    const flushed = socket.write(`${JSON.stringify(message)}\n`);
    if (flushed) {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        const cleanup = (): void => {
            socket.off("drain", onDrain);
            socket.off("error", onError);
            socket.off("close", onClose);
        };
        const onDrain = (): void => {
            cleanup();
            resolve();
        };
        const onError = (error: Error): void => {
            cleanup();
            reject(error);
        };
        const onClose = (): void => {
            cleanup();
            reject(new Error("Host socket is closed"));
        };
        socket.once("drain", onDrain);
        socket.once("error", onError);
        socket.once("close", onClose);
    });
}

function extensionCommandListResponse(
    list: () => readonly ExtensionCommandDescriptor[],
    requestId: string,
): import("./protocol.ts").ExtensionCommandListResponse | import("./protocol.ts").ExtensionCommandFailedResponse {
    try {
        return { type: "extension_command_list", request_id: requestId, commands: list() };
    } catch {
        return {
            type: "extension_command_failed",
            request_id: requestId,
            failure: {
                source: "vera.extensions",
                reason: "unavailable",
                message: "Extension commands are unavailable",
            },
        };
    }
}

function extensionCommandFailure(
    command: string,
    error: unknown,
): {
    readonly source: string;
    readonly reason:
        | "unavailable"
        | "handler_failed"
        | "timeout"
        | "cancelled"
        | "invalid_result";
    readonly message: string;
} {
    const message = error instanceof Error ? error.message : String(error);
    let reason:
        | "unavailable"
        | "handler_failed"
        | "timeout"
        | "cancelled"
        | "invalid_result" = "handler_failed";
    if (error instanceof Error && error.name === "AbortError") {
        reason = "cancelled";
    } else if (error instanceof ExtensionOperationTimeoutError) {
        reason = "timeout";
    } else if (error instanceof ExtensionCommandUnavailableError) {
        reason = "unavailable";
    } else if (error instanceof InvalidExtensionCommandResultError) {
        reason = "invalid_result";
    }
    return {
        source: command,
        reason,
        message,
    };
}

function listen(server: Server, socketPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const onError = (error: Error): void => {
            server.off("listening", onListening);
            reject(error);
        };
        const onListening = (): void => {
            server.off("error", onError);
            resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(socketPath);
    });
}

export class HostSocketHeldError extends Error {
    constructor(readonly pid: number, socketPath: string, answering = false) {
        super(
            answering
                ? `Resident Vera host PID ${pid} is already serving `
                    + `${socketPath}, so a new host did not take it. Stop it`
                    + " with 'vera host stop'."
                : `Resident Vera host PID ${pid} still holds ${socketPath} but`
                    + " is not answering, so a new host did not take it. Stop"
                    + " it with 'vera host stop --force'.",
        );
        this.name = "HostSocketHeldError";
    }
}

// Bun unlinks the path a listener bound when it closes, even after another host replaced it.
// The public path is a hard link to a socket bound at a private name, so that unlink misses it.
async function listenAfterRemovingStaleSocket(
    server: Server,
    socketPath: string,
    lockPath: string,
): Promise<Stats> {
    await clearSocketPathOrRefuse(socketPath, lockPath);
    const privateDirectory = await mkdtemp(join(dirname(socketPath), ".v-"));
    const privateSocketPath = join(privateDirectory, "s");
    let owned: Stats | undefined;
    let published = false;
    try {
        await listen(server, privateSocketPath);
        owned = await lstat(privateSocketPath);
        await chmod(privateSocketPath, 0o600);
        try {
            await link(privateSocketPath, socketPath);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            await clearSocketPathOrRefuse(socketPath, lockPath);
            await link(privateSocketPath, socketPath);
        }
        published = true;
        await unlink(privateSocketPath);
        await rmdir(privateDirectory);
        return owned;
    } catch (error) {
        await closeServer(server);
        if (published) await removeOwnedSocket(socketPath, owned);
        await removeOwnedSocket(privateSocketPath, owned);
        try {
            await rmdir(privateDirectory);
        } catch (cleanupError) {
            if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") throw cleanupError;
        }
        throw error;
    }
}

async function clearSocketPathOrRefuse(
    socketPath: string,
    lockPath: string,
): Promise<void> {
    try {
        await stat(socketPath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const identity = await requestHostIdentity(socketPath);
        if (identity !== undefined) {
            throw new HostSocketHeldError(identity.pid, socketPath, true);
        }
    }
    const inspection = await inspectHostLockFile(lockPath);
    // A damaged lock may stand for a wedged host that still owns this socket.
    refuseDamagedHostLock(inspection);
    const owner = inspection.state === "valid" ? inspection.record : undefined;
    if (
        owner !== undefined
        && owner.socket_path === socketPath
        && owner.pid !== process.pid
        && processIsAlive(owner.pid)
        // An unreadable start time still holds the socket; unlinking it would
        // orphan a live host.
        && checkRecordIdentity(owner) !== "mismatch"
    ) {
        throw new HostSocketHeldError(owner.pid, socketPath);
    }

    try {
        await unlink(socketPath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw error;
        }
    }
}

function closeServer(server: Server): Promise<void> {
    if (!server.listening) {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        server.close((error) => error === undefined ? resolve() : reject(error));
    });
}

async function prepareSocketDirectory(socketPath: string): Promise<void> {
    const directory = dirname(socketPath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (socketPath === defaultHostSocketPath()) {
        await chmod(directory, 0o700);
    }
}

function currentProcessStartedAt(): string {
    return new Date(Date.now() - process.uptime() * 1_000).toISOString();
}
