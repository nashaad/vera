import { DiffUnavailable } from "../../airlock/diff-refusal.ts";
import { hostGit } from "../../airlock/host-git.ts";
import type { IncludedExtension } from "../../extensions/included.ts";
import type { HostOverrideSettingsPatch } from "../tool-settings-request.ts";
import type { HostModelCatalogSettings } from "../model-catalog-settings.ts";
import type { HostLog } from "../host-log.ts";
import type { CatalogRefreshRefusal } from "../catalog-refresh-refusal.ts";
import type { CommandSandbox, SandboxInspector } from "../../sandbox/types.ts";
import type { TrustNoticeStore } from "../trust-notice.ts";
import type { ProviderCatalogState } from "../../providers/catalog-state.ts";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import {
    link,
    mkdir,
    mkdtemp,
    readdir,
    realpath,
    rm,
    rmdir,
    unlink,
} from "node:fs/promises";
import { tmpdir, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { backgroundWindowsSpawnOptions } from "../../windows-background-spawn.ts";

import type { ConfiguredTurnPolicy } from "../../turn-policy.ts";
import { AsyncQueue } from "../../engine/async-queue.ts";
import { EngineEventBus } from "../../engine/events.ts";
import type { SessionFacts } from "../../store/session-facts.ts";
import type { InstructionRoot } from "../../engine/memory.ts";
import type { WorkAgentFacts, WorkScheduleFacts } from "../work-index.ts";
import type {
    ContextualContributionContext,
    PromptContribution,
} from "../../engine/prompt-contributions.ts";
import type { PoolAdmissionVerdict } from "../../engine/events.ts";
import type { ModelFailureLedger } from "../../store/model-failures.ts";
import {
    BUILT_IN_PERMISSION_MODE_NAMES,
    builtInPermissionMode,
    isApprovalMode,
    type ApprovalMode,
    type PermissionMode,
    type PermissionRule,
} from "../../engine/permissions.ts";
import type { ToolHooks } from "../../engine/hooks.ts";
import {
    ProviderUnavailableError,
    UserFacingError,
} from "../../user-facing-error.ts";
import type { PermissionPreferenceStore } from "../../engine/permission-preferences.ts";
import type { ModelFallbackPolicy } from "../../engine/recovery.ts";
import type { EffortPool } from "../../model/effort-pool.ts";
import {
    contextWindowForModel,
    effectiveContextWindow,
    isModelReasoningEffort,
    publishedReasoningLevels,
    type ModelSettingsPatch,
    type ModelTurnSettings,
} from "../../engine/model-settings.ts";
import { inferReasoningSelection } from "../../model/reasoning-effort.ts";
import type { EffectiveCatalogOptions } from "../../model/catalog.ts";
import type {
    RunHeadlessLoopData,
    RunHeadlessLoopServices,
} from "../../engine/loop-services.ts";
import { createRoutedCompletionService } from "../../engine/completion-service.ts";
import type { ToolResultLimits } from "../../engine/tool-result-history.ts";
import type { ConfiguredOverrides } from "../../engine/override-rows.ts";
import {
    BUNDLED_COMPACTION_STRATEGIES,
    bindCompaction,
    type CompactionOverrides,
} from "../../engine/compaction-binding.ts";
import type {
    ResolvedCompactionProfile,
    VeraCatalogModel,
} from "../../config/model-catalog.ts";
import { isVeraProviderId } from "../../config.ts";
import {
    createSubagentEffectApplier,
    resolveSpawnModelChoice,
    subagentModelBoundary,
    type MissingSubagentConfigurationRequest,
    type SpawnModelDefault,
    type SpawnModelResolution,
    type SpawnSubagent,
    type SubagentPoolPolicy,
} from "../../engine/subagent.ts";
import { InboundCommandRouter } from "../../engine/inbound-command-router.ts";
import {
    isOneshotReplyUpdate,
    isSessionNameReplyUpdate,
    isTimelineReplyUpdate,
    isToolApprovalUiRequestUpdate,
    type ToolApprovalUiRequestUpdate,
} from "../../engine/protocol.ts";
import {
    DEFAULT_MAX_CONCURRENT_CHILD_AGENTS,
    validChildAgentLimit,
} from "../../engine/agent-limits.ts";
import type { ReviewLog } from "../../engine/review-log.ts";
import type { SessionHeader } from "../../store/session-store.ts";
import type { SessionImportTool } from "../../store/session-import-provenance.ts";
import type { ToolReviewerSettings } from "../../engine/reviewer.ts";
import type {
    ReviewerModelDefault,
    ReviewerSettingsPatch,
} from "../../engine/model-settings.ts";
import type {
    ModelAdapter,
    ModelMessage,
    ModelReasoningEffort,
} from "../../model/types.ts";
import { emptyUsage } from "../../model/types.ts";
import type { SuggestedModel } from "../../model/suggested-model.ts";
import {
    admittedEffortIds,
    availableModelsWithLevels,
    type PooledModel,
} from "../../model/catalog-view.ts";
import { projectTranscript } from "../../engine/protocol.ts";
import type {
    AgentInboxEffect,
    AgentSendEffect,
    AppliedToolEffectOutput,
    ApplyCommittedToolEffect,
    ApplyToolEffect,
    CloseSubagentEffect,
    CloseSubagentResult,
    CommitEffect,
    MessageSubagentEffect,
    NotifyParentEffect,
    RegisteredTool,
    SpawnAsyncSubagentEffect,
    ToolEffectContext,
    ToolOutput,
} from "../../tools/types.ts";
import { ManagedProcessRegistry, type ManagedProcessObservationHandlers } from "../../tools/process-runtime.ts";
import { ToolRuntime } from "../../tools/runtime.ts";
import {
    defaultSessionPath,
    sessionIsSubagent,
    SessionStore,
    type SessionDelegation,
    type SessionSettingOrigin,
} from "../../store/session-store.ts";
import type { SessionUnattended } from "../../store/session-unattended.ts";
import type { SessionLimits } from "../../store/session-limits.ts";
import type { ModelPriceSource } from "../metered-adapter.ts";
import type { SessionLimitMeter } from "../session-limits.ts";
import type { SessionProjectRole } from "../../store/session-metadata.ts";
import {
    findCatalogAgent,
    loadAgentCatalog,
    type AgentCatalog,
} from "../../agents/catalog.ts";
import {
    DEFAULT_AGENT,
    type AgentDefinition,
} from "../../agents/definition.ts";
import {
    agentSnapshotDrift,
    resolveAgentSnapshot,
    type AgentSnapshot,
} from "../../agents/snapshot.ts";
import { writeAgentDefaultPair } from "../../agents/writer.ts";
import type { InboxEntry, InboxEntryInput } from "../../store/inbox.ts";
import { sessionChangedFiles } from "../../store/preimage-stash.ts";
import type { EmittedScheduleRun } from "../../scheduler/types.ts";
import {
    copySessionMessageAttachments,
    createSessionBranch,
} from "../../store/session-branch.ts";
import {
    disabledContributionsForProfile,
    storedStartupProfile,
    type StartupProfile,
} from "../../startup-profile.ts";
import type { UserMessage } from "../../model/types.ts";
import type { OneshotMessage } from "../../engine/protocol.ts";
import type {
    ContextSizeTriggerHookPayload,
    PreCompactHookPayload,
    SessionEndHookPayload,
    SubagentFinishedHookPayload,
    TurnFinishedHookPayload,
    SessionUpdatedHookPayload,
} from "../../sdk/hooks.ts";
import type { EngineCommand } from "../../engine/timeline-control.ts";
import { loopCompactionState, type LoopState } from "../../engine/host-protocol.ts";
import type { VeraExtensionConfig } from "../../config.ts";
import {
    startExtensionRegistry,
    type ExtensionRegistry,
} from "../../extensions/registry.ts";
import type {
    SessionIdentity,
    SessionIdentityProvider,
} from "../../sdk/extensions.ts";
import type { ExtensionConfigChange } from "../extension-config-watch.ts";
import { recordDeliveryAndNotify } from "../delivery-notifier.ts";
import { workspaceKey } from "../../workspace-key.ts";
import type {
    InboxDeliveryCoordinator,
    InboxDeliverySession,
    InboxAdmissionCandidate,
    InboxAdmissionDecision,
} from "../inbox-delivery.ts";
import {
    ImageAttachmentService,
    sessionAttachmentName,
} from "../../attachments/service.ts";
import { ProviderRoutingAdapter } from "../../providers/routing.ts";
import {
    decideSkillInvocation,
    loadSkillCommandCatalog,
    type SkillCommandCatalog,
    type SkillInvocationDecision,
} from "../../skills/commands.ts";
import {
    startWorker,
    type WorkerHandle,
    type WorkerOutcome,
} from "../worker/handle.ts";
import type {
    WorkerAdapterSpec,
    WorkerSessionSeed,
} from "../worker/start.ts";
import type { PrepareModelRequest } from "../../providers/routing.ts";
import {
    createFailedRequestCapture,
    type FailedRequestCapture,
} from "../../providers/failed-request-capture.ts";
import {
    type AgentAttachment,
    ResidentAgent,
} from "../resident-agent.ts";
import {
    trashSessionArtifacts,
    type SessionArtifacts,
} from "../session-trash.ts";
import { SOURCE_GAP_KIND } from "../../watch/source.ts";
import {
    PEER_MESSAGE_KIND,
    VERA_INBOX_SOURCE,
    parsePeerMessage,
    type PeerMessagePayload,
} from "../local-participation.ts";

export type RegisteredAgentStatus =
    | "idle"
    | "working"
    | "waiting"
    | "completed"
    | "closed"
    | "failed";

export type RegisteredAgentKind = "interactive" | "background";

export { IMAGE_ATTACHMENT_LIMITS } from "../../attachments/image.ts";

export const CHILD_TOOL_APPROVAL_TIMEOUT_MS = 60_000;

export const MAX_PEER_HOP = 3;

export const MAX_PEER_WAKES_PER_WINDOW = 6;

export const PEER_WAKE_WINDOW_MS = 60_000;

export interface RegisteredAgentSummary {
    readonly id: string;
    readonly name?: string;
    readonly workspace: string;
    readonly chat?: true;
    readonly session_path: string;
    readonly kind: RegisteredAgentKind;
    readonly status: RegisteredAgentStatus;
    readonly live: boolean;
    readonly archived?: boolean;
    readonly worker_pid?: number;
    readonly supervisor_pid?: number;
    readonly title?: string;
    readonly has_user_content?: boolean;
    /** Clients attached to this conversation. Absent when none is. */
    readonly attached_clients?: number;
    readonly updated_at?: string;
    readonly parent_id?: string;
    readonly forked_from?: string;
    readonly size_bytes?: number;
    readonly background_commands?: number;
    readonly created_at?: string;
    readonly facts?: SessionFacts;
    readonly imported_from?: ImportedSessionSummary;
}

export interface ImportedSessionSummary {
    readonly tool: SessionImportTool;
    readonly source_session_id: string;
    readonly source_started_at: string;
    readonly message_count: number;
    readonly last_message_id: string;
}

export function importedSessionSummary(
    header: SessionHeader,
): { readonly imported_from?: ImportedSessionSummary } {
    const provenance = header.importedFrom;
    if (provenance === undefined) return {};
    return {
        imported_from: {
            tool: provenance.tool,
            source_session_id: provenance.sourceSessionId,
            source_started_at: provenance.sourceStartedAt,
            message_count: provenance.messageCount,
            last_message_id: provenance.lastMessageId,
        },
    };
}

export interface AgentRegistryOptions {
    readonly forgetRestartRecords?: (id: string) => void | Promise<void>;
    readonly hostLog?: HostLog;
    readonly sandbox?: CommandSandbox & SandboxInspector;
    readonly processObservations?: ManagedProcessObservationHandlers;
    // Flag directory read on every turn start; see src/host/session-block.ts.
    readonly sessionBlockDirectory?: string;
    /** True while a host stop holds new turns. */
    readonly turnsHeld?: () => boolean;
    readonly turnStartRefusal?: (sessionId: string) => string | undefined;
    readonly onTurnFinished?: (payload: TurnFinishedHookPayload) => void;
    readonly onSessionUpdated?: (payload: SessionUpdatedHookPayload) => void;
    readonly onPreCompact?: (payload: PreCompactHookPayload) => void;
    readonly onContextSizeTrigger?: (payload: ContextSizeTriggerHookPayload) => void;
    /** Configured window fractions, read on every measurement so a config change applies live. */
    readonly contextSizeLevels?: () => readonly number[];
    readonly onSessionEnd?: (payload: SessionEndHookPayload) => void;
    readonly onSubagentFinished?: (payload: SubagentFinishedHookPayload) => void;
    // Sessions that close_subagent or a trash reaped, which have no caller to report them to the host.
    readonly onSessionsClosed?: (members: readonly ClosedMember[]) => Promise<void>;
    readonly modelMiddleware?: readonly import("../../sdk/model-middleware.ts").SourcedModelMiddleware[];
    /** Listed prices for sessions with a spend limit. Absent leaves reported and built-in prices. */
    readonly modelPrices?: ModelPriceSource;
    readonly createAdapter: (
        provider?: string,
        repoRoot?: string,
        captureFailedRequest?: FailedRequestCapture,
    ) => ModelAdapter;
    readonly createFailedRequestCapture?: (
        sessionId: string,
    ) => FailedRequestCapture;
    readonly credentialFingerprint?: (provider: string) => string | undefined;
    readonly workerAdapterSpec?: (context: {
        readonly provider: string;
        readonly repoRoot: string;
        readonly sessionId: string;
    }) => WorkerAdapterSpec;
    readonly maxConcurrentWorkers?: number;
    readonly provider?: string;
    readonly customProviderIds?: () => readonly string[];
    readonly model: string;
    readonly reasoningEffort?: ModelReasoningEffort;
    readonly approvalMode: ApprovalMode;
    readonly maxConcurrentBackgroundAgents?: number;
    readonly modelFallback?: ModelFallbackPolicy;
    readonly createEffortPool?: (repoRoot: string) => EffortPool;
    readonly reviewer?: ToolReviewerSettings;
    readonly readReviewer?: () => ToolReviewerSettings | undefined;
    readonly reviewers?: Readonly<Record<string, ToolReviewerSettings>>;
    readonly reviewLog?: ReviewLog;
    readonly writeReviewer?: (
        reviewer: ToolReviewerSettings | null,
    ) => unknown;
    readonly permissionModes?: Readonly<Record<string, PermissionMode>>;
    readonly permissionRules?: readonly PermissionRule[];
    readonly registeredAgents?: readonly AgentDefinition[];
    readonly sessionIdentity?: SessionIdentityProvider;
    readonly reserveSessionIdentity?: (
        sessionId: string,
        key: string,
    ) => Promise<"reserved" | "owned" | "taken">;
    readonly compaction?: ResolvedCompactionProfile;
    readonly compactionModels?: readonly VeraCatalogModel[];
    readonly compactionOverrides?: CompactionOverrides;
    readonly toolResults?: ToolResultLimits;
    readonly readToolOptions?: () => Readonly<Record<string, unknown>>;
    readonly permissionPreferences?: Pick<PermissionPreferenceStore, "list" | "add" | "remove">;
    readonly prepareModelCatalog?: () => Promise<void>;
    readonly beforeModelTerminal?: (
        workspace: string,
        request: import("../../model/types.ts").ModelRequest,
        event: import("../../model/types.ts").ModelStreamEvent,
        contentStarted: boolean,
    ) => Promise<void>;
    readonly readAvailableModels?: () => readonly SuggestedModel[];
    readonly refreshAvailableModels?: () => readonly SuggestedModel[];
    readonly refreshableProviders?: () => readonly string[];
    readonly providerCatalogs?: () => readonly ProviderCatalogState[];
    /** Asks a provider for its model list now, past whatever age the snapshot would otherwise be trusted for, and returns the replacement list. */
    readonly refreshCatalog?: (
        provider: string,
    ) => Promise<readonly SuggestedModel[] | CatalogRefreshRefusal | undefined>;
    readonly readPool?: (repoRoot?: string) => readonly PooledModel[];
    readonly sessionPathForId?: (agentId: string) => string;
    readonly eventLogPathForId?: (agentId: string, cwd: string) => string;
    readonly modelFailureLedger?: ModelFailureLedger;
    readonly updateModelDefaults?: (settings: ModelTurnSettings) => unknown;
    readonly contextLimit?: () => number | undefined;
    /** The coordinator ceiling from `projects.coordinator_context_limit`, in tokens; absent means the 400000 default. */
    readonly coordinatorContextLimit?: () => number | undefined;
    readonly updateContextLimit?: (limit: number | null) => unknown;
    /** Writes `projects.coordinator_context_limit`; used when a coordinator session's Context row changes. */
    readonly updateCoordinatorContextLimit?: (limit: number | null) => unknown;
    readonly configuredOverrides?: () => ConfiguredOverrides;
    /** Names of the MCP servers the config declares, connected or not. */
    readonly readMcpServerNames?: () => readonly string[];
    readonly updateOverrides?: (patch: HostOverrideSettingsPatch) => unknown;
    readonly admitToPool?: (
        entry: { readonly provider: string; readonly model: string },
        onStep: (step: {
            readonly step: string;
            readonly label: string;
            readonly status: "running" | "passed" | "failed" | "skipped";
            readonly detail?: string;
        }) => void,
        options?: { readonly verify?: boolean },
    ) => Promise<{
        readonly verdict: PoolAdmissionVerdict;
        readonly reason?: string;
        readonly statusCode?: number;
    }>;
    readonly removeFromPool?: (
        entry: { readonly provider: string; readonly model: string },
    ) => unknown;
    readonly namePoolEntry?: (
        entry: { readonly provider: string; readonly model: string },
        name: string | null,
        repoRoot: string,
    ) => boolean | Promise<boolean>;
    readonly movePoolEntry?: (
        entry: { readonly provider: string; readonly model: string },
        delta: number,
        repoRoot: string,
    ) => boolean | Promise<boolean>;
    readonly updateApprovalDefault?: (mode: ApprovalMode) => unknown;
    readonly trashSessionArtifacts?: (artifacts: SessionArtifacts) => Promise<void>;
    readonly extensionTools?: readonly RegisteredTool[];
    /** Calls one of the projects extension's requests from the host that runs the session. */
    readonly projectRequest?: (
        name: string,
        payload: import("../../sdk/json.ts").JsonValue,
        signal: AbortSignal,
    ) => Promise<import("../../sdk/json.ts").JsonValue>;
    /** Called after a project gains a session, so an attached client can open it without polling. */
    readonly onProjectSessionAdded?: (projectId: string, sessionId: string, title: string) => void;
    readonly extensionToolsForSession?: (
        sessionId: string,
        isActive: () => boolean,
    ) => readonly RegisteredTool[];
    readonly trustNotices?: {
        readonly tools: ReadonlyMap<string, string>;
        readonly store: TrustNoticeStore;
    };
    readonly workerExtensions?: () => readonly VeraExtensionConfig[];
    /** Extension fields the running host loaded at startup; read when a client attaches. */
    readonly readExtensionConfigDrift?: () => readonly ExtensionConfigChange[];
    readonly loadContextualContributions?: (
        instructionRoot: InstructionRoot,
        allowedSkills?: readonly string[],
        context?: ContextualContributionContext,
    ) => Promise<readonly PromptContribution[]>;
    readonly disabledPromptContributions?: readonly string[];
    readonly promptContributionOrder?: readonly string[];
    /**
     * The turn-shaping settings the config decides on its own. Spread into
     * every session policy, so a new one needs no further wiring here.
     */
    readonly readConfiguredTurnPolicy?: () => ConfiguredTurnPolicy;
    readonly createToolHooks?: () => ToolHooks;
    readonly prepareModelRequest?: (
        context: { readonly sessionId: string; readonly workspace: string },
    ) => PrepareModelRequest;
    readonly subagentModel?: SpawnModelDefault;
    readonly readPolicy?: (repoRoot?: string) => SubagentPoolPolicy;
    readonly cacheDir?: string;
    /** The catalog options in force now, so a setup draft is read before it is saved. */
    readonly catalogOptions?: () => EffectiveCatalogOptions;
    readonly home?: string;
    readonly inboxDelivery?: InboxDeliveryCoordinator;
    /** The extensions included with Vera. Only tests give it, to stand in an included session supervisor. */
    readonly includedExtensions?: () => readonly IncludedExtension[];
    readonly inboxActorForSession?: (agentId: string) => string | null;
}

export interface ClosedMember {
    readonly id: string;
    readonly sessionPath: string;
}

export interface CloseAgentTreeResult {
    // "busy": a trash holds the tree, so nothing was closed.
    readonly status: "closed" | "not_found" | "busy";
    readonly sessionRetained: boolean;
    // Every member the close reaped, including one that registered while it waited. Ephemeral sessions are left out: their files are removed.
    readonly closed: readonly ClosedMember[];
}

export interface CloseDescendantNotOwnedResult {
    readonly status: "not_owned";
    readonly sessionRetained: boolean;
}

export type CloseDescendantTreeResult =
    | CloseAgentTreeResult
    | CloseDescendantNotOwnedResult;

export interface CreateRegisteredAgentOptions {
    readonly id?: string;
    /** Set only by the host for an id it minted with `mintSessionId`; the session is then named by that id. */
    readonly hostMintedId?: boolean;
    /** The projects role for a session the host starts on a project's behalf. */
    readonly projectRole?: SessionProjectRole;
    /** Selects this agent before the first prompt, for sessions the host starts itself. */
    readonly agentName?: string;
    /** The session name to write, for sessions the host starts itself. */
    readonly title?: string;
    /** Selected after agentName, so an explicit model wins over the agent's default pair. A library name or provider/model. */
    readonly model?: string;
    /** Selected after model. Refused when the model does not publish it. */
    readonly effort?: string;
    /** Omitted for a chat: the session works in its own folder beside the session file. */
    readonly workspace?: string;
    readonly sessionPath?: string;
    readonly eventLogPath?: string;
    readonly ephemeral?: boolean;
    readonly startupProfile?: StartupProfile;
    /** Window sessions only. Written to the session header, so it cannot change after creation. */
    readonly notesOffer?: true;
    /** Absolute directories the session may write to beyond its workspace. Fixed at creation. */
    readonly writeRoots?: readonly string[];
    /** Absolute directories the session may read as if they were inside its workspace. Fixed at creation. */
    readonly readRoots?: readonly string[];
    /** Set for a session with nobody to answer its questions. Fixed at creation. */
    readonly unattended?: SessionUnattended;
    /** Work limits for the session and its subagents. Fixed at creation. */
    readonly limits?: SessionLimits;
    /** The mode this agent starts in, when it must not be the host default. It is written to the session like any other approval-mode change, so a client that resumes the session later… */
    readonly approvalMode?: ApprovalMode;
}

export interface ResumeRegisteredAgentOptions {
    readonly sessionPath: string;
    readonly eventLogPath?: string;
    readonly ownershipTransfer?: boolean;
}

export interface BranchRegisteredAgentOptions {
    readonly sourceId: string;
    readonly position: "before" | "at";
    readonly entryId?: string;
    readonly id?: string;
    readonly hostMintedId?: boolean;
    readonly sessionPath?: string;
    readonly eventLogPath?: string;
    readonly ephemeral?: boolean;
    readonly approvalMode?: ApprovalMode;
    readonly initialMessages?: readonly UserMessage[];
    readonly hideInheritedMessages?: boolean;
    readonly signal?: AbortSignal;
    readonly deferPublication?: boolean;
}

export interface BranchedRegisteredAgent {
    readonly agent: ResidentAgent;
    readonly prompt?: UserMessage;
}

export type RenameSessionOutcome =
    | { readonly status: "renamed"; readonly name: string | null }
    | { readonly status: "invalid" | "busy" | "not_found" | "failed" };

export function resolveInstructionRoot(workspace: string): InstructionRoot {
    const remembered = instructionRoots.get(workspace);
    if (remembered !== undefined) {
        return remembered;
    }
    const resolved = readInstructionRoot(workspace);
    instructionRoots.set(workspace, resolved);
    return resolved;
}

export const instructionRoots = new Map<string, InstructionRoot>();

export function readInstructionRoot(workspace: string): InstructionRoot {
    try {
        const command = hostGit(workspace, ["rev-parse", "--git-common-dir"]);
        const git = spawnSync("git", command.args, {
            cwd: workspace,
            env: command.env,
            encoding: "utf8",
            ...backgroundWindowsSpawnOptions(),
        });
        const output = git.status === 0 ? git.stdout.trim() : "";
        if (output.length > 0) {
            return {
                path: dirname(resolve(workspace, output)),
                source: "git",
            };
        }
    } catch {
    }
    return { path: workspace, source: "workspace" };
}

export function sameWorkspace(
    left: RegisteredAgentEntry,
    right: RegisteredAgentEntry,
): boolean {
    return workspaceKey(left.agent.workspace) === workspaceKey(right.agent.workspace);
}

export function entryStatus(entry: RegisteredAgentEntry): RegisteredAgentStatus {
    return entry.failure !== undefined
        ? "failed"
        : entry.agent.closed
            ? "closed"
            : entry.completed && entry.agent.reportedStatus === "idle"
                ? "completed"
                : entry.agent.reportedStatus;
}

/** Unattached idle leftovers stay live this long, then the host parks them. */
export const LIVE_IDLE_WINDOW_MS = 10 * 60 * 1_000;

export function parentMayAllowChildApproval(parent: RegisteredAgentEntry, request: ToolApprovalUiRequestUpdate["request"]): boolean {
    return parent.allowChildApprovals === true
        && request.restrictedChoices !== true
        && request.review?.decision !== "deny";
}

export function asyncChildStatus(entry: RegisteredAgentEntry, interrupted = false): "idle" | "working" | "waiting" | "finished" | "failed" | "interrupted" | "unavailable" {
    if (entry.agent.closed) return "unavailable";
    if (entry.agent.failed || entry.failure !== undefined) return "failed";
    if (entry.agent.status !== "idle") return entry.agent.status;
    if (entry.pendingAsyncTurns) return "idle";
    if (entry.interrupted ?? interrupted) return "interrupted";
    return entry.completed ? "finished" : "idle";
}

export function entryIsLive(entry: RegisteredAgentEntry): boolean {
    return !entry.agent.closed
        && !entry.agent.failed
        && entry.failure === undefined;
}

export function participantLabel(entry: RegisteredAgentEntry): string {
    const identity = entry.identity?.name ?? entry.agent.id;
    const title = entry.store.name();
    return title === undefined ? identity : `${title} (${identity})`;
}

export function entryUpdatedAt(entry: RegisteredAgentEntry): string {
    return entry.store.agentFailure()?.timestamp
        ?? entry.store.latestMessageTimestamp()
        ?? entry.store.header.timestamp;
}

export interface GitRosterFacts {
    readonly repository: string | null;
    readonly git_common_directory: string | null;
    readonly worktree: string;
    readonly branch: string | null;
    readonly head: string | null;
    // The four below are left out when git could not say, and the reason is given instead.
    readonly dirty?: boolean;
    readonly changed_files?: readonly string[];
    readonly changed_file_count?: number;
    readonly changed_files_truncated?: boolean;
    readonly changes_unavailable?: string;
}

export const MAX_ROSTER_CHANGED_FILES = 200;

export function gitRosterFacts(workspace: string): GitRosterFacts {
    const worktree = gitOutput(workspace, ["rev-parse", "--show-toplevel"]);
    const common = gitOutput(workspace, ["rev-parse", "--git-common-dir"]);
    if (worktree === undefined || common === undefined) {
        return {
            repository: null,
            git_common_directory: null,
            worktree: workspace,
            branch: null,
            head: null,
            dirty: false,
            changed_files: [],
            changed_file_count: 0,
            changed_files_truncated: false,
        };
    }
    const commonDirectory = resolve(workspace, common);
    return {
        repository: dirname(commonDirectory),
        git_common_directory: commonDirectory,
        worktree,
        branch: gitOutput(workspace, ["branch", "--show-current"]) || null,
        head: gitOutput(workspace, ["rev-parse", "HEAD"]) ?? null,
        ...gitChangeFacts(workspace),
    };
}

function gitChangeFacts(workspace: string): Partial<GitRosterFacts> {
    const statusArgs = ["status", "--porcelain=v1", "--untracked-files=all"];
    const status = gitOutput(workspace, statusArgs, false);
    if (status === undefined) return { changes_unavailable: whyNoStatus(workspace, statusArgs) };
    const tracked = nulList(gitOutput(workspace, [
        "diff",
        "--name-only",
        "-z",
        "HEAD",
    ], false));
    const untracked = nulList(gitOutput(workspace, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
    ], false));
    const fallback = status.split("\n")
        .filter((line) => line.length >= 4)
        .map((line) => line.slice(3));
    const changed = [...new Set(
        tracked.length + untracked.length > 0 ? [...tracked, ...untracked] : fallback,
    )].sort();
    return {
        dirty: status.length > 0,
        changed_files: changed.slice(0, MAX_ROSTER_CHANGED_FILES),
        changed_file_count: changed.length,
        changed_files_truncated: changed.length > MAX_ROSTER_CHANGED_FILES,
    };
}

