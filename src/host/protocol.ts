import { parseClientTools, type ClientToolCall, type ClientToolReply } from "./client-tool-wire.ts";
import { isOpenTarget, type OpenTarget } from "../open-target.ts";
import { OPEN_ITEM_MESSAGE_LIMIT, type OpenItemAnswer, type OpenItemOutcome } from "./open-items.ts";
import type { RegisteredToolDefinition } from "../tools/types.ts";
import { parseContextReportRequest, type ContextReportRequest, type ContextReportResponse } from "./context-report.ts";
import type { ProviderSignInStatus } from "../providers/provider-sign-in.ts";
import type { DirectoryMatch } from "../providers/model-directory.ts";
import { isSafeProviderId } from "../providers/provider-id.ts";
import type { ProviderDeclarationProtocol } from "../providers/definitions.ts";
import type { JsonValue } from "../sdk/hooks.ts";
import type { ExtensionRequestErrorCode } from "../extensions/request-error.ts";
import type { ExtensionCall, ExtensionPageRequest, ExtensionRequest } from "./extension-request-protocol.ts";
import type { ModelOperation, ModelOperationResult, ModelOperationStep } from "../model/model-operations.ts";
import { createConnection, type Socket } from "node:net";
import { isAbsolute } from "node:path";

import {
    parseClientCommand,
    type AttachmentRef,
    type ClientCommand,
    type PromptCommand,
    type HistoryPageInfo,
    type TranscriptEntry,
} from "../engine/protocol.ts";
import { isOverrideSettingsPatch, type ModelTurnSettings } from "../engine/model-settings.ts";
import { isToolLoadingPatch } from "../config/tool-loading.ts";
import type { HostOverrideSettingsPatch, ToolSettingsListRequest, ToolSettingsResponse } from "./tool-settings-request.ts";
import type { SessionFactName } from "../store/session-facts.ts";
import type { SessionImportTool } from "../store/session-import-provenance.ts";
import type { RegisteredAgentSummary } from "./agent-registry.ts";
import type { ListedAgent } from "./agent-registry/select.ts";
import type { CustomizationCatalog } from "../customize/types.ts";
import type { SkillCommandCatalog } from "../skills/commands.ts";
import type { StopRefusalReason, StopWaitEvent, StopWaitTarget } from "./stop-when-idle.ts";
import type { BackgroundAgentsSnapshot } from "./background-agents.ts";
import type {
    ExtensionCommandDescriptor,
    ExtensionCommandResult,
} from "../extensions/commands.ts";
import { isApprovalMode } from "../sdk/permissions.ts";
import type { ScheduleOperation } from "../scheduler/types.ts";
import { parseHostCapabilities } from "./capabilities.ts";
import { copyCreateAgentUnattended, isCreateAgentUnattended, type CreateAgentUnattended } from "./unattended.ts";
import { isCreateAgentLimits, type CreateAgentLimits } from "./session-limits.ts";
import { parseArcRequest, type ArcRequest, type ArcResult, type ArcFailed } from "./arc-wire.ts";
import type { WorkIndexSnapshot } from "./work-index.ts";
import type { BackgroundCommandRequest, BackgroundCommandResult } from "./background-commands.ts";
import type {
    SessionSearchQuery,
    SessionSearchResults,
} from "../store/session-search.ts";
import { isStartupProfile, type StartupProfile } from "../startup-profile.ts";
import { MAX_SESSION_ROOTS } from "../store/session-roots.ts";
import type { HostRequester } from "./requester.ts";
import type { OutputSchema } from "./output-schema.ts";
import {
    isStorageAgeDays,
    isStorageCleanupArea,
    type StorageCleanupPreviewedResponse,
    type StorageCleanedResponse,
    type StorageFailedResponse,
    type StorageMeasuredResponse,
    type StorageRequest,
} from "./storage-protocol.ts";

export type {
    StorageArea,
    StorageCategoryMeasurement,
    StorageCleanupArea,
    StorageCleanupPreview,
    StorageCleanupResult,
    StorageLargestItem,
    StorageMeasurement,
} from "./storage-protocol.ts";

export type { HostRequester } from "./requester.ts";
export type { ExtensionCall, ExtensionPageRequest, ExtensionRequest } from "./extension-request-protocol.ts";

// Bump this only when the base wire contract changes. Additive operations use
// negotiated capabilities and keep the compatibility floor unchanged. Host
// identity includes `build_id`; a client must not attach across builds.
export const HOST_PROTOCOL_VERSION = 37;
export const HOST_MIN_COMPATIBLE_PROTOCOL_VERSION = 37;

export type HostRole = "host" | "worker";

// A missing role means "host": hosts that predate roles do not send the field.
export interface HostIdentity {
    readonly pid: number;
    readonly started_at: string;
    readonly protocol_version?: number;
    readonly minimum_compatible_protocol_version?: number;
    readonly build_id?: string;
    readonly role?: HostRole;
    readonly worker_id?: string;
    readonly worker_generation?: number;
    readonly worker_index?: number;
    readonly worker_count?: number;
    readonly workers_ready?: number;
    readonly capabilities?: readonly string[];
}

export interface HostIdentityRequest {
    readonly type: "host_identity";
    readonly include_approval_default?: boolean;
}

export type MessageSessionsOrigin =
    | { readonly type: "session"; readonly session_id: string }
    | { readonly type: "work" }
    | { readonly type: "new_chat" };

export interface MessageSessionsRequest {
    readonly type: "message_sessions";
    readonly request_id: string;
    readonly session_ids: readonly string[];
    readonly text: string;
    readonly origin: MessageSessionsOrigin;
}

export interface MessageSessionSuccess {
    readonly session_id: string;
    readonly outcome: "queued" | "not_open" | "not_found";
}

export interface MessageSessionFailure {
    readonly session_id: string;
    readonly outcome: "failed";
    readonly reason: "queue_full" | "blocked" | "unavailable";
    readonly detail: string;
}

export type MessageSessionResult = MessageSessionSuccess | MessageSessionFailure;

export interface MessageSessionsResultResponse {
    readonly type: "message_sessions_result";
    readonly request_id: string;
    readonly results: readonly MessageSessionResult[];
}

/**
 * The model catalog and the shortlist without a session to read them from.
 *
 * Both are host state: the catalog is fetched per runtime and the shortlist is
 * kept per workspace, and neither belongs to any one conversation. A client
 * with nothing attached still has to be able to show them.
 */
export interface ModelSettingsRequest {
    readonly type: "model_settings";
    /** Which workspace's shortlist to read. Defaults to the host's own. */
    readonly workspace?: string;
    /** A chat whose role chooses the context ceiling. Absent reads the global levers. */
    readonly sessionId?: string;
}

export interface ModelSettingsResponse {
    readonly type: "model_settings";
    readonly settings: ModelTurnSettings;
}

/**
 * Refresh one provider's model listing without a session attached.
 *
 * The catalog is host state, the same way `model_settings` is. Home still has
 * to be able to ask a provider again after its URL changed.
 */
export interface CatalogRefreshRequest {
    readonly type: "catalog_refresh";
    readonly provider: string;
    readonly workspace?: string;
}

export interface CatalogRefreshResponse {
    readonly type: "catalog_refresh";
    readonly settings: ModelTurnSettings;
}

/**
 * Change the global context levers without a session attached.
 *
 * The levers live in the host's config, not in any conversation, and
 * `update_model_settings` reaches them only through a running session. A
 * `null` patch drops every lever back to its shipped default. The answer is
 * the settings as `model_settings` reads them after the write.
 */
export interface OverrideSettingsUpdateRequest {
    readonly type: "override_settings_update";
    readonly patch: HostOverrideSettingsPatch | null;
    readonly workspace?: string;
    /** A chat whose role routes a contextLimit patch to its project key. */
    readonly sessionId?: string;
}

export interface OverrideSettingsUpdateResponse {
    readonly type: "override_settings_update";
    readonly settings: ModelTurnSettings;
}

export interface OverrideSettingsUpdateFailedResponse {
    readonly type: "override_settings_update_failed";
    readonly reason: "invalid" | "unavailable";
}

export interface ExtensionRequestResponse {
    readonly type: "extension_response";
    readonly value: JsonValue;
}

export interface ExtensionRequestFailedResponse {
    readonly type: "extension_request_failed";
    readonly message: string;
    readonly code?: ExtensionRequestErrorCode;
}

export interface CatalogRefreshFailedResponse {
    readonly type: "catalog_refresh_failed";
    readonly provider: string;
    /** One plain sentence saying why; absent from hosts that predate it. */
    readonly reason?: string;
}

/**
 * Asks the live host to refresh every provider catalog. Disk is not a second
 * owner while this host is answering: the host fetches, updates memory, and
 * writes the cache the next host will load.
 */
export interface RefreshCatalogsRequest {
    readonly type: "refresh_catalogs";
}

export interface CatalogRefreshOutcome {
    readonly provider: string;
    readonly models?: number;
    readonly failure?:
        | "authentication"
        | "unavailable"
        | "malformed_response"
        | "empty_response"
        | "missing_credential"
        | "persistence_failed"
        | "invalid";
    readonly keptModels?: number;
}

export interface RefreshCatalogsResultResponse {
    readonly type: "refresh_catalogs_result";
    readonly outcomes: readonly CatalogRefreshOutcome[];
}

export interface RefreshCatalogsFailedResponse {
    readonly type: "refresh_catalogs_failed";
    readonly reason: string;
}

export type WorkRowStatus = "idle" | "working" | "waiting" | "completed" | "other";

export interface WorkRowFacts {
    readonly name?: string;
    readonly workspace?: string;
    readonly status?: WorkRowStatus;
    readonly updated_at?: number;
    readonly live?: boolean;
    readonly chat?: boolean;
    readonly turn_started_at?: number;
    readonly waiting_started_at?: number;
    readonly last_tool?: { readonly name: string; readonly at: number };
    readonly branch?: string;
    readonly context?: { readonly used: number; readonly window?: number };
}

export interface BackgroundCommandsRequest {
    readonly type: "background_commands";
    readonly request_id: string;
    readonly request: BackgroundCommandRequest;
}

export interface BackgroundCommandsResponse {
    readonly type: "background_commands_result";
    readonly request_id: string;
    readonly result?: BackgroundCommandResult;
    readonly error?: string;
}

export interface GetWorkRowsRequest {
    readonly type: "get_work_rows";
    readonly session_ids: readonly string[];
}

export interface WorkRowsResponse {
    readonly type: "work_rows";
    readonly sessions: Readonly<Record<string, WorkRowFacts>>;
}

export interface ListAgentsRequest {
    readonly type: "list_agents";
    readonly query?: string;
    readonly include?: readonly SessionFactName[];
    readonly live?: boolean;
    /** Row order. Defaults to id, which is the historic shape. */
    readonly order?: "id" | "recent";
    /** Rows per page. Absent means every row, which is the historic shape. */
    readonly limit?: number;
    /** Opaque position from a previous response's `next_cursor`. */
    readonly cursor?: string;
}

export interface SearchSessionsRequest {
    readonly type: "search_sessions";
    readonly query: SessionSearchQuery;
}

/** The page server base URL. One shot, like model_settings. Routes are not here. */
export interface PageServerUrlRequest {
    readonly type: "page_server_url";
}

export interface PageServerUrlResponse {
    readonly type: "page_server_url";
    readonly url: string;
}

export interface PageServerUnavailableResponse {
    readonly type: "page_server_unavailable";
    readonly reason: string;
}

export interface ExtensionLoadFailuresRequest {
    readonly type: "extension_load_failures";
}

export interface ExtensionLoadFailure {
    // The manifest id, or the configured path when the manifest did not load.
    readonly extension_id: string;
    readonly message: string;
}

export interface ExtensionLoadFailuresResponse {
    readonly type: "extension_load_failures";
    readonly failures: readonly ExtensionLoadFailure[];
}

/**
 * The agents a new session would offer, read without starting one.
 *
 * A folder reads that folder's own agents beside the home's and the extensions'.
 * Without a folder the session is a chat, which has no repo agents.
 */
export interface NewSessionAgentsRequest {
    readonly type: "new_session_agents";
    /** Absolute path of the folder the session would open in. Absent for a chat. */
    readonly workspace?: string;
}

export interface NewSessionAgentsResponse {
    readonly type: "new_session_agents";
    /** The agent a new session there starts on. */
    readonly starts_on: string;
    readonly agents: readonly ListedAgent[];
    readonly notices: readonly string[];
}

/**
 * What a new session would load, read without starting one: the skills it lists,
 * the agents it offers, and every customization source behind them.
 *
 * A folder adds that folder's own skills, agents and instruction files to the home's
 * and the extensions'. Without a folder the session is a chat, which has only the latter.
 */
export interface FolderCustomizationsRequest {
    readonly type: "folder_customizations";
    /** Absolute path of the folder the session would open in. Absent for a chat. */
    readonly workspace?: string;
}