function whyNoStatus(workspace: string, args: readonly string[]): string {
    try {
        hostGit(workspace, args);
    } catch (error) {
        if (error instanceof DiffUnavailable) return error.message;
    }
    return "git status failed";
}

export function gitOutput(
    workspace: string,
    args: readonly string[],
    trim: boolean = true,
): string | undefined {
    try {
        const command = hostGit(workspace, ["-c", "core.fsmonitor=false", ...args]);
        const result = spawnSync("git", command.args, {
            cwd: workspace,
            env: command.env,
            encoding: "utf8",
            maxBuffer: 4 * 1024 * 1024,
            timeout: 2_000,
            ...backgroundWindowsSpawnOptions(),
        });
        if (result.status !== 0) return undefined;
        return trim ? result.stdout.trim() : result.stdout;
    } catch {
        return undefined;
    }
}

export function nulList(value: string | undefined): string[] {
    return value === undefined
        ? []
        : value.split("\0").filter((item) => item.length > 0);
}

export function toolError(output: string): ToolOutput {
    return { kind: "output", output, isError: true };
}

export function closeSubagentOutput(result: CloseSubagentResult): ToolOutput {
    return {
        kind: "output",
        output: JSON.stringify(result),
        isError: !result.closed,
    };
}

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export async function resolveAgentWorkspace(workspace: string): Promise<string> {
    try {
        return await realpath(workspace);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") {
            throw new UserFacingError(
                `Session workspace is unavailable: ${workspace}`,
            );
        }
        throw error;
    }
}