export interface FolderCustomizationsResponse {
    readonly type: "folder_customizations";
    /** What `list_skills` answers, with no agent selected. */
    readonly skills: SkillCommandCatalog;
    readonly agents: {
        /** The agent a new session there starts on. */
        readonly starts_on: string;
        readonly agents: readonly ListedAgent[];
        readonly notices: readonly string[];
    };
    /** What `list_customization_sources` answers. */
    readonly sources: CustomizationCatalog;
}

export interface CheckpointStoresRequest {
    readonly type: "checkpoint_stores";
    readonly destination: string;
}

export interface CheckpointStoresFinishedResponse {
    readonly type: "checkpoint_stores_finished";
    readonly taken_at: string;
    readonly databases: readonly string[];
}

export interface CheckpointStoresFailedResponse {
    readonly type: "checkpoint_stores_failed";
    readonly reason: string;
}

export interface SearchSessionsResponse {
    readonly type: "session_search_results";
    readonly results: SessionSearchResults;
}

/** The host is running without a session directory to scan. */
export interface SearchSessionsUnavailableResponse {
    readonly type: "session_search_unavailable";
}

export interface ScheduleOperationRequest {
    readonly type: "schedule_operation";
    readonly operation: ScheduleOperation;
}

export interface ScheduleOperationResponse {
    readonly type: "schedule_result";
    readonly result: Record<string, unknown>;
}

export interface ScheduleOperationFailedResponse {
    readonly type: "schedule_failed";
    readonly reason: string;
}

export interface ShutdownIfIdleRequest {
    readonly type: "shutdown_if_idle";
    readonly pid: number;
    readonly started_at: string;
    readonly requester_protocol_version: number;
    readonly requester?: HostRequester;
}

export interface ShutdownForReplacementRequest {
    readonly type: "shutdown_for_replacement";
    readonly pid: number;
    readonly started_at: string;
    readonly requester_protocol_version: number;
    readonly requester?: HostRequester;
}

export interface RestartRecordsRequest {
    readonly type: "restart_records";
}

export interface RestartRecordDismissRequest {
    readonly type: "restart_record_dismiss";
    readonly session_id: string | null;
}

export interface StopHostRequest {
    readonly type: "stop_host";
    readonly pid: number;
    readonly started_at: string;
    // Set for an update: the host moves to this build once it is idle.
    readonly target_build_id?: string;
    readonly update?: boolean;
    // Cuts the waited sessions as soon as the wait opens.
    readonly force?: boolean;
    readonly requester?: HostRequester;
}

// Halts every session the open stop wait names. Replies with the cut list, or refuses when no wait is open.
export interface CutStopWaitRequest {
    readonly type: "cut_stop_wait";
    readonly requester?: HostRequester;
}

// Held open: the host answers open_items_receiving, then writes open_item_requested frames.
export interface ReceiveOpenItemsRequest {
    readonly type: "receive_open_items";
}

export interface AnswerOpenItemRequest {
    readonly type: "answer_open_item";
    readonly request_id: string;
    readonly outcome: OpenItemAnswer;
}

export interface OpenItemRequest {
    readonly type: "open_item";
    readonly target: OpenTarget;
}

export interface AskStopWaitWrapUpRequest {
    readonly type: "ask_stop_wait_wrap_up";
    readonly notes?: string;
    readonly requester?: HostRequester;
}

export interface CreateAgentRequest {
    readonly type: "create_agent";
    // Omitted for a chat: the host creates the session's own folder and works in it.
    readonly workspace?: string;
    readonly approval_mode?: string;
    readonly lifetime?: "ephemeral" | "durable";
    readonly startup_profile?: StartupProfile;
    // Window sessions only. Fixed for the life of the session; false is the same as omitted.
    readonly notes_offer?: boolean;
    // Absolute directories the session may write to beyond its workspace. Fixed for the life of the session.
    readonly write_roots?: readonly string[];
    // Absolute directories the session may read as if they were inside its workspace. Fixed for the life of the session.
    readonly read_roots?: readonly string[];
    // Library agent name, selected before model and effort.
    readonly agent?: string;
    // Library name or provider/model, applied after the agent's default pair.
    readonly model?: string;
    readonly effort?: string;
    // Set for a session with nobody to answer its questions. Fixed for the life of the session.
    readonly unattended?: CreateAgentUnattended;
    // Work limits for the session and its subagents. Fixed for the life of the session.
    readonly limits?: CreateAgentLimits;
}

export interface StartProjectCoordinatorRequest {
    readonly type: "start_project_coordinator";
    readonly project_id: string;
}

export interface ResumeAgentRequest {
    readonly type: "resume_agent";
    readonly session_path: string;
}

export interface LocateAgentRequest {
    readonly type: "locate_agent";
    readonly agent_id: string;
}

export interface BranchAgentRequest {
    readonly type: "branch_agent";
    readonly source_agent_id: string;
    readonly position: "before" | "at";
    readonly entry_id?: string;
    readonly approval_mode?: string;
    readonly lifetime?: "ephemeral" | "durable";
    readonly initial_messages?: readonly {
        readonly role: "user";
        readonly content: readonly { readonly type: "text"; readonly text: string }[];
        readonly internal?: boolean;
        readonly compactionBarrier?: boolean;
    }[];
    readonly hide_inherited_messages?: boolean;
}

export interface CommitAgentBranchRequest {
    readonly type: "commit_agent_branch";
    readonly agent_id: string;
}

export interface SyncAgentContextRequest {
    readonly type: "sync_agent_context";
    readonly agent_id: string;
}

export interface AgentContextSyncedResponse {
    readonly type: "agent_context_synced";
    readonly outcome:
        | "synced"
        | "unchanged"
        | "busy"
        | "stale_cursor"
        | "not_found"
        | "failed";
    readonly turns: number;
}

export interface TrashSessionRequest {
    readonly type: "trash_session";
    readonly target_agent_id: string;
    /**
     * Stops the session and its live descendants first when set. Without it, a
     * session that is still working is refused with `busy`.
     */
    readonly force?: true;
}

/**
 * End one live agent instance, addressed by id.
 *
 * Distinct from the engine's `abort` command, which cancels the active turn and
 * leaves the agent running. Close is terminal for the live instance: admission
 * shuts first, buffered work is discarded rather than drained, and the durable
 * session stays on disk for a later explicit resume.
 */
export interface CloseAgentRequest {
    readonly type: "close_agent";
    readonly target_agent_id: string;
}

/**
 * The close reached its terminal state.
 *
 * This is a quiescence boundary: once it is sent, that agent's loop cannot
 * issue another provider call. An already-closed target is acknowledged rather
 * than rejected, which is what makes repeating the request safe.
 */
export interface AgentClosedResponse {
    readonly type: "agent_closed";
    readonly agent_id: string;
    /**
     * Whether the durable transcript survived the close. An ephemeral agent's
     * session is deleted with it, so a client that offers `vera resume` on the
     * strength of the acknowledgement alone would be naming a dead id.
     */
    readonly session_retained: boolean;
}

export interface AgentCloseRejectedResponse {
    readonly type: "agent_close_rejected";
    readonly agent_id: string;
    /** `busy`: the conversation is being moved to the trash, alone or inside a tree. Nothing was closed. */
    readonly reason: "not_found" | "not_owned" | "failed" | "busy";
}

/**
 * Block a session and every session it started. The host aborts the turns,
 * writes one block file per session, then aborts again. `session_ids` are the
 * ones the user confirmed; the host adds any started since then.
 */
export interface BlockSessionRequest {
    readonly type: "block_session";
    readonly target_agent_id: string;
    readonly session_ids: readonly string[];
    readonly reason: string | null;
}

export interface SessionBlockedResponse {
    readonly type: "session_blocked";
    readonly agent_id: string;
    readonly session_ids: readonly string[];
}

export interface SessionBlockRejectedResponse {
    readonly type: "session_block_rejected";
    readonly agent_id: string;
    readonly reason: "not_found" | "failed";
}

export interface UnblockSessionRequest {
    readonly type: "unblock_session";
    readonly target_agent_id: string;
    readonly session_ids: readonly string[];
}

/** `session_ids` are the blocks removed by this request. `unconfirmed_session_ids` are removed blocks whose live worker did not acknowledge the release; that worker may still be halted. */
export interface SessionUnblockedResponse {
    readonly type: "session_unblocked";
    readonly agent_id: string;
    readonly session_ids: readonly string[];
    readonly unconfirmed_session_ids?: readonly string[];
}

export interface SessionUnblockRejectedResponse {
    readonly type: "session_unblock_rejected";
    readonly agent_id: string;
    readonly reason: "not_found" | "failed";
}

export interface SetSessionArchivedRequest {
    readonly type: "set_session_archived";
    readonly target_agent_id: string;
    readonly archived: boolean;
}

export interface RenameSessionRequest {
    readonly type: "rename_session";
    readonly target_agent_id: string;
    readonly name: string | null;
}

// Moves the session to another working folder; a chat's files go with it.
export interface MoveSessionRequest {
    readonly type: "move_session";
    readonly session_id: string;
    readonly workspace: string;
}

export interface ImportSessionRequest {
    readonly type: "import_session";
    readonly path: string;
}

// Without a workspace, sessions from every folder are listed.
export interface ListImportableSessionsRequest {
    readonly type: "list_importable_sessions";
    readonly workspace?: string;
}

export interface HostIdentityResponse {
    readonly type: "host_identity";
    readonly pid: number;
    readonly started_at: string;
    readonly protocol_version: typeof HOST_PROTOCOL_VERSION;
    readonly minimum_compatible_protocol_version:
        typeof HOST_MIN_COMPATIBLE_PROTOCOL_VERSION;
    readonly build_id: string;
    /** What this build can answer; additive, and absent on older hosts. */
    readonly capabilities?: readonly string[];
    readonly role?: HostRole;
    readonly worker_id?: string;
    readonly worker_generation?: number;
    readonly worker_index?: number;
    readonly worker_count?: number;
    readonly workers_ready?: number;
    readonly approval_default?: string;
}

export interface AgentLocationResponse {
    readonly type: "agent_location";
    readonly socket_path: string;
    readonly worker_id: string;
    readonly worker_generation: number;
    readonly build_id: string;
}

export type AgentLocationFailureReason =
    | "not_found"
    | "starting"
    | "worker_unavailable";

export interface AgentLocationFailedResponse {
    readonly type: "agent_location_failed";
    readonly reason: AgentLocationFailureReason;
    readonly message: string;
}

export interface AgentLocationChangedResponse {
    readonly type: "agent_location_changed";
    readonly socket_path: string;
}

export interface AttachRequest {
    readonly client_tools?: readonly RegisteredToolDefinition[];
    readonly type: "attach";
    readonly agent_id: string;
    /** Interactive attachments participate in the host's stop-if-last rule. */
    readonly attachment_kind?: "interactive";
    /** Stable across every attachment and reconnect owned by one UI process. */
    readonly client_id?: string;
    readonly requested_capabilities?: readonly string[];
    readonly after_seq?: number;
}

export interface DetachRequest {
    readonly type: "detach";
}

export type AttachmentReleasePolicy =
    | "keep_running"
    | "stop_if_last"
    | "force_stop";

export interface ReleaseAttachmentRequest {
    readonly type: "release_attachment";
    readonly policy: AttachmentReleasePolicy;
}

export interface ListExtensionCommandsRequest {
    readonly type: "list_extension_commands";
    readonly request_id: string;
}

export interface ReadBackgroundCommandCountRequest {
    readonly type: "read_background_command_count";
    readonly request_id: string;
}

export interface RunExtensionCommandRequest {
    readonly type: "run_extension_command";
    readonly request_id: string;
    readonly command: string;
    readonly arguments_text: string;
}

export const OVERVIEW_SOURCE_LIMIT_MAX = 1_000;
export const OVERVIEW_EDIT_LIMIT_MAX = 1_000;
export const OVERVIEW_RESPONSE_MAX_BYTES = 1_024 * 1_024;

export interface SessionOverviewRequest {
    readonly type: "session_overview";
    readonly request_id: string;
    readonly source_offset: number;
    readonly source_limit: number;
    readonly edit_limit: number;
}

export interface SessionOverviewResponse {
    readonly type: "session_overview";
    readonly request_id: string;
    readonly sources: readonly AttachmentRef[];
    readonly source_total: number;
    readonly edited_paths: readonly string[];
    readonly edited_path_total: number;
}

export interface SessionOverviewFailedResponse {
    readonly type: "session_overview_failed";
    readonly request_id: string;
    readonly reason: "busy" | "unavailable";
}

export interface HistoryPageRequest {
    readonly type: "history_page";
    readonly request_id: string;
    /** Exclusive: return entries before this entry id. */
    readonly before: string;
}

export interface HistoryPageResponse {
    readonly type: "history_page";
    readonly request_id: string;
    readonly before: string;
    readonly entries: readonly TranscriptEntry[];
    readonly page: HistoryPageInfo;
}

export interface HistoryPageFailedResponse {
    readonly type: "history_page_failed";
    readonly request_id: string;
    readonly reason:
        | "cursor_not_found"
        | "page_too_large"
        | "busy"
        | "unavailable";
}

export interface BackgroundCommandCountResponse {
    readonly type: "background_command_count";
    readonly request_id: string;
    /** Absent when the host has no entry for the attached agent. */
    readonly count?: number;
}

export interface ExtensionCommandListResponse {
    readonly type: "extension_command_list";
    readonly request_id: string;
    readonly commands: readonly ExtensionCommandDescriptor[];
}

export interface ExtensionCommandResultResponse {
    readonly type: "extension_command_result";
    readonly request_id: string;
    readonly result: ExtensionCommandResult;
}

export interface ExtensionCommandFailedResponse {
    readonly type: "extension_command_failed";
    readonly request_id: string;
    readonly failure: {
        readonly source: string;
        readonly reason:
            | "unavailable"
            | "handler_failed"
            | "timeout"
            | "cancelled"
            | "invalid_result";
        readonly message?: string;
    };
}

export type ExtensionCommandHostResponse =
    | ExtensionCommandListResponse
    | ExtensionCommandResultResponse
    | ExtensionCommandFailedResponse;

export interface AttachedResponse {
    readonly type: "attached";
    readonly agent_id: string;
    readonly workspace: string;
    /** The session's scratch directory, so clients can tell working notes from user files. */
    readonly scratch_directory?: string;
    /** Present when this attachment can only replay a terminal failure. */
    readonly failed?: true;
    /**
     * The background-agent facts as of the attach, so a client has a correct
     * count to draw before anything changes rather than after the first change.
     */
    readonly background_agents: BackgroundAgentsSnapshot;
    readonly capabilities: readonly string[];
    /** Sent when the attachment negotiated `agent.session-path.v1`. The session's ID. */
    readonly session_id?: string;
    /** Sent with `session_id` for a durable session: the absolute session file. Absent for an ephemeral session. */
    readonly session_path?: string;
}

/**
 * Sent whenever the attached client's view of background work changes.
 *
 * Unsolicited and unsequenced: it is a host fact about other sessions, not an
 * engine update about this one, so it stays out of the agent update sequence.
 */
export interface BackgroundAgentsResponse {
    readonly type: "background_agents";
    readonly running: number;
    readonly children: readonly string[];
    readonly has_parent: boolean;
}

/**
 * Sent whenever the work this host is holding changes, to clients that asked
 * for it. Unsolicited and unsequenced for the same reason as
 * `background_agents`: it is a fact about every session, not an engine update
 * about the attached one, so it stays out of the agent update sequence.
 */
export interface WorkIndexResponse {
    readonly type: "work_index";
    readonly index: WorkIndexSnapshot;
}

/**
 * Sent after `attached` and whenever the attached session's title changes, to
 * clients that asked for it. `title` is absent while the session has none.
 */
export interface SessionTitleResponse {
    readonly type: "session_title";
    readonly agent_id: string;
    readonly title?: string;
}

/**
 * Sent to an attached client that asked for `session.show-window.v1` or
 * `session.show-terminal.v1` when something asks it to open a screen. `target` is
 * an id from the show target list. Sent once and not replayed on a later attach.
 */
export interface SessionShowResponse {
    readonly type: "session_show";
    readonly agent_id: string;
    readonly target: string;
}

/**
 * Sent to an attached client that asked for `projects.sessions.v1` when a project
 * gains a session, so the desktop can open a thread the coordinator started
 * instead of waiting for its session poll. Carries the thread's title because
 * the session row that names it arrives with a later poll. Unsolicited and
 * unsequenced like `background_agents`: it is a project fact, not an engine
 * update about the attached session. Sent once and not replayed on a later
 * attach.
 */
export interface ProjectSessionAddedResponse {
    readonly type: "project_session_added";
    readonly project_id: string;
    readonly session_id: string;
    readonly title: string;
}

/**
 * Sent to an attached client that asked for `projects.changes.v1` when a project's
 * title or description changes, so an edit a coordinator makes through its tools
 * shows without a reload. Unsolicited and unsequenced like `project_session_added`.
 * Sent once and not replayed on a later attach.
 */
export interface ProjectChangedResponse {
    readonly type: "project_changed";
    readonly project_id: string;
    readonly change: "title" | "description";
}

export type AttachFailureReason = "not_found" | "unavailable" | "history_paging_required";

export interface AttachFailedResponse {
    readonly type: "attach_failed";
    readonly agent_id: string;
    /** `history_paging_required`: the attach did not request history paging, and attach is pages only. */
    readonly reason: AttachFailureReason;
    readonly unavailable_reason?: "provider_unavailable";
    readonly provider?: string;
}

export interface DetachedResponse {
    readonly type: "detached";
}

export interface AttachmentReleasedResponse {
    readonly type: "attachment_released";
    readonly agent_id: string;
    readonly outcome: "detached" | "stopped";
    readonly remaining_interactive_clients: number;
    readonly session_retained?: boolean;
}

export interface AttachmentReleaseRejectedResponse {
    readonly type: "attachment_release_rejected";
    readonly agent_id: string;
    /** `busy`: the stop was refused because the conversation is being moved to the trash. */
    readonly reason: "not_found" | "not_owned" | "failed" | "busy";
}

export interface AgentListResponse {
    readonly type: "agent_list";
    readonly agents: readonly RegisteredAgentSummary[];
    /** Absent once the listing is exhausted. */
    readonly next_cursor?: string;
    /** Rows in the whole listing, not in this page. */
    readonly total?: number;
    readonly unavailable_workers?: readonly string[];
    readonly unavailable_worker_reasons?: readonly { readonly id: string; readonly reason: string }[];
}

export interface AgentReadyResponse {
    readonly type: "agent_ready";
    readonly agent_id: string;
    readonly workspace: string;
    readonly socket_path?: string;
    readonly worker_id?: string;
    readonly worker_generation?: number;
}

export interface AgentStartFailedResponse {
    readonly type: "agent_start_failed";
    readonly operation: "create" | "resume";
    /**
     * Present only when the failure was phrased for the person running Vera.
     * Internal error text stays inside the host, which is why this is a separate
     * field rather than the message of whatever was thrown.
     */
    readonly reason?: string;
    readonly reason_code?: "provider_unavailable";
    readonly provider?: string;
}

export interface AgentBranchedResponse {
    readonly type: "agent_branched";
    readonly agent_id: string;
    readonly workspace: string;
    readonly requires_commit?: true;
    readonly prompt?: {
        readonly role: "user";
        readonly content: readonly (
            | { readonly type: "text"; readonly text: string }
            | {
                readonly type: "image_attachment";
                readonly attachmentId: string;
            }
        )[];
    };
}

export interface AgentBranchCommittedResponse {
    readonly type: "agent_branch_committed";
    readonly agent_id: string;
}

export interface AgentBranchFailedResponse {
    readonly type: "agent_branch_failed";
    readonly reason?: "unsupported_options" | "source_unavailable" | "failed";
}

export interface SessionTrashedResponse {
    readonly type: "session_trashed";
    readonly agent_id: string;
}

export interface SessionTrashRejectedResponse {
    readonly type: "session_trash_rejected";
    readonly agent_id: string;
    readonly reason: "busy" | "not_found" | "failed";
}

export interface SessionArchivedResponse {
    readonly type: "session_archived";
    readonly agent_id: string;
    readonly archived: boolean;
}

export interface SessionArchiveRejectedResponse {
    readonly type: "session_archive_rejected";
    readonly agent_id: string;
    readonly reason: "not_found" | "failed";
}

export interface SessionRenamedResponse {
    readonly type: "session_renamed";
    readonly agent_id: string;
    readonly name: string | null;
}

export interface SessionRenameRejectedResponse {
    readonly type: "session_rename_rejected";
    readonly agent_id: string;
    readonly reason: "invalid" | "busy" | "not_found" | "failed";
}

export interface SessionMovedResponse {
    readonly type: "session_moved";
    readonly session_id: string;
    readonly workspace: string;
}

export type SessionMoveRejectedReason =
    | "invalid"
    | "busy"
    | "not_found"
    | "collision"
    | "failed";

export interface SessionMoveRejectedResponse {
    readonly type: "session_move_rejected";
    readonly session_id: string;
    readonly reason: SessionMoveRejectedReason;
}

export interface SessionImportedResponse {
    readonly type: "session_imported";
    readonly agent_id: string;
    readonly session_path: string;
    readonly existing: boolean;
}

export type SessionImportRejection =
    | "unreadable"
    | "unrecognized"
    | "empty"
    | "failed";

export interface SessionImportRejectedResponse {
    readonly type: "session_import_rejected";
    readonly reason: SessionImportRejection;
}

export interface ImportableSessionEntry {
    readonly tool: SessionImportTool;
    readonly path: string;
    readonly source_session_id: string;
    readonly workspace: string;
    readonly updated_at: string;
    readonly started_at?: string;
    readonly title?: string;
    readonly first_message?: string;
    // The newest Vera session imported from the same source session.
    readonly imported_session_id?: string;
}

export interface ImportableSessionsResponse {
    readonly type: "importable_sessions";
    readonly sessions: readonly ImportableSessionEntry[];
    readonly truncated: boolean;
}

export interface ShutdownIfIdleAcceptedResponse {
    readonly type: "shutdown_if_idle_accepted";
    readonly pid: number;
    readonly started_at: string;
}

export interface ShutdownIfIdleRefusedResponse {
    readonly type: "shutdown_if_idle_refused";
    readonly reason: "busy" | "identity_mismatch" | "requester_not_newer";
}

export type ShutdownIfIdleResponse =
    | ShutdownIfIdleAcceptedResponse
    | ShutdownIfIdleRefusedResponse;

export interface ShutdownForReplacementAcceptedResponse {
    readonly type: "shutdown_for_replacement_accepted";
    readonly pid: number;
    readonly started_at: string;
}

export interface ShutdownForReplacementRefusedResponse {
    readonly type: "shutdown_for_replacement_refused";
    readonly reason: "busy" | "identity_mismatch" | "requester_not_newer";
}

export type ShutdownForReplacementResponse =
    | ShutdownForReplacementAcceptedResponse
    | ShutdownForReplacementRefusedResponse;

// Streamed on one connection: waiting lines whenever the wait set changes, then stopped.
export interface StopHostWaitingResponse {
    readonly type: "stop_host_waiting";
    readonly waiting_on: readonly StopWaitTarget[];
}

export interface StopHostStoppedResponse {
    readonly type: "stop_host_stopped";
    readonly pid: number;
    readonly started_at: string;
}

export interface StopHostRefusedResponse {
    readonly type: "stop_host_refused";
    readonly reason: StopRefusalReason;
    readonly message: string;
}

export interface CutStopWaitDoneResponse {
    readonly type: "cut_stop_wait_done";
    readonly cut: readonly string[];
    readonly failed: readonly { readonly session_id: string; readonly message: string }[];
}

export interface CutStopWaitRefusedResponse {
    readonly type: "cut_stop_wait_refused";
    readonly reason: "no_wait";
    readonly message: string;
}

export type CutStopWaitResponse = CutStopWaitDoneResponse | CutStopWaitRefusedResponse;

export interface OpenItemsReceivingResponse {
    readonly type: "open_items_receiving";
}

export interface OpenItemRequestedResponse {
    readonly type: "open_item_requested";
    readonly request_id: string;
    readonly target: OpenTarget;
}

export interface OpenItemAnsweredResponse {
    readonly type: "open_item_answered";
    readonly accepted: boolean;
}

export interface OpenItemResultResponse {
    readonly type: "open_item_result";
    readonly outcome: OpenItemOutcome;
}

export interface AskStopWaitWrapUpDoneResponse {
    readonly type: "ask_stop_wait_wrap_up_done";
    readonly offered: readonly string[];
}

export interface AskStopWaitWrapUpRefusedResponse {
    readonly type: "ask_stop_wait_wrap_up_refused";
    readonly reason: "no_wait";
    readonly message: string;
}

export type AskStopWaitWrapUpResponse = AskStopWaitWrapUpDoneResponse | AskStopWaitWrapUpRefusedResponse;

// The host kept running: the move to the target build could not start.
export interface StopHostAbandonedResponse {
    readonly type: "stop_host_abandoned";
    readonly message: string;
}

export type StopHostResponse =
    | StopHostWaitingResponse
    | StopHostStoppedResponse
    | StopHostRefusedResponse
    | StopHostAbandonedResponse;

// Pushed to every attached client that negotiated host.stop-wait.v1, and sent
// once on attach while a wait is open. waiting_on lists the sessions the wait holds.
export interface HostStopWaitResponse {
    readonly type: "host_stop_wait";
    readonly kind: "stop" | "update";
    readonly target_build_id?: string;
    readonly soft_update?: true;
    readonly waiting_on: readonly StopWaitTarget[];
}

export interface HostStopWaitClearedResponse {
    readonly type: "host_stop_wait_cleared";
    readonly reason: "abandoned" | "stopped";
    readonly message?: string;
}

// Sent just before the host closes for an update, so clients can reconnect to build_id.
export interface HostRestartingResponse {
    readonly type: "host_restarting";
    readonly build_id: string;
}