export function acknowledgeAfterCommit(seq: number): CommitEffect {
    return { key: "inbox.acknowledge", data: { seq } };
}

export function genericInboxResult(entry: InboxEntry): Record<string, unknown> {
    const payload = boundedUtf8(entry.payload, 24 * 1024);
    return {
        message_id: entry.seq,
        source: entry.source,
        kind: entry.kind,
        actor: entry.actor,
        session: entry.session,
        address: entry.address,
        payload: payload.text,
        payload_truncated: payload.truncated,
        complete: true,
    };
}

export function boundedUtf8(
    value: string,
    maxBytes: number,
): { readonly text: string; readonly truncated: boolean } {
    if (encodedStringBytes(value) <= maxBytes) {
        return { text: value, truncated: false };
    }
    let text = "";
    let bytes = 0;
    for (const character of value) {
        const next = encodedStringBytes(character);
        if (bytes + next > maxBytes) break;
        text += character;
        bytes += next;
    }
    return { text, truncated: true };
}

export function encodedStringBytes(value: string): number {
    return Buffer.byteLength(JSON.stringify(value), "utf8") - 2;
}

export function normalizeSessionName(
    name: string | null,
): string | null | undefined {
    if (name === null) {
        return null;
    }
    const trimmed = name.trim();
    return trimmed.length === 0
            || trimmed.includes("\0")
            || Buffer.byteLength(trimmed, "utf8") > 200
        ? undefined
        : trimmed;
}

export async function renameStoredSession(
    sessionPath: string,
    name: string | null,
): Promise<RenameSessionOutcome> {
    const requested = normalizeSessionName(name);
    if (requested === undefined) {
        return { status: "invalid" };
    }
    try {
        const store = await SessionStore.open(sessionPath);
        await store.appendName(requested);
        return { status: "renamed", name: store.name() ?? null };
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT"
            ? { status: "not_found" }
            : { status: "failed" };
    }
}

export interface InheritedAgentSettings {
    readonly approvalMode: ApprovalMode;
    readonly modelSettings?: ModelTurnSettings;
    readonly parentId?: string;
    readonly delegation?: SessionDelegation;
    // Copied from the parent header; the child does not revalidate the directories.
    readonly writeRoots?: readonly string[];
    readonly readRoots?: readonly string[];
    readonly addedFolders?: readonly string[];
    readonly unattended?: SessionUnattended;
    readonly limits?: SessionLimits;
    // Already narrowed by the parent.
    readonly selectedAgent?: AgentSnapshot;
    /** The parent session's unavailable tool names, carried into the child's offer. */
    readonly unavailableTools?: readonly string[];
}

export function samePair(
    left: ModelTurnSettings,
    right: ModelTurnSettings,
): boolean {
    return left.model === right.model
        && (left.provider ?? "") === (right.provider ?? "")
        && left.reasoningEffort === right.reasoningEffort;
}