// Sent by a session worker whose host died. The attachment stays open and turns keep running.
export interface HostLostResponse {
    readonly type: "host_lost";
}

// Sent once a new host has taken the worker over.
export interface HostRestoredResponse {
    readonly type: "host_restored";
}

export type HostStopWaitEvent =
    | HostStopWaitResponse
    | HostStopWaitClearedResponse
    | HostRestartingResponse
    | HostLostResponse
    | HostRestoredResponse;

export interface RestartRecordWire {
    readonly session_id: string;
    readonly cause: "stop" | "update" | "crash";
    readonly target_build_id?: string;
    readonly at: string;
}

export interface RestartRecordsListResponse {
    readonly type: "restart_records_list";
    readonly records: readonly RestartRecordWire[];
}

export interface RestartRecordDismissedResponse {
    readonly type: "restart_record_dismissed";
    readonly session_id: string | null;
    readonly removed: number;
}

// The records file could not be rewritten, so nothing was removed.
export interface RestartRecordDismissFailedResponse {
    readonly type: "restart_record_dismiss_failed";
    readonly session_id: string | null;
}

export interface ProtocolErrorResponse {
    readonly type: "protocol_error";
    readonly reason: "unsupported_or_invalid_command" | "frame_too_large";
}

export interface ModelOperationRequest extends ModelOperation {
    readonly type: "model_operation";
    readonly workspace?: string;
}
export interface ModelOperationProgressResponse {
    readonly type: "model_operation_result";
    readonly result: ModelOperationResult;
}
export interface ModelOperationStepResponse {
    readonly type: "model_operation_step";
    readonly step: ModelOperationStep;
}
export interface ModelOperationCompleteResponse {
    readonly type: "model_operation_complete";
    readonly settings?: ModelTurnSettings;
    readonly error?: string;
    /** The change landed but a follow-up read did not; the saved state stands. */
    readonly warning?: string;
}

export interface ProviderListRequest { readonly type: "provider_list"; readonly request_id: string; }
export interface ProviderListResult { readonly type: "provider_list_result"; readonly request_id: string; readonly providers: readonly ProviderSignInStatus[]; readonly needs_setup: boolean; }
export interface ProviderDirectoryRequest { readonly type: "provider_directory"; readonly request_id: string; readonly query: string; }
export interface ProviderDirectoryResult {
    readonly type: "provider_directory_result";
    readonly request_id: string;
    readonly matches: readonly DirectoryMatch[];
    readonly total: number;
}
export interface ProviderSaveRequest {
    readonly type: "provider_save";
    readonly request_id: string;
    readonly provider: string;
    readonly key: string;
    readonly credential: "api_key" | "none";
    readonly reuse_existing?: boolean;
    readonly endpoint: string;
    readonly protocol: ProviderDeclarationProtocol;
    readonly custom: boolean;
    readonly editing?: string;
    readonly replaces?: string;
    readonly shipped?: boolean;
    readonly restore?: boolean;
    readonly label?: string;
    readonly model_source?: string;
    readonly api_key_env?: string;
}
export interface ProviderSaveResult { readonly type: "provider_save_result"; readonly request_id: string; readonly provider: ProviderSignInStatus; }
export interface ProviderSelectModelRequest { readonly type: "provider_select_model"; readonly request_id: string; readonly provider: string; readonly model: string; }
export interface ProviderSelectModelResult { readonly type: "provider_select_model_result"; readonly request_id: string; }
export interface ProviderSignInRequest { readonly type: "provider_sign_in"; readonly request_id: string; readonly provider: string; }
export interface ProviderSignInCancelRequest { readonly type: "provider_sign_in_cancel"; readonly request_id: string; readonly provider: string; }
export interface ProviderSignInUrl { readonly type: "provider_sign_in_url"; readonly request_id: string; readonly url: string; readonly code?: string; }
export interface ProviderSignInResult { readonly type: "provider_sign_in_result"; readonly request_id: string; readonly provider: ProviderSignInStatus; }
export interface ProviderSignInCancelled { readonly type: "provider_sign_in_cancelled"; readonly request_id: string; }
export interface ProviderRequestFailed { readonly type: "provider_request_failed"; readonly request_id: string; readonly reason: string; }

export interface ProviderForgetRequest { readonly type: "provider_forget"; readonly provider: string; readonly workspace?: string; }
export interface ProviderSetEnabledRequest { readonly type: "provider_set_enabled"; readonly provider: string; readonly enabled: boolean; readonly workspace?: string; }

export type HostRequest =
    | ArcRequest
    | ContextReportRequest
    | MessageSessionsRequest
    | ProviderListRequest
    | ProviderDirectoryRequest
    | ProviderSaveRequest
    | ProviderSelectModelRequest
    | ProviderSignInRequest
    | ProviderSignInCancelRequest
    | ProviderForgetRequest
    | ProviderSetEnabledRequest
    | ModelOperationRequest
    | HostIdentityRequest
    | ModelSettingsRequest
    | CatalogRefreshRequest
    | OverrideSettingsUpdateRequest
    | ExtensionRequest
    | ExtensionPageRequest
    | ExtensionCall
    | RefreshCatalogsRequest
    | ListAgentsRequest
    | GetWorkRowsRequest
    | BackgroundCommandsRequest
    | ListExtensionCommandsRequest
    | SearchSessionsRequest
    | ScheduleOperationRequest
    | ShutdownIfIdleRequest
    | ShutdownForReplacementRequest
    | StopHostRequest
    | RestartRecordsRequest
    | RestartRecordDismissRequest
    | CreateAgentRequest
    | StartProjectCoordinatorRequest
    | ResumeAgentRequest
    | BranchAgentRequest
    | CommitAgentBranchRequest
    | SyncAgentContextRequest
    | TrashSessionRequest
    | CloseAgentRequest
    | BlockSessionRequest
    | UnblockSessionRequest
    | CutStopWaitRequest
    | ReceiveOpenItemsRequest
    | AnswerOpenItemRequest
    | OpenItemRequest
    | AskStopWaitWrapUpRequest
    | RenameSessionRequest
    | SetSessionArchivedRequest
    | MoveSessionRequest
    | ImportSessionRequest
    | ListImportableSessionsRequest
    | PageServerUrlRequest
    | ExtensionLoadFailuresRequest
    | NewSessionAgentsRequest
    | FolderCustomizationsRequest
    | ToolSettingsListRequest
    | CheckpointStoresRequest
    | LocateAgentRequest
    | StorageRequest
    | AttachRequest;
/** The host checks the turn's final text against the schema; the engine never sees it. */
export interface HostPromptCommand extends PromptCommand {
    readonly outputSchema?: OutputSchema;
}

export type AttachedClientMessage =
    | ClientToolReply
    | HostPromptCommand
    | ClientCommand
    | DetachRequest
    | ReleaseAttachmentRequest
    | ListExtensionCommandsRequest
    | RunExtensionCommandRequest
    | ReadBackgroundCommandCountRequest
    | SessionOverviewRequest
    | HistoryPageRequest;
export type HostResponse =
    | ArcResult
    | ArcFailed
    | ContextReportResponse
    | MessageSessionsResultResponse
    | ProviderListResult
    | ProviderDirectoryResult
    | ProviderSaveResult
    | ProviderSelectModelResult
    | ProviderSignInUrl
    | ProviderSignInResult
    | ProviderSignInCancelled
    | ProviderRequestFailed
    | HostStopWaitEvent
    | ModelOperationProgressResponse
    | ModelOperationStepResponse
    | ModelOperationCompleteResponse
    | HostIdentityResponse
    | AgentLocationResponse
    | AgentLocationFailedResponse
    | AgentLocationChangedResponse
    | ModelSettingsResponse
    | CatalogRefreshResponse
    | CatalogRefreshFailedResponse
    | OverrideSettingsUpdateResponse
    | OverrideSettingsUpdateFailedResponse
    | ExtensionRequestResponse
    | ExtensionRequestFailedResponse
    | RefreshCatalogsResultResponse
    | RefreshCatalogsFailedResponse
    | AgentListResponse
    | WorkRowsResponse
    | BackgroundCommandsResponse
    | SearchSessionsResponse
    | SearchSessionsUnavailableResponse
    | ScheduleOperationResponse
    | ScheduleOperationFailedResponse
    | AgentReadyResponse
    | AgentStartFailedResponse
    | AgentBranchedResponse
    | AgentBranchCommittedResponse
    | AgentBranchFailedResponse
    | AgentContextSyncedResponse
    | SessionTrashedResponse
    | SessionTrashRejectedResponse
    | AgentClosedResponse
    | AgentCloseRejectedResponse
    | SessionBlockedResponse
    | SessionBlockRejectedResponse
    | SessionUnblockedResponse
    | SessionUnblockRejectedResponse
    | SessionRenamedResponse
    | SessionArchivedResponse
    | SessionArchiveRejectedResponse
    | SessionRenameRejectedResponse
    | SessionMovedResponse
    | SessionMoveRejectedResponse
    | SessionImportedResponse
    | SessionImportRejectedResponse
    | ImportableSessionsResponse
    | ShutdownIfIdleResponse
    | ShutdownForReplacementResponse
    | StopHostResponse
    | RestartRecordsListResponse
    | RestartRecordDismissedResponse
    | RestartRecordDismissFailedResponse
    | CutStopWaitResponse
    | OpenItemsReceivingResponse
    | OpenItemRequestedResponse
    | OpenItemAnsweredResponse
    | OpenItemResultResponse
    | AttachedResponse
    | BackgroundAgentsResponse
    | WorkIndexResponse
    | SessionTitleResponse
    | ClientToolCall
    | SessionShowResponse
    | ProjectSessionAddedResponse
    | AttachFailedResponse
    | DetachedResponse
    | AttachmentReleasedResponse
    | AttachmentReleaseRejectedResponse
    | HistoryPageResponse
    | HistoryPageFailedResponse
    | SessionOverviewResponse
    | SessionOverviewFailedResponse
    | BackgroundCommandCountResponse
    | ExtensionCommandHostResponse
    | PageServerUrlResponse
    | PageServerUnavailableResponse
    | ExtensionLoadFailuresResponse
    | NewSessionAgentsResponse
    | FolderCustomizationsResponse
    | ToolSettingsResponse
    | CheckpointStoresFinishedResponse
    | CheckpointStoresFailedResponse
    | StorageMeasuredResponse
    | StorageCleanupPreviewedResponse
    | StorageCleanedResponse
    | StorageFailedResponse
    | ProtocolErrorResponse;

const SESSION_FACT_NAMES: readonly SessionFactName[] = [
    "usage",
    "context",
    "failure",
    "model",
];

/** Unknown names are dropped rather than refused, so a newer client still lists. */
function parseSessionFactNames(
    value: unknown,
): readonly SessionFactName[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const names = value.filter((entry): entry is SessionFactName =>
        typeof entry === "string"
        && SESSION_FACT_NAMES.includes(entry as SessionFactName)
    );
    return names.length === 0 ? undefined : [...new Set(names)];
}

function parseHostRequester(value: unknown): HostRequester | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const text = (item: unknown): item is string =>
        typeof item === "string" && item.length > 0 && item.length <= 256 && !item.includes("\0");
    if (!Number.isSafeInteger(record.pid) || (record.pid as number) <= 0 || !text(record.client_kind)
        || (record.command !== undefined && !text(record.command))
        || (record.session_id !== undefined && !text(record.session_id))
        || (record.session_name !== undefined && !text(record.session_name))) return undefined;
    return {
        pid: record.pid as number,
        client_kind: record.client_kind,
        ...(typeof record.command === "string" ? { command: record.command } : {}),
        ...(typeof record.session_id === "string" ? { session_id: record.session_id } : {}),
        ...(typeof record.session_name === "string" ? { session_name: record.session_name } : {}),
    };
}

// An absent folder is a chat; a present one must be an absolute path.
function parseOptionalFolder(workspace: unknown): { readonly workspace?: string } | undefined {
    if (workspace === undefined) return {};
    if (
        typeof workspace !== "string"
        || workspace.length === 0
        || workspace.includes("\0")
        || !isAbsolute(workspace)
    ) {
        return undefined;
    }
    return { workspace };
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

function isCreateRequestRoots(value: unknown): value is readonly string[] {
    return Array.isArray(value)
        && value.length <= MAX_SESSION_ROOTS
        && value.every((root: unknown) =>
            typeof root === "string"
            && root.length > 0
            && root.length <= 4_096
            && !root.includes("\0")
            && isAbsolute(root)
        );
}

function validProviderRequestId(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f]/u.test(value);
}

function validProviderId(value: unknown): value is string {
    return typeof value === "string" && value.length <= 128 && /^[a-z0-9][a-z0-9._-]*$/.test(value);
}

export const INVALID_ARC_ENVELOPE = Symbol("invalid Arc envelope");

function isHostOverrideSettingsPatch(value: unknown): value is HostOverrideSettingsPatch {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const { toolLoading, ...levers } = value as Record<string, unknown>;
    return isOverrideSettingsPatch(levers) && (toolLoading === undefined || isToolLoadingPatch(toolLoading));
}

export function parseHostRequest(source: string): HostRequest | undefined {
    const request = parseHostRequestFrame(source);
    return request === INVALID_ARC_ENVELOPE ? undefined : request;
}

export function parseHostRequestFrame(source: string): HostRequest | typeof INVALID_ARC_ENVELOPE | undefined {
    const value = parseJsonObject(source);
    if (value && typeof value.type === "string" && value.type.startsWith("arc_")) {
        return parseArcRequest(value) ?? INVALID_ARC_ENVELOPE;
    }
    if (value?.type === "get_context_report") return parseContextReportRequest(value);
    if (value?.type === "message_sessions") {
        if (Object.keys(value).some((key) => !["type", "request_id", "session_ids", "text", "origin"].includes(key))
            || !validProviderRequestId(value.request_id)
            || !Array.isArray(value.session_ids)
            || value.session_ids.length > 100
            || !value.session_ids.every((id: unknown) => typeof id === "string"
                && id.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id))
            || new Set(value.session_ids).size !== value.session_ids.length
            || typeof value.text !== "string"
            || value.text.trim().length === 0
            || Buffer.byteLength(value.text, "utf8") > 256 * 1024) return undefined;
        const origin = parseMessageSessionsOrigin(value.origin);
        if (origin === undefined) return undefined;
        return { type: "message_sessions", request_id: value.request_id, session_ids: value.session_ids, text: value.text, origin };
    }
    if (value?.type === "provider_list" && validProviderRequestId(value.request_id)) {
        return { type: "provider_list", request_id: value.request_id };
    }
    if (value?.type === "provider_directory" && validProviderRequestId(value.request_id)
        && typeof value.query === "string" && value.query.length <= 200 && !/[\u0000-\u001f]/u.test(value.query)) {
        return { type: "provider_directory", request_id: value.request_id, query: value.query };
    }
    if (value?.type === "provider_select_model" && validProviderRequestId(value.request_id)
        && validProviderId(value.provider) && typeof value.model === "string" && value.model.trim().length > 0
        && value.model.length <= 512 && !/[\u0000-\u001f]/u.test(value.model)) {
        return { type: "provider_select_model", request_id: value.request_id, provider: value.provider, model: value.model };
    }
    if ((value?.type === "provider_sign_in" || value?.type === "provider_sign_in_cancel")
        && validProviderRequestId(value.request_id) && validProviderId(value.provider)) {
        return { type: value.type, request_id: value.request_id, provider: value.provider };
    }
    if (value?.type === "provider_save" && validProviderRequestId(value.request_id)
        && validProviderId(value.provider) && typeof value.key === "string" && value.key.length <= 16_384
        && (value.credential === "api_key" || value.credential === "none")
        && (value.reuse_existing === undefined || typeof value.reuse_existing === "boolean")
        && typeof value.endpoint === "string" && value.endpoint.length <= 4096
        && (value.protocol === "openai-chat"
            || value.protocol === "openai-responses"
            || value.protocol === "anthropic-messages")
        && typeof value.custom === "boolean"
        && (value.editing === undefined || validProviderId(value.editing))
        && (value.replaces === undefined || validProviderId(value.replaces))
        && (value.shipped === undefined || typeof value.shipped === "boolean")
        && (value.restore === undefined || typeof value.restore === "boolean")
        && (value.label === undefined || (typeof value.label === "string" && value.label.trim().length > 0 && value.label.length <= 80))
        && (value.model_source === undefined || (typeof value.model_source === "string" && isSafeProviderId(value.model_source)))
        && (value.api_key_env === undefined || (typeof value.api_key_env === "string" && /^[A-Z_][A-Z0-9_]*$/.test(value.api_key_env)))) {
        return { type: "provider_save", request_id: value.request_id, provider: value.provider,
            key: value.key, credential: value.credential, endpoint: value.endpoint, protocol: value.protocol, custom: value.custom,
            ...(typeof value.label === "string" ? { label: value.label.trim() } : {}),
            ...(typeof value.model_source === "string" ? { model_source: value.model_source } : {}),
            ...(typeof value.api_key_env === "string" ? { api_key_env: value.api_key_env } : {}),
            ...(typeof value.reuse_existing === "boolean" ? { reuse_existing: value.reuse_existing } : {}),
            ...(typeof value.editing === "string" ? { editing: value.editing } : {}),
            ...(typeof value.replaces === "string" ? { replaces: value.replaces } : {}),
            ...(typeof value.shipped === "boolean" ? { shipped: value.shipped } : {}),
            ...(typeof value.restore === "boolean" ? { restore: value.restore } : {}) };
    }
    if (value?.type === "restart_records") {
        return { type: "restart_records" };
    }
    if (
        value?.type === "restart_record_dismiss"
        && (value.session_id === null || (typeof value.session_id === "string"
            && value.session_id.length > 0
            && value.session_id.length <= 256
            && !value.session_id.includes("\0")))
    ) {
        return { type: "restart_record_dismiss", session_id: value.session_id };
    }
    if (value?.type === "provider_forget" && typeof value.provider === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(value.provider)) {
        return { type: "provider_forget", provider: value.provider,
            ...(typeof value.workspace === "string" ? { workspace: value.workspace } : {}) };
    }
    if (value?.type === "provider_set_enabled" && typeof value.provider === "string"
        && /^[a-z0-9][a-z0-9._-]*$/.test(value.provider) && typeof value.enabled === "boolean") {
        return { type: "provider_set_enabled", provider: value.provider, enabled: value.enabled,
            ...(typeof value.workspace === "string" ? { workspace: value.workspace } : {}) };
    }
    if (value?.type === "model_operation") {
        if (!["keep", "unkeep", "verify", "rename"].includes(String(value.operation))
            || !Array.isArray(value.models) || value.models.length === 0 || value.models.length > 10_000
            || value.models.some((entry) => !entry || typeof entry !== "object"
                || typeof entry.provider !== "string" || !entry.provider.trim()
                || typeof entry.model !== "string" || !entry.model.trim()
                || /[\u0000-\u001f]/u.test(entry.provider + entry.model))) return undefined;
        if (value.operation === "rename" && (value.models.length !== 1 || typeof value.displayName !== "string")) return undefined;
        return { type: "model_operation", operation: value.operation as ModelOperation["operation"],
            models: value.models.map((entry) => ({ provider: entry.provider, model: entry.model })),
            ...(typeof value.displayName === "string" ? { displayName: value.displayName } : {}),
            ...(typeof value.workspace === "string" ? { workspace: value.workspace } : {}) };
    }
    if (value?.type === "host_identity") {
        return {
            type: "host_identity",
            ...(value.include_approval_default === true ? { include_approval_default: true } : {}),
        };
    }
    if (value?.type === "model_settings") {
        const workspace = value.workspace;
        return {
            type: "model_settings",
            ...(typeof workspace === "string" && workspace.length > 0
                ? { workspace }
                : {}),
            ...(isSessionIdText(value.sessionId) ? { sessionId: value.sessionId } : {}),
        };
    }
    if (
        value?.type === "catalog_refresh"
        && typeof value.provider === "string"
        && value.provider.length > 0
    ) {
        const workspace = value.workspace;
        return {
            type: "catalog_refresh",
            provider: value.provider,
            ...(typeof workspace === "string" && workspace.length > 0
                ? { workspace }
                : {}),
        };
    }
    if (
        value?.type === "override_settings_update"
        && (value.patch === null || isHostOverrideSettingsPatch(value.patch))
    ) {
        const workspace = value.workspace;
        return {
            type: "override_settings_update",
            patch: value.patch as HostOverrideSettingsPatch | null,
            ...(typeof workspace === "string" && workspace.length > 0
                ? { workspace }
                : {}),
            ...(isSessionIdText(value.sessionId) ? { sessionId: value.sessionId } : {}),
        };
    }
    if (
        value?.type === "extension_request"
        && typeof value.extensionId === "string"
        && value.extensionId.length > 0
        && typeof value.name === "string"
        && value.name.length > 0
        && "payload" in value
    ) {
        return {
            type: "extension_request",
            extensionId: value.extensionId,
            name: value.name,
            payload: value.payload as JsonValue,
        };
    }
    if (
        value?.type === "extension_page_request"
        && typeof value.extensionId === "string"
        && value.extensionId.length > 0
        && value.extensionId.length <= 256
        && typeof value.pageId === "string"
        && value.pageId.length > 0
        && value.pageId.length <= 256
        && typeof value.name === "string"
        && value.name.length > 0
        && value.name.length <= 256
        && "payload" in value
    ) {
        return {
            type: "extension_page_request",
            ...(typeof value.credential === "string" && value.credential.length <= 256
                ? { credential: value.credential }
                : {}),
            extensionId: value.extensionId,
            pageId: value.pageId,
            name: value.name,
            payload: value.payload as JsonValue,
        };
    }
    if (
        value?.type === "extension_call"
        && typeof value.callerExtensionId === "string"
        && value.callerExtensionId.length > 0
        && value.callerExtensionId.length <= 256
        && typeof value.extensionId === "string"
        && value.extensionId.length > 0
        && value.extensionId.length <= 256
        && typeof value.name === "string"
        && value.name.length > 0
        && value.name.length <= 256
        && "payload" in value
    ) {
        return {
            type: "extension_call",
            ...(typeof value.credential === "string" && value.credential.length <= 256
                ? { credential: value.credential }
                : {}),
            callerExtensionId: value.callerExtensionId,
            extensionId: value.extensionId,
            name: value.name,
            payload: value.payload as JsonValue,
        };
    }
    if (value?.type === "refresh_catalogs") {
        return { type: "refresh_catalogs" };
    }
    if (value?.type === "page_server_url") {
        return { type: "page_server_url" };
    }
    if (value?.type === "extension_load_failures") {
        return { type: "extension_load_failures" };
    }
    if (value?.type === "storage_measure" && typeof value.refresh === "boolean") {
        return { type: "storage_measure", refresh: value.refresh };
    }
    if (
        (value?.type === "storage_cleanup_preview" || value?.type === "storage_cleanup")
        && isStorageCleanupArea(value.area)
        && isStorageAgeDays(value.max_age_days)
    ) {
        return { type: value.type, area: value.area, max_age_days: value.max_age_days };
    }
    if (value?.type === "list_tool_settings") {
        return { type: "list_tool_settings" };
    }
    if (value?.type === "new_session_agents" || value?.type === "folder_customizations") {
        const folder = parseOptionalFolder(value.workspace);
        if (folder === undefined) return undefined;
        return value.type === "new_session_agents"
            ? { type: "new_session_agents", ...folder }
            : { type: "folder_customizations", ...folder };
    }
    if (value?.type === "list_extension_commands" && isRequestId(value.request_id)) {
        return { type: "list_extension_commands", request_id: value.request_id };
    }
    if (
        value?.type === "checkpoint_stores"
        && typeof value.destination === "string"
        && value.destination.length > 0
        && !value.destination.includes("\0")
        && isAbsolute(value.destination)
    ) {
        return {
            type: "checkpoint_stores",
            destination: value.destination,
        };
    }
    if (value?.type === "background_commands" && validProviderRequestId(value.request_id) && isRecord(value.request)) {
        const request = value.request;
        const validId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 256 && !id.includes("\0");
        if (request.action === "list" && Number.isSafeInteger(request.limit) && (request.limit as number) >= 0 && (request.limit as number) <= 50) {
            if (request.after === undefined) return { type: "background_commands", request_id: value.request_id, request: { action: "list", limit: request.limit as number } };
            if (isRecord(request.after) && validId(request.after.sessionId) && validId(request.after.processId)) {
                return { type: "background_commands", request_id: value.request_id, request: { action: "list", limit: request.limit as number, after: { sessionId: request.after.sessionId, processId: request.after.processId } } };
            }
        }
        if ((request.action === "read" || request.action === "stop") && validId(request.sessionId) && validId(request.processId)) {
            return { type: "background_commands", request_id: value.request_id, request: { action: request.action, sessionId: request.sessionId, processId: request.processId } };
        }
        return undefined;
    }
    if (value?.type === "get_work_rows" && Array.isArray(value.session_ids)
        && value.session_ids.every((id: unknown) => typeof id === "string")) {
        return { type: "get_work_rows", session_ids: value.session_ids.slice(0, 100) };
    }
    if (value?.type === "list_agents") {
        const include = parseSessionFactNames(value.include);
        const query = typeof value.query === "string"
            ? value.query.trim().slice(0, 200)
            : "";
        const order = value.order === "recent" ? "recent" : undefined;
        const limit = value.limit;
        const cursor = value.cursor;
        return {
            type: "list_agents",
            ...(query.length === 0 ? {} : { query }),
            ...(include === undefined ? {} : { include }),
            ...(typeof value.live === "boolean" ? { live: value.live } : {}),
            ...(order === undefined ? {} : { order }),
            ...(typeof limit === "number" && Number.isSafeInteger(limit)
                    && limit > 0
                ? { limit }
                : {}),
            ...(typeof cursor === "string" && cursor.length > 0
                ? { cursor }
                : {}),
        };
    }
    if (value?.type === "search_sessions") {
        const query = parseSessionSearchQuery(value.query);
        if (query !== undefined) {
            return { type: "search_sessions", query };
        }
    }
    if (value?.type === "schedule_operation") {
        const operation = parseScheduleOperation(value.operation);
        if (operation !== undefined) {
            return { type: "schedule_operation", operation };
        }
    }
    const requester = parseHostRequester(value?.requester);
    const validRequester = value?.requester === undefined || requester !== undefined;
    if (
        value?.type === "stop_host"
        && validRequester
        && Number.isInteger(value.pid)
        && (value.pid as number) > 0
        && typeof value.started_at === "string"
        && !Number.isNaN(Date.parse(value.started_at))
        && (value.target_build_id === undefined || isBuildIdText(value.target_build_id))
        && (value.force === undefined || typeof value.force === "boolean")
        && (value.update === undefined || typeof value.update === "boolean")
    ) {
        return {
            type: "stop_host",
            pid: value.pid as number,
            started_at: value.started_at,
            ...(typeof value.target_build_id === "string"
                ? { target_build_id: value.target_build_id }
                : {}),
            ...(value.force === true ? { force: true } : {}),
            ...(value.update === true ? { update: true } : {}),
            ...(requester === undefined ? {} : { requester }),
        };
    }
    if (value?.type === "cut_stop_wait" && validRequester) {
        return { type: "cut_stop_wait", ...(requester === undefined ? {} : { requester }) };
    }
    if (value?.type === "receive_open_items" && Object.keys(value).length === 1) {
        return { type: "receive_open_items" };
    }
    if (value?.type === "open_item" && hasOnlyKeys(value, ["type", "target"]) && isOpenTarget(value.target)) {
        return { type: "open_item", target: { kind: value.target.kind, id: value.target.id } };
    }
    if (value?.type === "answer_open_item" && hasOnlyKeys(value, ["type", "request_id", "outcome"])
        && typeof value.request_id === "string" && value.request_id.length > 0 && value.request_id.length <= 64) {
        const outcome = parseOpenItemAnswer(value.outcome);
        if (outcome !== undefined) return { type: "answer_open_item", request_id: value.request_id, outcome };
    }
    if (value?.type === "ask_stop_wait_wrap_up" && validRequester
        && (value.notes === undefined || (typeof value.notes === "string" && value.notes.length <= 2_000))) {
        return {
            type: "ask_stop_wait_wrap_up",
            ...(typeof value.notes === "string" ? { notes: value.notes } : {}),
            ...(requester === undefined ? {} : { requester }),
        };
    }
    if (
        (value?.type === "shutdown_if_idle"
            || value?.type === "shutdown_for_replacement")
        && validRequester
        && Number.isInteger(value.pid)
        && (value.pid as number) > 0
        && typeof value.started_at === "string"
        && !Number.isNaN(Date.parse(value.started_at))
        && Number.isSafeInteger(value.requester_protocol_version)
        && (value.requester_protocol_version as number) > 0
    ) {
        return {
            type: value.type,
            pid: value.pid as number,
            started_at: value.started_at,
            requester_protocol_version:
                value.requester_protocol_version as number,
            ...(requester === undefined ? {} : { requester }),
        };
    }
    if (
        value?.type === "start_project_coordinator"
        && typeof value.project_id === "string"
        && value.project_id.length > 0
    ) {
        return {
            type: "start_project_coordinator",
            project_id: value.project_id as string,
        };
    }
    if (
        value?.type === "create_agent"
        && (value.workspace === undefined
            || (typeof value.workspace === "string" && value.workspace.length > 0))
        && (value.approval_mode === undefined
            || isApprovalMode(value.approval_mode))
        && (value.lifetime === undefined
            || value.lifetime === "ephemeral"
            || value.lifetime === "durable")
        && (value.startup_profile === undefined
            || isStartupProfile(value.startup_profile))
        && (value.notes_offer === undefined
            || typeof value.notes_offer === "boolean")
        && (value.write_roots === undefined
            || isCreateRequestRoots(value.write_roots))
        && (value.read_roots === undefined
            || isCreateRequestRoots(value.read_roots))
        && (value.agent === undefined || isNonEmptyString(value.agent))
        && (value.model === undefined || isNonEmptyString(value.model))
        && (value.effort === undefined || isNonEmptyString(value.effort))
        && (value.unattended === undefined || isCreateAgentUnattended(value.unattended))
        && (value.limits === undefined || isCreateAgentLimits(value.limits))
    ) {
        return {
            type: "create_agent",
            ...(value.workspace === undefined
                ? {}
                : { workspace: value.workspace as string }),
            ...(value.approval_mode === undefined
                ? {}
                : { approval_mode: value.approval_mode }),
            ...(value.lifetime === undefined
                ? {}
                : { lifetime: value.lifetime }),
            ...(value.startup_profile === undefined
                ? {}
                : { startup_profile: value.startup_profile }),
            ...(value.notes_offer === true ? { notes_offer: true } : {}),
            ...(value.write_roots === undefined
                ? {}
                : { write_roots: value.write_roots as readonly string[] }),
            ...(value.read_roots === undefined
                ? {}
                : { read_roots: value.read_roots as readonly string[] }),
            ...(value.agent === undefined ? {} : { agent: value.agent as string }),
            ...(value.model === undefined ? {} : { model: value.model as string }),
            ...(value.effort === undefined ? {} : { effort: value.effort as string }),
            ...(value.unattended === undefined
                ? {}
                : { unattended: copyCreateAgentUnattended(value.unattended as CreateAgentUnattended) }),
            ...(value.limits === undefined ? {} : { limits: { ...value.limits as CreateAgentLimits } }),
        };
    }
    if (
        value?.type === "resume_agent"
        && typeof value.session_path === "string"
        && value.session_path.length > 0
    ) {
        return { type: "resume_agent", session_path: value.session_path };
    }
    if (
        value?.type === "locate_agent"
        && typeof value.agent_id === "string"
        && value.agent_id.length > 0
    ) {
        return { type: "locate_agent", agent_id: value.agent_id };
    }
    if (
        value?.type === "branch_agent"
        && typeof value.source_agent_id === "string"
        && value.source_agent_id.length > 0
        && value.source_agent_id.length <= 256
        && (value.position === "before" || value.position === "at")
        && (
            value.position === "at"
                ? value.entry_id === undefined
                : typeof value.entry_id === "string"
                    && value.entry_id.length > 0
        )
        && (value.approval_mode === undefined
            || isApprovalMode(value.approval_mode))
        && (value.lifetime === undefined
            || value.lifetime === "ephemeral"
            || value.lifetime === "durable")
        && isBranchInitialMessages(value.initial_messages)
        && (value.hide_inherited_messages === undefined
            || typeof value.hide_inherited_messages === "boolean")
    ) {
        if (value.position === "at") {
            return {
                type: "branch_agent",
                source_agent_id: value.source_agent_id,
                position: "at",
                ...(value.approval_mode === undefined
                    ? {}
                    : { approval_mode: value.approval_mode }),
                ...(value.lifetime === undefined
                    ? {}
                    : { lifetime: value.lifetime }),
                ...(value.initial_messages === undefined
                    ? {}
                    : { initial_messages: value.initial_messages }),
                ...(value.hide_inherited_messages === true
                    ? { hide_inherited_messages: true }
                    : {}),
            };
        }
        return {
            type: "branch_agent",
            source_agent_id: value.source_agent_id,
            position: "before",
            entry_id: value.entry_id as string,
            ...(value.approval_mode === undefined
                ? {}
                : { approval_mode: value.approval_mode }),
            ...(value.lifetime === undefined
                ? {}
                : { lifetime: value.lifetime }),
            ...(value.initial_messages === undefined
                ? {}
                : { initial_messages: value.initial_messages }),
            ...(value.hide_inherited_messages === true
                ? { hide_inherited_messages: true }
                : {}),
        };
    }
    if (
        value?.type === "commit_agent_branch"
        && typeof value.agent_id === "string"
        && value.agent_id.length > 0
    ) {
        return { type: "commit_agent_branch", agent_id: value.agent_id };
    }
    if (
        value?.type === "sync_agent_context"
        && typeof value.agent_id === "string"
        && value.agent_id.length > 0
    ) {
        return { type: "sync_agent_context", agent_id: value.agent_id };
    }
    if (
        value?.type === "trash_session"
        && typeof value.target_agent_id === "string"
        && value.target_agent_id.length > 0
    ) {
        return {
            type: "trash_session",
            target_agent_id: value.target_agent_id,
            ...(value.force === true ? { force: true as const } : {}),
        };
    }
    if (
        value?.type === "close_agent"
        && typeof value.target_agent_id === "string"
        && value.target_agent_id.length > 0
    ) {
        return {
            type: "close_agent",
            target_agent_id: value.target_agent_id,
        };
    }
    if (
        (value?.type === "block_session" || value?.type === "unblock_session")
        && typeof value.target_agent_id === "string"
        && value.target_agent_id.length > 0
        && Array.isArray(value.session_ids)
        && value.session_ids.length > 0
        && value.session_ids.length <= 10_000
        && value.session_ids.every((id: unknown) =>
            typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)
        )
    ) {
        if (value.type === "unblock_session") {
            return {
                type: "unblock_session",
                target_agent_id: value.target_agent_id,
                session_ids: value.session_ids,
            };
        }
        if (
            (value.reason === undefined || value.reason === null || (typeof value.reason === "string"
                && value.reason.length <= 500
                && !/[\u0000-\u001f]/u.test(value.reason)))
        ) {
            return {
                type: "block_session",
                target_agent_id: value.target_agent_id,
                session_ids: value.session_ids,
                reason: value.reason ?? null,
            };
        }
    }
    if (
        value?.type === "import_session"
        && typeof value.path === "string"
        && isAbsolute(value.path)
        && !value.path.includes("\0")
    ) {
        return { type: "import_session", path: value.path };
    }
    if (
        value?.type === "list_importable_sessions"
        && (value.workspace === undefined
            || (typeof value.workspace === "string"
                && isAbsolute(value.workspace)
                && !value.workspace.includes("\0")))
    ) {
        return value.workspace === undefined
            ? { type: "list_importable_sessions" }
            : { type: "list_importable_sessions", workspace: value.workspace };
    }
    if (
        value?.type === "set_session_archived"
        && typeof value.target_agent_id === "string"
        && value.target_agent_id.length > 0
        && typeof value.archived === "boolean"
    ) {
        return {
            type: "set_session_archived",
            target_agent_id: value.target_agent_id,
            archived: value.archived,
        };
    }
    if (
        value?.type === "rename_session"
        && typeof value.target_agent_id === "string"
        && value.target_agent_id.length > 0
        && (value.name === null
            || (typeof value.name === "string" && value.name.length > 0))
    ) {
        return {
            type: "rename_session",
            target_agent_id: value.target_agent_id,
            name: value.name as string | null,
        };
    }
    if (
        value?.type === "move_session"
        && typeof value.session_id === "string"
        && value.session_id.length > 0
        && typeof value.workspace === "string"
        && isAbsolute(value.workspace)
        && !value.workspace.includes("\0")
    ) {
        return {
            type: "move_session",
            session_id: value.session_id,
            workspace: value.workspace,
        };
    }
    if (
        value?.type === "attach"
        && typeof value.agent_id === "string"
        && value.agent_id.length > 0
        && (value.attachment_kind === undefined
            || value.attachment_kind === "interactive")
        && (value.attachment_kind === "interactive"
            ? typeof value.client_id === "string"
                && value.client_id.length > 0
                && value.client_id.length <= 256
            : value.client_id === undefined)
        && (value.requested_capabilities === undefined
            || parseHostCapabilities(value.requested_capabilities) !== undefined)
        && (value.after_seq === undefined
            || (Number.isSafeInteger(value.after_seq)
                && (value.after_seq as number) >= 0))
    ) {
        const clientTools = value.client_tools === undefined ? undefined : parseClientTools(value.client_tools);
        if (value.client_tools !== undefined && clientTools === undefined) return undefined;
        const requestedCapabilities = value.requested_capabilities === undefined
            ? undefined
            : parseHostCapabilities(value.requested_capabilities);
        return {
            type: "attach",
            ...(clientTools === undefined ? {} : { client_tools: clientTools }),
            agent_id: value.agent_id,
            ...(value.attachment_kind === undefined
                ? {}
                : { attachment_kind: value.attachment_kind }),
            ...(value.client_id === undefined
                ? {}
                : { client_id: value.client_id as string }),
            ...(requestedCapabilities === undefined
                ? {}
                : { requested_capabilities: requestedCapabilities }),
            ...(value.after_seq === undefined
                ? {}
                : { after_seq: value.after_seq as number }),
        };
    }
    return undefined;
}