export const RESUME_SELECT_REQUEST_ID = "resume";

export interface BoundSessionIdentity extends SessionIdentity {
    readonly env: Readonly<Record<string, string>>;
}

export interface SessionBlockControl {
    confirmBlock(timeoutMs: number): Promise<boolean>;
    releaseBlock(timeoutMs: number): Promise<boolean>;
}

export interface RegisteredAgentEntry {
    readonly agent: ResidentAgent;
    readonly store: SessionStore;
    readonly kind: RegisteredAgentKind;
    readonly ephemeral: boolean;
    pendingPublication: boolean;
    readonly identity?: BoundSessionIdentity;
    readonly events: EngineEventBus;
    readonly adapter?: ProviderRoutingAdapter;
    readonly eventLogPath?: string;
    readonly parentId?: string;
    modelSettings: HostModelCatalogSettings;
    setupFallback?: { readonly provider: boolean; readonly model: boolean };
    /** The level the last settings change asked for when it had to be coerced. Held beside the settings rather than inside them because it describes the request, not the choice, and mu… */
    requestedReasoningEffort?: ModelReasoningEffort;
    approvalMode: ApprovalMode;
    selectedAgent?: AgentSnapshot;
    /** The role fixed when the session started or migrated on resume. */
    projectRole?: SessionProjectRole;
    inbound?: InboundCommandRouter;
    /** A next-step message was stored for a running turn with no client; the next attach wakes for it if unread. */
    messageAwaitingClient?: boolean;
    /** Holds a stopped session until its stop notice is stored, or until a prompt if it never is. */
    stopping?: boolean;
    // The user pressed Stop after the supervisor did, so the supervisor's message no longer restarts.
    userStopped?: boolean;
    /** A prompt or release arrived after the running stop was requested. */
    userActedSinceStop?: boolean;
    /** A stop notice that no longer holds the session, because the user had already moved on. */
    liftedStopNotice?: string;
    /** The supervisor is stopping the session now. */
    stopInProgress?: boolean;
    workerOwnerRouter?: InboundCommandRouter;
    /** Settles once the loop listens for events, so a question raised after it reaches the client. */
    readonly loopReady: Promise<void>;
    readonly markLoopReady: () => void;
    loopServices?: RunHeadlessLoopServices;
    syncedSourceEntryId?: string | null;
    inbox?: InboxDeliverySession;
    peerHop: number;
    peerWakes: number[];
    run: Promise<void>;
    worker?: WorkerHandle;
    backgroundCommands?: number;
    backgroundCommandsOldestStartedAt?: number;
    backgroundCommandsChangedAt?: number;
    /** Block confirmation for a session that runs in the host process; a worker uses its handle. */
    blockControl?: SessionBlockControl;
    /** True while a block file holds an in-process session. */
    blockHeld?: () => boolean;
    /** Set for a session created with limits. */
    readonly limits?: SessionLimitMeter;
    // Set while a stop cut holds the in-process turn; cleared once its turn has ended.
    cutReason?: string;
    completed: boolean;
    interrupted?: boolean;
    allowChildApprovals?: boolean;
    pendingAsyncTurns: number;
    resumeAsyncQueueOnMessage?: boolean;
    interruptPending?: boolean;
    followupAfterInterrupt?: boolean;
    pendingCompletionDeliveries: number;
    completionDeliveryTail?: Promise<void>;
    completionSequence: number;
    failure?: unknown;
    closeFailure?: unknown;
    releasingForTransfer?: boolean;
    /** Set once session_end has been announced, so racing closes report it once. */
    sessionEnded?: boolean;
    /** The last session_updated payload sent, as JSON. */
    lastSessionUpdate?: string;
    /** The config inputs behind the last state pushed to this entry's worker. */
    pushedStateKey?: string;
    spawnSubagent?: SpawnSubagent;
}

export interface PendingSubagentLaunch {
    readonly id: string;
    readonly request: MissingSubagentConfigurationRequest;
    readonly context: ToolEffectContext;
    readonly signal: AbortSignal;
    readonly resolve: (resolution: SpawnModelResolution) => void;
    settled: boolean;
    onAbort?: () => void;
}

export interface PendingSubagentConfigurationBatch {
    readonly id: string;
    readonly entryId: string;
    readonly actions: PendingSubagentLaunch[];
    readonly abort: AbortController;
    scheduled: boolean;
    processing: boolean;
}