function isBranchInitialMessages(
    value: unknown,
): value is BranchAgentRequest["initial_messages"] {
    if (value === undefined) return true;
    if (!Array.isArray(value) || value.length > 8) return false;
    if (Buffer.byteLength(JSON.stringify(value), "utf8") > 48 * 1_024) {
        return false;
    }
    return value.every((message) => {
            if (typeof message !== "object" || message === null) return false;
            const candidate = message as Record<string, unknown>;
            return candidate.role === "user"
                && (candidate.internal === undefined
                    || typeof candidate.internal === "boolean")
                && (candidate.compactionBarrier === undefined
                    || typeof candidate.compactionBarrier === "boolean")
                && Array.isArray(candidate.content)
                && candidate.content.length === 1
                && candidate.content.every((content) => {
                    if (typeof content !== "object" || content === null) {
                        return false;
                    }
                    const text = (content as Record<string, unknown>).text;
                    if (
                        (content as Record<string, unknown>).type !== "text"
                        || typeof text !== "string"
                        || text.length === 0
                        || text.length > 16_000
                    ) {
                        return false;
                    }
                    return true;
                });
        });
}

export function parseHostStopWaitEvent(value: unknown): HostStopWaitEvent | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as Record<string, unknown>;
    if (record.type === "host_stop_wait") {
        const kind = record.kind;
        const waiting = record.waiting_on;
        if (
            (kind !== "stop" && kind !== "update")
            || !Array.isArray(waiting)
            || !waiting.every(isStopWaitTargetRecord)
            || (record.soft_update !== undefined && record.soft_update !== true)
        ) {
            return undefined;
        }
        if (kind === "update") {
            if (!isBuildIdText(record.target_build_id)) return undefined;
            return {
                type: "host_stop_wait",
                kind,
                target_build_id: record.target_build_id,
                ...(record.soft_update === true ? { soft_update: true as const } : {}),
                waiting_on: waiting,
            };
        }
        return { type: "host_stop_wait", kind, ...(record.soft_update === true ? { soft_update: true as const } : {}), waiting_on: waiting };
    }
    if (record.type === "host_stop_wait_cleared") {
        if (record.reason !== "abandoned" && record.reason !== "stopped") return undefined;
        if (record.message !== undefined && typeof record.message !== "string") return undefined;
        return record.message === undefined
            ? { type: "host_stop_wait_cleared", reason: record.reason }
            : { type: "host_stop_wait_cleared", reason: record.reason, message: record.message };
    }
    if (record.type === "host_restarting" && isBuildIdText(record.build_id)) {
        return { type: "host_restarting", build_id: record.build_id };
    }
    if (record.type === "host_lost" || record.type === "host_restored") return { type: record.type };
    return undefined;
}

export function stopWaitWireMessage(event: StopWaitEvent): HostStopWaitEvent {
    if (event.type === "wait") {
        return event.kind === "update"
            ? {
                type: "host_stop_wait",
                kind: "update",
                target_build_id: event.target_build_id,
                ...(event.soft_update === true ? { soft_update: true as const } : {}),
                waiting_on: event.waiting_on,
            }
            : { type: "host_stop_wait", kind: "stop", ...(event.soft_update === true ? { soft_update: true as const } : {}), waiting_on: event.waiting_on };
    }
    if (event.type === "wait_cleared") {
        return event.message === undefined
            ? { type: "host_stop_wait_cleared", reason: event.reason }
            : { type: "host_stop_wait_cleared", reason: event.reason, message: event.message };
    }
    if (event.type === "restarting") return { type: "host_restarting", build_id: event.build_id };
    return { type: event.type };
}

function isStopWaitTargetRecord(value: unknown): value is StopWaitTarget {
    if (typeof value !== "object" || value === null) return false;
    const record = value as Record<string, unknown>;
    return typeof record.session_id === "string"
        && (record.name === null || typeof record.name === "string")
        && (record.status === "working" || record.status === "waiting" || record.status === "queued");
}

export function parseAttachedClientMessage(
    source: string,
): AttachedClientMessage | undefined {
    const value = parseJsonObject(source);
    if (value?.type === "client_tool_reply" && isRequestId(value.request_id) && typeof value.output === "string"
        && value.output.length <= 65536 && typeof value.isError === "boolean") {
        return { type: "client_tool_reply", request_id: value.request_id, output: value.output, isError: value.isError };
    }
    if (value?.type === "detach") {
        return { type: "detach" };
    }
    if (
        value?.type === "release_attachment"
        && (value.policy === "keep_running"
            || value.policy === "stop_if_last"
            || value.policy === "force_stop")
    ) {
        return { type: "release_attachment", policy: value.policy };
    }
    if (
        value?.type === "list_extension_commands"
        && isRequestId(value.request_id)
    ) {
        return {
            type: "list_extension_commands",
            request_id: value.request_id,
        };
    }
    if (
        value?.type === "read_background_command_count"
        && isRequestId(value.request_id)
    ) {
        return {
            type: "read_background_command_count",
            request_id: value.request_id,
        };
    }
    if (
        value?.type === "run_extension_command"
        && isRequestId(value.request_id)
        && typeof value.command === "string"
        && /^[a-z][a-z0-9-]*$/.test(value.command)
        && typeof value.arguments_text === "string"
    ) {
        return {
            type: "run_extension_command",
            request_id: value.request_id,
            command: value.command,
            arguments_text: value.arguments_text,
        };
    }
    if (
        value?.type === "session_overview"
        && isRequestId(value.request_id)
        && isOverviewCount(value.source_offset, 0, Number.MAX_SAFE_INTEGER)
        && isOverviewCount(value.source_limit, 1, OVERVIEW_SOURCE_LIMIT_MAX)
        && isOverviewCount(value.edit_limit, 0, OVERVIEW_EDIT_LIMIT_MAX)
    ) {
        return {
            type: "session_overview",
            request_id: value.request_id,
            source_offset: value.source_offset,
            source_limit: value.source_limit,
            edit_limit: value.edit_limit,
        };
    }
    if (
        value?.type === "history_page"
        && isRequestId(value.request_id)
        && typeof value.before === "string"
        && value.before.length > 0
    ) {
        return {
            type: "history_page",
            request_id: value.request_id,
            before: value.before,
        };
    }
    const command = parseClientCommand(value);
    if (command?.type !== "prompt" || value?.outputSchema === undefined) return command;
    if (!isRecord(value.outputSchema)) return undefined;
    const prompt: HostPromptCommand = { ...command, outputSchema: value.outputSchema };
    return prompt;
}

function isOverviewCount(value: unknown, minimum: number, maximum: number): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

export function encodeHostResponse(response: HostResponse): string {
    return `${JSON.stringify(response)}\n`;
}

/** A `count` that is present but not a nonnegative safe integer is refused. */
export function parseBackgroundCommandCountResponse(
    value: unknown,
): BackgroundCommandCountResponse | undefined {
    if (!isRecord(value) || value.type !== "background_command_count") return undefined;
    if (!isRequestId(value.request_id)) return undefined;
    if (!("count" in value)) {
        return { type: "background_command_count", request_id: value.request_id };
    }
    if (!isNonNegativeSafeInteger(value.count)) return undefined;
    return {
        type: "background_command_count",
        request_id: value.request_id,
        count: value.count,
    };
}

export function parseAgentLocationReply(
    source: string,
): AgentLocationResponse | AgentLocationFailedResponse | undefined {
    const value = parseJsonObject(source);
    if (
        value?.type === "agent_location"
        && typeof value.socket_path === "string"
        && isAbsolute(value.socket_path)
        && typeof value.worker_id === "string"
        && value.worker_id.length > 0
        && isPositiveSafeInteger(value.worker_generation)
        && typeof value.build_id === "string"
        && value.build_id.length > 0
    ) {
        return {
            type: "agent_location",
            socket_path: value.socket_path,
            worker_id: value.worker_id,
            worker_generation: value.worker_generation,
            build_id: value.build_id,
        };
    }
    if (
        value?.type === "agent_location_failed"
        && isAgentLocationFailureReason(value.reason)
        && typeof value.message === "string"
    ) {
        return {
            type: "agent_location_failed",
            reason: value.reason,
            message: value.message,
        };
    }
    return undefined;
}

function isPositiveSafeInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isAgentLocationFailureReason(
    value: unknown,
): value is AgentLocationFailureReason {
    return value === "not_found"
        || value === "starting"
        || value === "worker_unavailable";
}

export function requestStartProjectCoordinator(
    socketPath: string,
    projectId: string,
    signal?: AbortSignal,
): Promise<AgentReadyResponse | AgentStartFailedResponse | undefined> {
    return new Promise((resolve) => {
        let socket: Socket;
        try {
            socket = createConnection(socketPath);
        } catch {
            resolve(undefined);
            return;
        }
        let finished = false;
        let buffered = "";
        const deadline = setTimeout(() => finish(undefined), 20_000);
        const onAbort = (): void => finish(undefined);
        const finish = (reply: AgentReadyResponse | AgentStartFailedResponse | undefined): void => {
            if (finished) return;
            finished = true;
            clearTimeout(deadline);
            signal?.removeEventListener("abort", onAbort);
            socket.destroy();
            resolve(reply);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        socket.setEncoding("utf8");
        socket.once("connect", () => {
            socket.write(`${JSON.stringify({
                type: "start_project_coordinator",
                project_id: projectId,
            })}\n`);
        });
        socket.on("data", (chunk: string) => {
            buffered += chunk;
            if (buffered.length > 65_536) {
                finish(undefined);
                return;
            }
            const newline = buffered.indexOf("\n");
            if (newline !== -1) finish(parseAgentStartReply(buffered.slice(0, newline)));
        });
        socket.once("error", () => finish(undefined));
        socket.once("end", () => finish(undefined));
        socket.once("close", () => finish(undefined));
    });
}

function parseAgentStartReply(line: string): AgentReadyResponse | AgentStartFailedResponse | undefined {
    try {
        const value = JSON.parse(line) as { type?: unknown };
        return value.type === "agent_ready" || value.type === "agent_start_failed"
            ? value as AgentReadyResponse | AgentStartFailedResponse
            : undefined;
    } catch {
        return undefined;
    }
}

export function requestHostIdentity(
    socketPath: string,
): Promise<HostIdentity | undefined> {
    return new Promise((resolve) => {
        let socket: Socket;
        try {
            socket = createConnection(socketPath);
        } catch {
            resolve(undefined);
            return;
        }
        let finished = false;
        let buffered = "";
        const deadline = setTimeout(() => finish(undefined), 250);
        const finish = (identity: HostIdentity | undefined): void => {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(deadline);
            socket.destroy();
            resolve(identity);
        };
        socket.setEncoding("utf8");
        socket.once("connect", () => {
            socket.write(`${JSON.stringify({ type: "host_identity" })}\n`);
        });
        socket.on("data", (chunk: string) => {
            buffered += chunk;
            if (buffered.length > 4_096) {
                finish(undefined);
                return;
            }
            const newline = buffered.indexOf("\n");
            if (newline !== -1) {
                finish(parseHostIdentity(buffered.slice(0, newline)));
            }
        });
        socket.once("error", () => finish(undefined));
        socket.once("end", () => finish(undefined));
        socket.once("close", () => finish(undefined));
    });
}

export function requestHostShutdownIfIdle(
    socketPath: string,
    identity: HostIdentity,
    requesterProtocolVersion: number = HOST_PROTOCOL_VERSION,
    requester?: HostRequester,
): Promise<ShutdownIfIdleResponse | undefined> {
    return new Promise((resolve) => {
        let socket: Socket;
        try {
            socket = createConnection(socketPath);
        } catch {
            resolve(undefined);
            return;
        }
        let finished = false;
        let buffered = "";
        const deadline = setTimeout(() => finish(undefined), 1_000);
        const finish = (response: ShutdownIfIdleResponse | undefined): void => {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(deadline);
            socket.destroy();
            resolve(response);
        };
        socket.setEncoding("utf8");
        socket.once("connect", () => {
            socket.write(`${JSON.stringify({
                type: "shutdown_if_idle",
                pid: identity.pid,
                started_at: identity.started_at,
                requester_protocol_version: requesterProtocolVersion,
                ...(requester === undefined ? {} : { requester }),
            })}\n`);
        });
        socket.on("data", (chunk: string) => {
            buffered += chunk;
            if (buffered.length > 4_096) {
                finish(undefined);
                return;
            }
            const newline = buffered.indexOf("\n");
            if (newline !== -1) {
                finish(parseShutdownIfIdleResponse(buffered.slice(0, newline)));
            }
        });
        socket.once("error", () => finish(undefined));
        socket.once("end", () => finish(undefined));
        socket.once("close", () => finish(undefined));
    });
}

export function requestHostShutdownForReplacement(
    socketPath: string,
    identity: HostIdentity,
    requesterProtocolVersion: number = HOST_PROTOCOL_VERSION,
    requester?: HostRequester,
): Promise<ShutdownForReplacementResponse | undefined> {
    return requestHostShutdown(socketPath, {
        type: "shutdown_for_replacement",
        pid: identity.pid,
        started_at: identity.started_at,
        requester_protocol_version: requesterProtocolVersion,
        ...(requester === undefined ? {} : { requester }),
    }, parseShutdownForReplacementResponse);
}

export type HostStopResult =
    | { readonly type: "timed_out" }
    | { readonly type: "stopped" }
    | { readonly type: "accepted" }
    | { readonly type: "abandoned"; readonly message: string }
    | { readonly type: "refused"; readonly reason: StopRefusalReason; readonly message: string }
    | { readonly type: "unsupported" }
    | { readonly type: "no_answer" };

export interface HostStopOptions {
    readonly requester?: HostRequester;
    readonly targetBuildId?: string;
    readonly update?: boolean;
    // Resolve at the first answer instead of waiting for the stop to finish.
    readonly detach?: boolean;
    readonly force?: boolean;
    // Resolves timed_out when the host has not reported stopped by then.
    readonly deadlineMs?: number;
}

// Resolves once the host reports stopped, or at the first answer when detached.
// A disconnect does not cancel the stop.
export function requestHostStop(
    socketPath: string,
    identity: Pick<HostIdentity, "pid" | "started_at">,
    onWaiting: (waiting: readonly StopWaitTarget[]) => void,
    options: HostStopOptions = {},
): Promise<HostStopResult> {
    return new Promise((resolve) => {
        let socket: Socket;
        try {
            socket = createConnection(socketPath);
        } catch {
            resolve({ type: "no_answer" });
            return;
        }
        let finished = false;
        let buffered = "";
        const finish = (result: HostStopResult): void => {
            if (finished) return;
            finished = true;
            clearTimeout(deadline);
            if (overall !== undefined) clearTimeout(overall);
            socket.destroy();
            resolve(result);
        };
        // Only the first answer has a deadline; a host that is waiting on turns may take minutes.
        const deadline = setTimeout(() => finish({ type: "no_answer" }), 1_000);
        const overall = options.deadlineMs === undefined
            ? undefined
            : setTimeout(() => finish({ type: "timed_out" }), options.deadlineMs);
        socket.setEncoding("utf8");
        socket.once("connect", () => {
            socket.write(`${JSON.stringify({
                type: "stop_host",
                pid: identity.pid,
                started_at: identity.started_at,
                ...(options.targetBuildId === undefined
                    ? {}
                    : { target_build_id: options.targetBuildId }),
                ...(options.force === true ? { force: true } : {}),
                ...(options.update === true ? { update: true } : {}),
                ...(options.requester === undefined ? {} : { requester: options.requester }),
            })}\n`);
        });
        socket.on("data", (chunk: string) => {
            clearTimeout(deadline);
            buffered += chunk;
            if (buffered.length > 65_536) {
                finish({ type: "no_answer" });
                return;
            }
            let newline = buffered.indexOf("\n");
            while (newline !== -1) {
                const line = buffered.slice(0, newline);
                buffered = buffered.slice(newline + 1);
                const outcome = parseStopHostLine(line, onWaiting, options.detach === true);
                if (outcome !== undefined) {
                    finish(outcome);
                    return;
                }
                newline = buffered.indexOf("\n");
            }
        });
        socket.once("error", () => finish({ type: "no_answer" }));
        socket.once("end", () => finish({ type: "no_answer" }));
        socket.once("close", () => finish({ type: "no_answer" }));
    });
}

const STOP_REFUSAL_REASONS = new Set<string>([
    "identity_mismatch",
    "unavailable",
    "stop_pending",
    "target_unavailable",
]);

function parseStopHostLine(
    source: string,
    onWaiting: (waiting: readonly StopWaitTarget[]) => void,
    detached: boolean,
): HostStopResult | undefined {
    const response = parseJsonObject(source);
    if (response?.type === "stop_host_waiting" && Array.isArray(response.waiting_on)) {
        onWaiting(response.waiting_on as readonly StopWaitTarget[]);
        return detached ? { type: "accepted" } : undefined;
    }
    if (response?.type === "stop_host_stopped") return { type: "stopped" };
    if (response?.type === "stop_host_abandoned" && typeof response.message === "string") {
        return { type: "abandoned", message: response.message };
    }
    if (
        response?.type === "stop_host_refused"
        && typeof response.reason === "string"
        && STOP_REFUSAL_REASONS.has(response.reason)
        && typeof response.message === "string"
    ) {
        return {
            type: "refused",
            reason: response.reason as StopRefusalReason,
            message: response.message,
        };
    }
    if (response?.type === "protocol_error") return { type: "unsupported" };
    return undefined;
}

// Same shape as a release build id, so a target cannot name a path outside releases.
export function isBuildIdText(value: unknown): value is string {
    return typeof value === "string"
        && value.length <= 128
        && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(value);
}

function requestHostShutdown<Response>(
    socketPath: string,
    request: ShutdownForReplacementRequest,
    parseResponse: (source: string) => Response | undefined,
): Promise<Response | undefined> {
    return new Promise((resolve) => {
        let socket: Socket;
        try {
            socket = createConnection(socketPath);
        } catch {
            resolve(undefined);
            return;
        }
        let finished = false;
        let buffered = "";
        const deadline = setTimeout(() => finish(undefined), 1_000);
        const finish = (response: Response | undefined): void => {
            if (finished) return;
            finished = true;
            clearTimeout(deadline);
            socket.destroy();
            resolve(response);
        };
        socket.setEncoding("utf8");
        socket.once("connect", () => {
            socket.write(`${JSON.stringify(request)}\n`);
        });
        socket.on("data", (chunk: string) => {
            buffered += chunk;
            if (buffered.length > 4_096) {
                finish(undefined);
                return;
            }
            const newline = buffered.indexOf("\n");
            if (newline !== -1) {
                finish(parseResponse(buffered.slice(0, newline)));
            }
        });
        socket.once("error", () => finish(undefined));
        socket.once("end", () => finish(undefined));
        socket.once("close", () => finish(undefined));
    });
}

function parseHostIdentity(source: string): HostIdentity | undefined {
    const response = parseJsonObject(source);
    if (
        response?.type !== "host_identity"
        || !Number.isInteger(response.pid)
        || (response.pid as number) <= 0
        || typeof response.started_at !== "string"
        || Number.isNaN(Date.parse(response.started_at))
        || (response.worker_generation !== undefined
            && !isPositiveSafeInteger(response.worker_generation))
    ) {
        return undefined;
    }
    const capabilities = parseHostCapabilities(response.capabilities);
    return {
        pid: response.pid as number,
        started_at: response.started_at,
        ...(Number.isSafeInteger(response.protocol_version)
            && (response.protocol_version as number) > 0
            ? { protocol_version: response.protocol_version as number }
            : {}),
        ...(Number.isSafeInteger(
                response.minimum_compatible_protocol_version,
            )
            && (response.minimum_compatible_protocol_version as number) > 0
            && Number.isSafeInteger(response.protocol_version)
            && (response.minimum_compatible_protocol_version as number)
                <= (response.protocol_version as number)
            ? {
                minimum_compatible_protocol_version:
                    response.minimum_compatible_protocol_version as number,
            }
            : {}),
        ...(typeof response.build_id === "string"
            && response.build_id.length > 0
            ? { build_id: response.build_id }
            : {}),
        ...(capabilities === undefined ? {} : { capabilities }),
        role: response.role === "worker" ? "worker" : "host",
        ...(typeof response.worker_id === "string"
            && response.worker_id.length > 0
            ? { worker_id: response.worker_id }
            : {}),
        ...(isPositiveSafeInteger(response.worker_generation)
            ? { worker_generation: response.worker_generation }
            : {}),
        ...(isNonNegativeSafeInteger(response.worker_index)
            ? { worker_index: response.worker_index }
            : {}),
        ...(isNonNegativeSafeInteger(response.worker_count)
            ? { worker_count: response.worker_count }
            : {}),
        ...(isNonNegativeSafeInteger(response.workers_ready)
            ? { workers_ready: response.workers_ready }
            : {}),
    };
}

function parseShutdownIfIdleResponse(
    source: string,
): ShutdownIfIdleResponse | undefined {
    const response = parseJsonObject(source);
    if (
        response?.type === "shutdown_if_idle_accepted"
        && Number.isInteger(response.pid)
        && (response.pid as number) > 0
        && typeof response.started_at === "string"
        && !Number.isNaN(Date.parse(response.started_at))
    ) {
        return {
            type: "shutdown_if_idle_accepted",
            pid: response.pid as number,
            started_at: response.started_at,
        };
    }
    if (
        response?.type === "shutdown_if_idle_refused"
        && (
            response.reason === "busy"
            || response.reason === "identity_mismatch"
            || response.reason === "requester_not_newer"
        )
    ) {
        return {
            type: "shutdown_if_idle_refused",
            reason: response.reason,
        };
    }
    return undefined;
}

function parseShutdownForReplacementResponse(
    source: string,
): ShutdownForReplacementResponse | undefined {
    const response = parseJsonObject(source);
    if (
        response?.type === "shutdown_for_replacement_accepted"
        && Number.isInteger(response.pid)
        && (response.pid as number) > 0
        && typeof response.started_at === "string"
        && !Number.isNaN(Date.parse(response.started_at))
    ) {
        return {
            type: "shutdown_for_replacement_accepted",
            pid: response.pid as number,
            started_at: response.started_at,
        };
    }
    if (
        response?.type === "shutdown_for_replacement_refused"
        && (
            response.reason === "busy"
            || response.reason === "identity_mismatch"
            || response.reason === "requester_not_newer"
        )
    ) {
        return {
            type: "shutdown_for_replacement_refused",
            reason: response.reason,
        };
    }
    return undefined;
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
    return Object.keys(value).every((key) => allowed.includes(key));
}

// Strict on purpose: the host passes these answers on to the caller unchanged.
export function parseOpenItemAnswer(value: unknown): OpenItemAnswer | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (record.status === "opened" && hasOnlyKeys(record, ["status"])) return { status: "opened" };
    if (record.status === "failed" && hasOnlyKeys(record, ["status", "message"])
        && typeof record.message === "string" && isOpenItemMessage(record.message)) {
        return { status: "failed", message: record.message };
    }
    return undefined;
}

export function isOpenItemMessage(text: string): boolean {
    return text.length > 0 && text.length <= OPEN_ITEM_MESSAGE_LIMIT && !/[\u0000-\u001f\u007f-\u009f]/.test(text);
}

function parseJsonObject(source: string): Record<string, unknown> | undefined {
    let value: unknown;
    try {
        value = JSON.parse(source);
    } catch {
        return undefined;
    }
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

/**
 * Bounded before anything reads a file: the query decides how much of every
 * transcript on disk gets scanned, so an unbounded one is a way to make the
 * host read the whole session directory on demand.
 */
function parseSessionSearchQuery(
    value: unknown,
): SessionSearchQuery | undefined {
    if (!isRecord(value)) return undefined;
    const query = value.query;
    if (typeof query !== "string" || query.length === 0 || query.length > 256) {
        return undefined;
    }
    const kind = value.kind;
    if (kind !== undefined
        && kind !== "messages"
        && kind !== "tools"
        && kind !== "files") {
        return undefined;
    }
    const workspace = value.workspace;
    if (workspace !== undefined
        && (typeof workspace !== "string"
            || workspace.length === 0
            || workspace.length > 4_096)) {
        return undefined;
    }
    const sessionId = value.session_id;
    if (sessionId !== undefined
        && (typeof sessionId !== "string"
            || sessionId.length === 0
            || sessionId.length > 256)) {
        return undefined;
    }
    return {
        query,
        ...(kind === undefined ? {} : { kind }),
        ...(workspace === undefined ? {} : { workspace }),
        ...(sessionId === undefined ? {} : { session_id: sessionId }),
    };
}

function parseScheduleOperation(value: unknown): ScheduleOperation | undefined {
    if (!isRecord(value)) return undefined;
    const text = (key: string): string | undefined =>
        typeof value[key] === "string" && (value[key] as string).length > 0
            ? value[key] as string
            : undefined;
    switch (value.action) {
        case "add": {
            const id = text("id");
            const cron = text("cron");
            const timezone = text("timezone");
            const address = text("address");
            if (
                id === undefined
                || cron === undefined
                || timezone === undefined
                || address === undefined
                || !isRecord(value.payload)
            ) return undefined;
            return {
                action: "add",
                id,
                cron,
                timezone,
                address,
                payload: value.payload,
            };
        }
        case "list":
            return { action: "list" };
        case "show":
        case "pause":
        case "resume":
        case "remove":
        case "run": {
            const id = text("id");
            return id === undefined ? undefined : { action: value.action, id };
        }
        default:
            return undefined;
    }
}

function parseMessageSessionsOrigin(value: unknown): MessageSessionsOrigin | undefined {
    if (!isRecord(value)) return undefined;
    const keys = Object.keys(value);
    if ((value.type === "work" || value.type === "new_chat") && keys.length === 1) {
        return { type: value.type };
    }
    if (value.type === "session" && keys.length === 2
        && typeof value.session_id === "string"
        && value.session_id.length <= 256
        && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value.session_id)) {
        return { type: "session", session_id: value.session_id };
    }
    return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRequestId(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

function isSessionIdText(value: unknown): value is string {
    return typeof value === "string"
        && value.length <= 256
        && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value);
}
