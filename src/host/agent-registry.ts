import type { HostOverrideSettingsPatch } from "./tool-settings-request.ts";
import { ToolHooks } from "../engine/hooks.ts";
import { offerableTools } from "../tools/execute.ts";
import { clearCutHaltWhenIdle } from "./cut-release.ts";
import { modelSelectionCleared } from "./model-catalog-settings.ts";
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, readdir, realpath, rm, rmdir, unlink } from "node:fs/promises";
import { tmpdir, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { EngineEventBus } from "../engine/events.ts";
import type { WorkAgentFacts, WorkScheduleFacts } from "./work-index.ts";
import type { ContextualContributionContext, PromptContribution } from "../engine/prompt-contributions.ts";
import type { PoolAdmissionVerdict } from "../engine/events.ts";
import { BUILT_IN_PERMISSION_MODE_NAMES, type ApprovalMode } from "../engine/permissions.ts";
import { ProviderUnavailableError, UserFacingError } from "../user-facing-error.ts";
import { applyCreateModelRequest } from "./agent-registry/create-model.ts";
import { chatFolderPath } from "../store/chat-folder.ts";
import { isModelReasoningEffort, startingReasoningEffort, type ModelSettingsPatch, type ModelTurnSettings } from "../engine/model-settings.ts";
import type { EffectiveCatalogOptions } from "../model/catalog.ts";
import { runHeadlessLoop } from "../engine/run-turn.ts";
import { sessionScratchDir } from "../session-scratch.ts";
import type { RunHeadlessLoopData, RunHeadlessLoopServices } from "../engine/loop-services.ts";
import { BUNDLED_COMPACTION_STRATEGIES, bindCompaction } from "../engine/compaction-binding.ts";
import type { ResolvedCompactionProfile, VeraCatalogModel } from "../config/model-catalog.ts";
import { createSubagentSpawner, subagentEffectApplier, type MissingSubagentConfigurationRequest, type SpawnModelResolution } from "../engine/subagent.ts";
import {
    type CompactionUpdate,
    type ToolApprovalUiRequestUpdate,
    type TurnFinishedUpdate,
} from "../engine/protocol.ts";
import { DEFAULT_MAX_CONCURRENT_CHILD_AGENTS, validChildAgentLimit } from "../engine/agent-limits.ts";
import type { ToolReviewerSettings } from "../engine/reviewer.ts";
import type { InboundCommandRouter } from "../engine/inbound-command-router.ts";
import type { ReviewerModelDefault, ReviewerSettingsPatch } from "../engine/model-settings.ts";
import { isCatalogRefreshRefusal, type CatalogRefreshRefusal } from "./catalog-refresh-refusal.ts";
import type { ModelReasoningEffort, StopCause } from "../model/types.ts";
import type { SuggestedModel } from "../model/suggested-model.ts";
import { admittedEffortIds, availableModelsWithLevels, knownReasoningEfforts, type PooledModel } from "../model/catalog-view.ts";
import { projectTranscript } from "../engine/protocol.ts";
import type { AgentInboxEffect, AgentSendEffect, AppliedToolEffectOutput, ApplyCommittedToolEffect, ApplyToolEffect, CloseSubagentEffect, MessageSubagentEffect, NotifyParentEffect, RegisteredTool, SpawnAsyncSubagentEffect, ToolEffect, ToolEffectContext, ToolOutput } from "../tools/types.ts";
import { toolOpenToAgent } from "../tools/agent-scope.ts";
import { agentToolList, mergeUnavailableTools, unavailableTools } from "../tools/availability.ts";
import { onDemandTools } from "../tools/on-demand.ts";
import { toolInventory } from "./agent-registry/tool-inventory.ts";
import { ManagedProcessRegistry } from "../tools/process-runtime.ts";
import { SessionStore, defaultSessionPath, sessionIsSubagent, type SessionDeliveryEntry, type SessionSettingOrigin } from "../store/session-store.ts";
import type { SessionProjectRole } from "../store/session-metadata.ts";
import { findCatalogAgent, loadAgentCatalog, type AgentCatalog } from "../agents/catalog.ts";
import { type AgentDefinition } from "../agents/definition.ts";
import { agentAllowsTool, agentSnapshotDrift, resolveAgentSnapshot, type AgentSnapshot } from "../agents/snapshot.ts";
import type { InboxEntry, InboxEntryInput } from "../store/inbox.ts";
import type { EmittedScheduleRun } from "../scheduler/types.ts";
import { copySessionMessageAttachments, createSessionBranch } from "../store/session-branch.ts";
import { disabledContributionsForProfile } from "../startup-profile.ts";
import { loopCompactionState, type LoopState } from "../engine/host-protocol.ts";
import type { VeraConfig, VeraExtensionConfig } from "../config.ts";
import {
    EXTENSION_CONFIG_NOTICE_KEY,
    extensionConfigNoticeText,
    type ExtensionConfigChange,
} from "./extension-config-watch.ts";
import { loadCustomizationCatalog } from "../customize/catalog.ts";
import { readPluginCatalog, type PluginCatalog } from "../plugins/catalog.ts";
import type { ExtensionMessageDelivery } from "../extensions/host-services.ts";
import type { SessionCaller } from "../extensions/session-supervisor.ts";
import type { SessionIdentity, SessionIdentityProvider, VeraInvestigateResult, VeraSessionSendOutcome, VeraSessionStopOutcome, VeraSessionTitleOutcome } from "../sdk/extensions.ts";
import { preCompactPayload } from "./agent-registry/pre-compact.ts";
import { applyProjectThreadEffect, isProjectThreadEffect } from "./agent-registry/project-threads.ts";
import { onProjectThreadTurnFinished, type ProjectReportCarried } from "./agent-registry/project-thread-wake.ts";
import { applyProjectDescriptionEffect, isProjectDescriptionEffect } from "./agent-registry/project-description.ts";
import { contextSizeLevelBaseline, createContextSizeLevelTracker } from "./agent-registry/context-size-levels.ts";
import { contextSizeLevelPayload, contextSizeTriggerPayload } from "./agent-registry/context-size-trigger.ts";
import type { SessionEndReason } from "../sdk/hooks.ts";
import { turnFinishedPayload } from "./agent-registry/turn-finished.ts";
import { nameSessionOnFirstTurn } from "./titles/name-session.ts";
import { changedSessionUpdate } from "./agent-registry/session-updated.ts";
import type { InboxAdmissionCandidate, InboxAdmissionDecision } from "./inbox-delivery.ts";
import {
    ImageAttachmentService,
    sessionAttachmentName,
    readSessionImage,
} from "../attachments/service.ts";
import { type SkillCommandCatalog, type SkillInvocationDecision } from "../skills/commands.ts";
import { skillFileRefusal } from "../skills/file-check.ts";
import { startWorker, type WorkerHandle, type WorkerOutcome } from "./worker/handle.ts";
import type { WorkerAdapterSpec } from "./worker/start.ts";
import { createFailedRequestCapture } from "../providers/failed-request-capture.ts";
import { type AgentAttachment, ResidentAgent } from "./resident-agent.ts";
import { type StopWaitTarget, TURNS_HELD_REFUSAL } from "./stop-when-idle.ts";
import { historyPageAroundFromStore, historyPageFromStore, overviewFromStore } from "./history-page.ts";
import { trashSessionArtifacts, type SessionArtifacts } from "./session-trash.ts";
import { PEER_MESSAGE_KIND, VERA_INBOX_SOURCE, parsePeerMessage, type PeerMessagePayload } from "./local-participation.ts";

import { sessionFolderControl } from "./session-folders.ts";
import { IMAGE_ATTACHMENT_LIMITS, resolveInstructionRoot, type RegisteredAgentKind, type RegisteredAgentSummary, type AgentRegistryOptions, type CloseAgentTreeResult, type CloseDescendantTreeResult, type ClosedMember, type CreateRegisteredAgentOptions, type ResumeRegisteredAgentOptions, type BranchRegisteredAgentOptions, type BranchedRegisteredAgent, type RenameSessionOutcome, type InheritedAgentSettings, type BoundSessionIdentity, type RegisteredAgentEntry, type PendingSubagentLaunch, type PendingSubagentConfigurationBatch } from "./agent-registry/support.ts";
import { ReportedWorkerFailure, supportedModelSettings, routedOneshot, delegatedSubagentPolicy } from "./agent-registry/helpers.ts";
import * as registryLifecycle from "./agent-registry/lifecycle.ts";
import * as registryMove from "./agent-registry/move.ts";
import type { MoveSessionInput, MoveSessionOutcome } from "./agent-registry/move.ts";
import { askSession, sessionModelAdapter, type SessionAskCall, type SessionAskResult } from "./agent-registry/ask.ts";
import { investigateSession, type SessionInvestigateCall } from "./agent-registry/investigate.ts";
import * as registrySettings from "./agent-registry/settings.ts";
import * as registrySelect from "./agent-registry/select.ts";
import { listFolderCustomizations, type FolderCustomizations } from "./agent-registry/folder-customizations.ts";
import { readToolSettings, subagentDefinitions } from "./agent-registry/tool-settings-list.ts";
import type { ToolSettings } from "./tool-settings.ts";
import * as registryRoster from "./agent-registry/roster.ts";
import type { PeerCaller, PeerRosterEntry, PeerSessionServices, StoredPeerSessions } from "./agent-registry/peer-services.ts";
import type { SubagentAdmission, SubagentSessionServices } from "./agent-registry/subagent-services.ts";
import * as registrySubagent from "./agent-registry/subagent.ts";
import { applyConfigDefaults } from "./pool/config-defaults.ts";
import { trustNoticeSubscriber } from "./trust-notice.ts";
import { blockedSessionMessage, isSessionBlockedSync } from "./session-block.ts";
import { createSessionBlockLatch, type SessionBlockLatch } from "./session-block-latch.ts";
import { SessionLimitMeter } from "./session-limits.ts";
import type { SessionLimits } from "../store/session-limits.ts";
import { chargeParent } from "./agent-registry/subagent-endpoint.ts";
import { mediateReviewDecision } from "./review-decision-mediation.ts";
import { localReadSubagent } from "./agent-registry/read-subagent.ts";
import { localListSubagents, subagentListLimit } from "./agent-registry/list-subagents.ts";
import { localInterruptSubagent } from "./agent-registry/interrupt-subagent.ts";
import { localAnswerSubagentApproval } from "./agent-registry/answer-subagent-approval.ts";
import { ChildQuestionRouting } from "./agent-registry/child-question-routing.ts";
import { localAskParent, localAnswerSubagent } from "./agent-registry/child-question-effect.ts";

// A worker that does not confirm the cut in time keeps running; the cut reports it as failed.
const STOP_CUT_ACK_TIMEOUT_MS = 2000;

export interface RegistryOpenGuard {
    beginCreate(id: string, path?: string, parentId?: string): Promise<void>;
    beginResume(path: string): Promise<string>;
    end(id: string): void;
}

export * from "./agent-registry/support.ts";
export * from "./agent-registry/helpers.ts";

export class AgentRegistry {
    peerSessions: PeerSessionServices | undefined;
    storedPeers: StoredPeerSessions | undefined;
    subagentSessions: SubagentSessionServices | undefined;
    subagentAdmission: SubagentAdmission | undefined;
    openGuard: RegistryOpenGuard | undefined;
    /** Set by the routed host so a wake that carries a report advances the catch-up cursor. */
    markProjectReportCarried: ((carried: ProjectReportCarried) => Promise<void>) | undefined;
    shouldWakeStoredDelivery: ((id: string, delivery: SessionDeliveryEntry) => boolean) | undefined;
    readonly agents = new Map<string, RegisteredAgentEntry>();
    readonly childQuestions = new ChildQuestionRouting(this);
    readonly startingIds = new Set<string>();
    readonly trashingIds = new Set<string>();
    // Subset of trashingIds: the same gates apply, with a message that says a move is under way.
    readonly movingIds = new Set<string>();
    readonly deliveryTasks = new Set<Promise<void>>();
    readonly suppressedCompletionDeliveries = new WeakSet<
        RegisteredAgentEntry
    >();
    readonly closingCompletionRecipients = new WeakSet<SessionStore>();
    defaultModel: string;
    defaultProvider: string;
    defaultReasoningEffort: ModelReasoningEffort | undefined;
    defaultApprovalMode: ApprovalMode;
    reviewerSettings: ToolReviewerSettings | undefined;
    isClosed = false;
    readonly trashArtifacts: (artifacts: SessionArtifacts) => Promise<void>;
    readonly maxConcurrentBackgroundAgents: number;
    readonly startingBackgroundAgents = new Map<string, number>();
    readonly spawnNotices = new Map<string, string>();
    readonly pendingSubagentConfigurations = new Map<
        string,
        PendingSubagentConfigurationBatch[]
    >();
    /** The catalog options in force now: the registry's own when no setup draft is open, else the draft. */
    get catalog(): EffectiveCatalogOptions {
        return this.options.catalogOptions?.() ?? this.baseCatalog;
    }

    private readonly baseCatalog: EffectiveCatalogOptions;
    private readonly readAvailableModels: () => readonly SuggestedModel[];
    readonly rosterListeners = new Set<() => void>();
    readonly processRegistry: ManagedProcessRegistry;
    readonly options: AgentRegistryOptions;

    constructor(options: AgentRegistryOptions) {
        this.options = options;
        this.processRegistry = new ManagedProcessRegistry({
            ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
            ...options.processObservations,
            onLiveCountChanged: (id, count, oldestStartedAt) => {
                const entry = this.agents.get(id);
                if (entry !== undefined) {
                    entry.backgroundCommandsChangedAt = Date.now();
                    if (count === 0) delete entry.backgroundCommands;
                    else entry.backgroundCommands = count;
                    if (count === 0 || oldestStartedAt === undefined) delete entry.backgroundCommandsOldestStartedAt;
                    else entry.backgroundCommandsOldestStartedAt = oldestStartedAt;
                }
                this.notifyRosterChanged();
            },
        });
        this.reviewerSettings = options.reviewer;
        this.defaultModel = options.model;
        this.defaultProvider = options.provider ?? "unknown";
        this.defaultReasoningEffort = options.reasoningEffort;
        this.readAvailableModels = options.readAvailableModels ?? (() => []);
        this.defaultApprovalMode = options.approvalMode;
        this.maxConcurrentBackgroundAgents = validChildAgentLimit(
            options.maxConcurrentBackgroundAgents
                ?? DEFAULT_MAX_CONCURRENT_CHILD_AGENTS,
        );
        this.trashArtifacts = options.trashSessionArtifacts
            ?? trashSessionArtifacts;
        this.baseCatalog = options.cacheDir === undefined
            ? {}
            : { cacheDir: options.cacheDir };
    }

    get availableModels(): readonly SuggestedModel[] {
        return this.readAvailableModels();
    }

    modelsForClient(): readonly SuggestedModel[] {
        return registrySettings.modelsForClient(this);
    }

    isKnownProvider(provider: string): boolean {
        return registrySettings.isKnownProvider(this, provider);
    }

    async create(
        options: CreateRegisteredAgentOptions,
    ): Promise<ResidentAgent> {
        const id = options.id ?? registryLifecycle.mintSessionId(this);
        const path = options.ephemeral === true
            ? undefined
            : options.sessionPath ?? this.options.sessionPathForId?.(id) ?? defaultSessionPath(id);
        // Read before the create: a folder that was already there is not this create's to remove.
        const ownsFolder = path !== undefined
            && options.workspace === undefined
            && !(await pathExists(chatFolderPath(path)));
        const agent = await registryLifecycle.create(this, { ...options, id, hostMintedId: registryLifecycle.hasHostMintedId(options) });
        try {
            if (options.agentName !== undefined) {
                const selected = await this.applySelectedAgent(agent.id, options.agentName, { allowHidden: true });
                if (selected === undefined) {
                    throw new UserFacingError(`Agent "${options.agentName}" was not found.`);
                }
            }
            if (options.model !== undefined || options.effort !== undefined) {
                await applyCreateModelRequest(this, agent.id, options);
            }
            if (options.title !== undefined) {
                await this.updateSessionName(agent.id, options.title);
            }
        } catch (error) {
            await this.closeAgent(agent.id).catch(() => undefined);
            if (path !== undefined) await this.discardUnpromptedSession(path, ownsFolder);
            throw error;
        }
        return agent;
    }

    // A failed create has never run a prompt. SessionStore.create refuses an existing file, so the file
    // here is the one this create wrote. A chat folder is removed only when this create made it and it is empty.
    private async discardUnpromptedSession(path: string, ownsFolder: boolean): Promise<void> {
        await rm(path, { force: true }).catch(() => undefined);
        if (ownsFolder) await rmdir(chatFolderPath(path)).catch(() => undefined);
    }

    async closeAgent(
        id: string,
        reason?: SessionEndReason,
    ): Promise<"closed" | "not_found"> {
        return registryLifecycle.closeAgent(this, id, reason);
    }

    ownedTreeIds(id: string): readonly string[] {
        return registryLifecycle.ownedTreeIds(this, id);
    }

    /** The entry's own live count, the one its list row shows; undefined for an unknown id. */
    backgroundCommandCount(id: string): number | undefined {
        const entry = this.agents.get(id);
        return entry === undefined ? undefined : entry.backgroundCommands ?? 0;
    }

    async closeAgentTree(
        id: string,
        reason?: SessionEndReason,
    ): Promise<CloseAgentTreeResult> {
        return registryLifecycle.closeAgentTree(this, id, reason);
    }

    async releaseAgentTree(id: string): Promise<CloseAgentTreeResult> {
        return registryLifecycle.releaseAgentTree(this, id);
    }

    // The in-process session latches the flag as a worker does; the router takes the halt once it is ready.
    createInProcessBlockLatch(entry: RegisteredAgentEntry): SessionBlockLatch | undefined {
        const directory = this.options.sessionBlockDirectory;
        if (directory === undefined) return undefined;
        const latch = createSessionBlockLatch({
            directory,
            sessionId: entry.store.header.id,
            onLatched: (reason) => this.haltInProcess(entry, reason),
            onReleased: () => this.clearInProcessHalt(entry),
        });
        entry.blockHeld = () => latch.check() !== undefined;
        entry.blockControl = {
            confirmBlock: async () => latch.check() !== undefined,
            releaseBlock: async () => {
                latch.release();
                return true;
            },
        };
        return latch;
    }

    // Halts the in-process router and the host counts in one step, so dropped prompts are not left outstanding.
    private haltInProcess(entry: RegisteredAgentEntry, reason: string, stopCause?: StopCause): boolean {
        const router = entry.inbound;
        if (router === undefined) return false;
        router.halt(reason, stopCause);
        entry.agent.noteRouterHalted(false);
        return true;
    }

    private clearInProcessHalt(entry: RegisteredAgentEntry): void {
        entry.inbound?.clearHalt();
        entry.agent.noteRouterCleared();
    }

    // Halts one session and clears the halt, so its queued prompts are dropped and its turn ends.
    // A session held by a block keeps its own halt and does not confirm the cut.
    async cutSessionForStop(sessionId: string, reason: string, stopCause?: StopCause): Promise<boolean> {
        const entry = this.agents.get(sessionId);
        if (entry === undefined) return false;
        if (entry.worker !== undefined) {
            // The worker clears its own halt once the cut turn ends; a session idle at the cut has no turn to end.
            const turnRunning = entry.agent.status !== "idle";
            entry.agent.noteRouterHalted(turnRunning);
            const ok = await entry.worker.cutWait(reason, STOP_CUT_ACK_TIMEOUT_MS, stopCause);
            if (!ok || !turnRunning) entry.agent.noteRouterCleared();
            return ok;
        }
        const router = entry.inbound;
        if (router === undefined || entry.blockHeld?.() === true) return false;
        entry.cutReason = reason;
        this.haltInProcess(entry, reason, stopCause);
        void clearCutHaltWhenIdle(
            {
                timelineBlocked: () => router.timelineBlocked(),
                clearHalt: () => this.clearInProcessHalt(entry),
            },
            () => entry.blockHeld?.() === true,
        ).then(() => {
            entry.cutReason = undefined;
        });
        return true;
    }

    // The refusal text while a block file holds the session, else undefined.
    blockRefusalFor(sessionId: string): string | undefined {
        const directory = this.options.sessionBlockDirectory;
        return directory !== undefined && isSessionBlockedSync(directory, sessionId)
            ? blockedSessionMessage(sessionId)
            : undefined;
    }

    async parkExpiredIdle(now = Date.now(), discard?: (id: string) => Promise<unknown>): Promise<readonly ClosedMember[]> {
        return registryLifecycle.parkExpiredIdle(this, now, discard);
    }

    async closeDescendantTree(
        callerId: string,
        targetId: string,
    ): Promise<CloseDescendantTreeResult> {
        return registryLifecycle.closeDescendantTree(this, callerId, targetId);
    }

    async reapClosedAgent(
        id: string,
        entry: RegisteredAgentEntry,
    ): Promise<void> {
        return registryLifecycle.reapClosedAgent(this, id, entry);
    }

    liveDescendantsOf(id: string): readonly string[] {
        return registryLifecycle.liveDescendantsOf(this, id);
    }

    async createWithKind(
        options: CreateRegisteredAgentOptions,
        kind: RegisteredAgentKind,
        inherited?: InheritedAgentSettings,
        clientPromptRefusal?: string,
    ): Promise<ResidentAgent> {
        if (inherited?.parentId !== undefined) {
            const blocked = this.blockRefusalFor(inherited.parentId);
            if (blocked !== undefined) throw new UserFacingError(blocked);
        }
        const guard = this.openGuard;
        if (guard === undefined) return registryLifecycle.createWithKind(this, options, kind, inherited, clientPromptRefusal);
        const id = options.id ?? registryLifecycle.mintSessionId(this);
        const path = options.sessionPath ?? (options.ephemeral === true ? undefined : this.options.sessionPathForId?.(id) ?? defaultSessionPath(id));
        try {
            await guard.beginCreate(id, path, inherited?.parentId);
            if (inherited?.parentId !== undefined) {
                const blocked = this.blockRefusalFor(inherited.parentId);
                if (blocked !== undefined) throw new UserFacingError(blocked);
            }
            return await registryLifecycle.createWithKind(this, { ...options, id, hostMintedId: registryLifecycle.hasHostMintedId(options) }, kind, inherited, clientPromptRefusal);
        } finally {
            guard.end(id);
        }
    }

    async resume(
        options: ResumeRegisteredAgentOptions,
    ): Promise<ResidentAgent> {
        const guard = this.openGuard;
        if (guard === undefined) return registryLifecycle.resume(this, options);
        const id = await guard.beginResume(options.sessionPath);
        try {
            return await registryLifecycle.resume(this, options);
        } finally {
            guard.end(id);
        }
    }

    async branch(
        options: BranchRegisteredAgentOptions,
    ): Promise<BranchedRegisteredAgent | undefined> {
        const guard = this.openGuard;
        if (guard === undefined) return registryLifecycle.branch(this, options);
        const id = options.id ?? registryLifecycle.mintSessionId(this);
        const path = options.sessionPath ?? (options.ephemeral === true ? undefined : this.options.sessionPathForId?.(id) ?? defaultSessionPath(id));
        try {
            await guard.beginCreate(id, path);
            return await registryLifecycle.branch(this, { ...options, id, hostMintedId: registryLifecycle.hasHostMintedId(options) });
        } finally {
            guard.end(id);
        }
    }

    async trashSession(
        targetId: string,
        options: { readonly force?: boolean } = {},
    ): Promise<"trashed" | "busy" | "not_found" | "failed"> {
        return registryLifecycle.trashSession(this, targetId, options);
    }

    async trashStoredSession(
        targetId: string,
        locate: () => Promise<SessionArtifacts | undefined>,
    ): Promise<"trashed" | "busy" | "not_found" | "failed"> {
        return registryLifecycle.trashStoredSession(this, targetId, locate);
    }

    async moveSession(
        targetId: string,
        request: MoveSessionInput,
        sessionsDirectory: string,
    ): Promise<MoveSessionOutcome> {
        return registryMove.moveSession(this, targetId, request, sessionsDirectory);
    }

    async moveStoredSession(
        targetId: string,
        request: MoveSessionInput,
        sessionsDirectory: string,
        locate: () => Promise<string | undefined>,
    ): Promise<MoveSessionOutcome> {
        return registryMove.moveStoredSession(this, targetId, request, sessionsDirectory, locate);
    }

    find(id: string): ResidentAgent | undefined {
        return registryLifecycle.find(this, id);
    }

    commitBranch(id: string): boolean {
        return registryLifecycle.commitBranch(this, id);
    }

    async syncBranchContext(
        targetId: string,
    ): Promise<{
        readonly status:
            | "synced"
            | "unchanged"
            | "busy"
            | "stale_cursor"
            | "not_found";
        readonly turns: number;
    }> {
        return registryLifecycle.syncBranchContext(this, targetId);
    }

    arcNameOf(id: string): string | undefined {
        return registryLifecycle.arcNameOf(this, id);
    }

    agentIdForArcSession(value: string): string | undefined {
        return registryLifecycle.agentIdForArcSession(this, value);
    }

    readonly identityKeyOwners = new Map<string, string>();
    readonly unavailableIdentityKeys = new Set<string>();
    /** Host-minted ids whose session is being created; each names its session when it binds. */
    readonly hostMintedIds = new Set<string>();

    mintSessionId(): string {
        return registryLifecycle.mintSessionId(this);
    }

    identityKeyTaken(key: string): boolean {
        return registryLifecycle.identityKeyTaken(this, key);
    }

    async bindSessionIdentity(
        store: SessionStore,
    ): Promise<BoundSessionIdentity | undefined> {
        return registryLifecycle.bindSessionIdentity(this, store);
    }

    async claimSessionIdentityKey(
        sessionId: string,
        key: string,
    ): Promise<boolean> {
        return registryLifecycle.claimSessionIdentityKey(this, sessionId, key);
    }

    readHostModelSettings(workspace?: string, sessionId?: string): ModelTurnSettings {
        return registrySettings.readHostModelSettings(this, workspace, sessionId);
    }

    readHostModelSettingsForSession(workspace?: string, sessionId?: string): Promise<ModelTurnSettings> {
        return registrySettings.readHostModelSettingsForSession(this, workspace, sessionId);
    }

    async updateHostOverrides(
        patch: HostOverrideSettingsPatch | null,
        workspace?: string,
        sessionId?: string,
    ): Promise<ModelTurnSettings | undefined> {
        return registrySettings.updateHostOverrides(this, patch, workspace, sessionId);
    }

    reviewerDefault(): ReviewerModelDefault {
        return registrySettings.reviewerDefault(this);
    }

    readReviewer(): ToolReviewerSettings | undefined {
        return registrySettings.readReviewer(this);
    }

    applyReviewerPatch(patch: ReviewerSettingsPatch | null): boolean | Promise<boolean> {
        return registrySettings.applyReviewerPatch(this, patch);
    }

    resolveModelPatch(
        entry: RegisteredAgentEntry,
        patch: ModelSettingsPatch,
    ): {
        readonly settings: ModelTurnSettings;
        readonly requestedReasoningEffort?: ModelReasoningEffort;
    } | undefined {
        return registrySettings.resolveModelPatch(this, entry, patch);
    }

    async updateModelSettings(
        id: string,
        patch: ModelSettingsPatch,
    ): Promise<ModelTurnSettings | undefined> {
        return registrySettings.updateModelSettings(this, id, patch);
    }

    async applyModelSettings(
        id: string,
        patch: ModelSettingsPatch,
    ): Promise<ModelTurnSettings | undefined> {
        return registrySettings.applyModelSettings(this, id, patch);
    }

    effectiveDefaultPair(
        entry: RegisteredAgentEntry,
    ): ModelTurnSettings {
        return registrySettings.effectiveDefaultPair(this, entry);
    }

    originFor(
        entry: RegisteredAgentEntry,
        settings: ModelTurnSettings,
    ): SessionSettingOrigin {
        return registrySettings.originFor(this, entry, settings);
    }

    async updateSessionModelSettings(
        id: string,
        patch: ModelSettingsPatch,
    ): Promise<
        { settings: ModelTurnSettings; origin: SessionSettingOrigin } | undefined
    > {
        return registrySettings.updateSessionModelSettings(this, id, patch);
    }

    async applySessionModelSettings(
        id: string,
        patch: ModelSettingsPatch,
    ): Promise<
        { settings: ModelTurnSettings; origin: SessionSettingOrigin } | undefined
    > {
        return registrySettings.applySessionModelSettings(this, id, patch);
    }

    sessionModelSettingsHistory(id: string): Promise<readonly {
        readonly settings: ModelTurnSettings;
        readonly origin: SessionSettingOrigin;
        readonly timestamp: string;
    }[]> {
        return registrySettings.sessionModelSettingsHistory(this, id);
    }

    async updateSessionPermissionMode(
        id: string,
        mode: ApprovalMode,
    ): Promise<ApprovalMode | undefined> {
        return registrySelect.updateSessionPermissionMode(this, id, mode);
    }

    async applySessionPermissionMode(
        id: string,
        mode: ApprovalMode,
    ): Promise<ApprovalMode | undefined> {
        return registrySelect.applySessionPermissionMode(this, id, mode);
    }

    async leaveAgentThatForbidsAccess(
        entry: RegisteredAgentEntry,
        id: string,
        mode: ApprovalMode,
    ): Promise<void> {
        return registrySelect.leaveAgentThatForbidsAccess(this, entry, id, mode);
    }

    selectedAgentDefaultPair(
        entry: RegisteredAgentEntry,
    ): ModelTurnSettings | undefined {
        return registrySelect.selectedAgentDefaultPair(this, entry);
    }

    selectedAgentPosture(
        entry: RegisteredAgentEntry,
    ): ApprovalMode | undefined {
        return registrySelect.selectedAgentPosture(this, entry);
    }

    async listAgentsFor(id: string): Promise<registrySelect.AgentListing> {
        return registrySelect.listAgentsFor(this, id);
    }

    async listNewSessionAgents(
        workspace: string | undefined,
    ): Promise<registrySelect.NewSessionAgents> {
        return registrySelect.listNewSessionAgents(this, workspace);
    }

    async listFolderCustomizations(
        workspace: string | undefined,
    ): Promise<FolderCustomizations> {
        return listFolderCustomizations(this, workspace);
    }

    async readToolSettings(): Promise<ToolSettings> {
        return readToolSettings(this);
    }

    async listSkillsFor(id: string): Promise<SkillCommandCatalog> {
        return registrySelect.listSkillsFor(this, id);
    }

    async decideSkillInvocationFor(
        id: string,
        name: string,
    ): Promise<SkillInvocationDecision> {
        return registrySelect.decideSkillInvocationFor(this, id, name);
    }

    async agentCatalogFor(
        entry: RegisteredAgentEntry,
        pluginCatalog?: PluginCatalog,
    ): Promise<AgentCatalog> {
        return registrySelect.agentCatalogFor(this, entry, pluginCatalog);
    }

    async selectAgentFor(id: string, name: string): Promise<{
        readonly name: string;
        readonly tools?: readonly string[];
        readonly skills?: readonly string[];
        readonly posture?: string;
        readonly forbiddenAccess?: readonly string[];
        readonly notice?: string;
        readonly permissionChanged?: boolean;
    } | undefined> {
        return registrySelect.selectAgentFor(this, id, name);
    }

    async applySelectedAgent(id: string, name: string, options: { readonly allowHidden?: boolean } = {}): Promise<{
        readonly name: string;
        readonly tools?: readonly string[];
        readonly skills?: readonly string[];
        readonly posture?: string;
        readonly forbiddenAccess?: readonly string[];
        readonly notice?: string;
        readonly permissionChanged?: boolean;
    } | undefined> {
        return registrySelect.applySelectedAgent(this, id, name, options);
    }

    async adoptAgentDefaultPair(
        entry: RegisteredAgentEntry,
        definition: AgentDefinition,
    ): Promise<string | undefined> {
        return registrySelect.adoptAgentDefaultPair(this, entry, definition);
    }

    async reconcileResumedSelectedAgent(
        entry: RegisteredAgentEntry,
        events: EngineEventBus,
    ): Promise<void> {
        return registrySelect.reconcileResumedSelectedAgent(this, entry, events);
    }

    async updateAgentDefaultPairFor(
        id: string,
        name: string,
        pair: { readonly name: string; readonly effort?: string } | null,
    ): Promise<string | undefined> {
        return registrySelect.updateAgentDefaultPairFor(this, id, name, pair);
    }

    async poolAdd(
        id: string,
        entry: { readonly provider: string; readonly model: string },
        onStep: Parameters<
            NonNullable<AgentRegistryOptions["admitToPool"]>
        >[1],
        options?: { readonly verify?: boolean },
    ): Promise<{
        verdict: PoolAdmissionVerdict;
        reason?: string;
        statusCode?: number;
        settings?: ModelTurnSettings;
    }> {
        const result = await registrySettings.poolAdd(this, id, entry, onStep, options);
        if (result.verdict === "added") this.pushWorkerStateEverywhere();
        return result;
    }

    async applyPoolAddEffect(
        effect: { readonly models: readonly string[] },
    ): Promise<ToolOutput> {
        const result = await registrySettings.applyPoolAddEffect(this, effect);
        this.pushWorkerStateEverywhere();
        return result;
    }

    applyAgentRosterEffect(
        callerId: string,
        details: boolean,
    ): Promise<ToolOutput> {
        return registryRoster.applyAgentRosterEffect(this, callerId, details);
    }

    localPeerRoster(callerId: string, workspace: string, details: boolean): readonly PeerRosterEntry[] {
        return registryRoster.localPeerRoster(this, callerId, workspace, details);
    }

    localPeerLabel(id: string): string | undefined {
        return registryRoster.localPeerLabel(this, id);
    }

    unreadResultSources(): readonly string[] {
        return registryRoster.unreadResultSources(this);
    }

    sendToPeer(caller: PeerCaller, effect: AgentSendEffect): Promise<ToolOutput> {
        return registryRoster.sendToPeer(this, caller, effect);
    }

    async applyAgentSendEffect(
        callerId: string,
        effect: AgentSendEffect,
    ): Promise<ToolOutput> {
        return registryRoster.applyAgentSendEffect(this, callerId, effect);
    }

    async wakeForPeerMessage(
        caller: PeerCaller,
        recipient: RegisteredAgentEntry,
        seq: number,
    ): Promise<{
        readonly delivered: boolean;
        readonly reason?:
            | "approval_mode"
            | "hop_limit"
            | "rate_limit"
            | "unavailable"
            | "admission"
            | "blocked";
    }> {
        return registryRoster.wakeForPeerMessage(this, caller, recipient, seq);
    }

    async applyAgentInboxEffect(
        callerId: string,
        effect: AgentInboxEffect,
    ): Promise<AppliedToolEffectOutput> {
        return registryRoster.applyAgentInboxEffect(this, callerId, effect);
    }

    async refreshHostCatalog(
        provider: string,
    ): Promise<readonly SuggestedModel[] | CatalogRefreshRefusal | undefined> {
        return registrySettings.refreshHostCatalog(this, provider);
    }

    async refreshCatalog(
        id: string,
        provider: string,
    ): Promise<ModelTurnSettings | CatalogRefreshRefusal | undefined> {
        const result = await registrySettings.refreshCatalog(this, id, provider);
        if (result !== undefined && !isCatalogRefreshRefusal(result)) this.pushWorkerStateEverywhere();
        return result;
    }

    async poolRemove(
        id: string,
        entry: { readonly provider: string; readonly model: string },
    ): Promise<ModelTurnSettings | undefined> {
        const result = await registrySettings.poolRemove(this, id, entry);
        if (result !== undefined) this.pushWorkerStateEverywhere();
        return result;
    }

    async poolName(
        id: string,
        entry: { readonly provider: string; readonly model: string },
        name: string | null,
    ): Promise<ModelTurnSettings | undefined> {
        return registrySettings.poolName(this, id, entry, name);
    }

    async poolMove(
        id: string,
        entry: { readonly provider: string; readonly model: string },
        delta: number,
    ): Promise<ModelTurnSettings | undefined> {
        return registrySettings.poolMove(this, id, entry, delta);
    }

    async updateApprovalMode(
        id: string,
        mode: ApprovalMode,
    ): Promise<ApprovalMode | undefined> {
        return registrySelect.updateApprovalMode(this, id, mode);
    }

    async applyApprovalMode(
        id: string,
        mode: ApprovalMode,
    ): Promise<ApprovalMode | undefined> {
        return registrySelect.applyApprovalMode(this, id, mode);
    }

    approvalModeOf(agentId: string): ApprovalMode | undefined {
        return registrySelect.approvalModeOf(this, agentId);
    }

    async renameSession(
        targetId: string,
        name: string | null,
    ): Promise<RenameSessionOutcome> {
        return registryRoster.renameSession(this, targetId, name);
    }

    async updateSessionName(
        id: string,
        name: string | null,
    ): Promise<string | null | undefined> {
        return registryRoster.updateSessionName(this, id, name);
    }

    async askSession(
        id: string,
        call: SessionAskCall,
        signal: AbortSignal,
    ): Promise<SessionAskResult> {
        return askSession(this, id, call, signal);
    }

    async investigateSession(
        id: string,
        call: SessionInvestigateCall,
        signal: AbortSignal,
    ): Promise<VeraInvestigateResult> {
        return investigateSession(this, id, call, signal);
    }

    async setTitleIfUnnamed(
        id: string,
        title: string,
    ): Promise<VeraSessionTitleOutcome> {
        return registryRoster.setTitleIfUnnamed(this, id, title);
    }

    async sendExtensionMessage(
        extensionId: string,
        id: string,
        text: string,
        delivery: ExtensionMessageDelivery = { atNextStep: false },
    ): Promise<VeraSessionSendOutcome> {
        return registryRoster.sendExtensionMessage(this, extensionId, id, text, delivery);
    }

    async stopSessionForExtension(
        caller: SessionCaller,
        id: string,
        reason: string,
    ): Promise<VeraSessionStopOutcome> {
        return registryRoster.stopSessionForExtension(this, caller, id, reason);
    }

    onRosterChanged(listener: () => void): () => void {
        return registryRoster.onRosterChanged(this, listener);
    }

    notifyRosterChanged(): void {
        return registryRoster.notifyRosterChanged(this);
    }

    /** Fresh host catalog facts reach every attached client, not only the session that asked. */
    notifyModelCatalogChanged(): void {
        this.pushWorkerStateEverywhere();
        for (const entry of this.agents.values()) {
            if (entry.agent.attached) {
                entry.inbound?.publishModelSettings();
            }
        }
    }

    /** Applies a changed config and pushes fresh limits to the live workers they change. */
    applyConfigChange(config: VeraConfig): void {
        applyConfigDefaults(this, config);
        registrySubagent.pushChangedWorkerState(this);
    }

    announceSessionUpdated(entry: RegisteredAgentEntry): void {
        if (this.options.onSessionUpdated === undefined) {
            return;
        }
        const payload = changedSessionUpdate(entry, this.defaultProvider);
        if (payload !== undefined) {
            this.options.onSessionUpdated(payload);
        }
    }

    list(): RegisteredAgentSummary[] {
        return registryRoster.list(this);
    }

    workFacts(): readonly WorkAgentFacts[] {
        return registryRoster.workFacts(this);
    }

    scheduleWorkFacts(
        runs: readonly EmittedScheduleRun[],
        agents: readonly WorkAgentFacts[],
    ): readonly WorkScheduleFacts[] {
        return registryRoster.scheduleWorkFacts(this, runs, agents);
    }

    idleForShutdown(): boolean {
        return registryLifecycle.idleForShutdown(this);
    }

    idleForReplacement(): boolean {
        return registryLifecycle.idleForReplacement(this);
    }

    async close(): Promise<void> {
        return registryLifecycle.close(this);
    }

    private createLimitMeter(store: SessionStore, limits: SessionLimits, parentId: string | undefined): SessionLimitMeter {
        const usage = store.limitUsage();
        return new SessionLimitMeter({
            limits,
            ...(usage === undefined ? {} : { usage }),
            save: (total) => store.appendLimitUsage(total),
            ...(parentId === undefined ? {} : {
                chargeParent: async (charge) => this.subagentSessions === undefined
                    ? chargeParent(this, parentId, charge)
                    : await this.subagentSessions.chargeParent(parentId, store.header.id, charge),
            }),
        });
    }

    toolEffectsFor(kind: RegisteredAgentKind): readonly ToolEffect["type"][] {
        if (kind === "interactive") {
            return [
                "spawn_subagent",
                "spawn_async_subagent",
                "message_subagent",
                "read_subagent",
                "list_subagents",
                "interrupt_subagent",
                "answer_subagent",
                "close_subagent",
                "pool_add",
                "agent_roster",
                "start_thread",
                "message_thread",
                "read_thread",
                "thread_status",
                "close_thread",
                "report_thread",
                "read_description",
                "write_description",
                ...(this.options.inboxDelivery === undefined
                    ? []
                    : ["agent_send" as const, "agent_inbox" as const]),
            ];
        }
        return [
            "notify_parent",
            "agent_roster",
            ...(kind === "background" ? ["ask_parent" as const] : []),
        ];
    }

    async start(
        store: SessionStore,
        kind: RegisteredAgentKind,
        eventLogPath = this.options.eventLogPathForId?.(
            store.header.id,
            store.header.cwd,
        ),
        parentId?: string,
        clientPromptRefusal?: string,
        ephemeral = false,
        pendingPublication = false,
        sessionStartReason: "start" | "resume" = "start",
        ownershipTransfer = false,
        projectRole?: SessionProjectRole,
        inheritedUnavailableTools?: readonly string[],
    ): Promise<ResidentAgent> {
        const identity = await this.bindSessionIdentity(store);
        const setupUnavailable = this.options.turnStartRefusal?.(store.header.id) !== undefined;
        const startupProfile = store.header.contextAssemblyMode ?? "default";
        const registry = this;
        const disabledPromptContributions = () =>
            disabledContributionsForProfile(
                startupProfile,
                registry.options.disabledPromptContributions
                    ?? registry.options.readConfiguredTurnPolicy?.()
                        .disabledPromptContributions,
            );
        const storedFailure = store.agentFailure();
        const captureFailedRequest = (
            this.options.createFailedRequestCapture
                ?? ((sessionId) => createFailedRequestCapture({ sessionId }))
        )(store.header.id);
        const limits = store.header.limits === undefined
            ? undefined
            : this.createLimitMeter(store, store.header.limits, kind === "background" ? parentId : undefined);
        const adapter = storedFailure === undefined
            ? sessionModelAdapter(
                this,
                store,
                (event) => events.emit(event),
                "turn",
                captureFailedRequest,
                limits,
            )
            : undefined;
        const imageAttachments = new ImageAttachmentService(
            store,
            IMAGE_ATTACHMENT_LIMITS,
        );
        let transferring = ownershipTransfer;
        const agent = new ResidentAgent(store.header.id, store.header.cwd, {
            ...(ephemeral ? {} : { sessionPath: store.path }),
            ...(store.header.unattended === undefined ? {} : { unattended: store.header.unattended }),
            ...(limits === undefined ? {} : {
                limits,
                onTurnDeadline: (reason: string) =>
                    this.agents.get(store.header.id)?.inbound?.abortActiveTurn(new Error(reason)),
            }),
            historyPageSource: (before) => historyPageFromStore(store, before),
            historyPageAroundSource: (around) => historyPageAroundFromStore(store, around),
            overviewSource: (request) => overviewFromStore(store, request),
            olderHistoryOnDisk: () => (store.activeEntries()[0]?.parentId ?? null) !== null,
            ...(this.options.prepareModelCatalog === undefined ? {} : {
                prepareModelCatalog: this.options.prepareModelCatalog,
            }),
            modelCatalogFacts: () => ({
                providerCatalogs: this.options.providerCatalogs?.(),
                selectionCleared: modelSelectionCleared(this.agents.get(store.header.id)?.modelSettings),
            }),
            attachImage: (path, signal, sourcePath) =>
                imageAttachments.attachFile(path, signal, sourcePath),
            readImage: (attachmentId) => readSessionImage(store, attachmentId),
            onRunStateChanged: () => this.notifyRosterChanged(),
            deliveryAgentName: (deliveryId) => store.pendingDeliveries().find((delivery) => delivery.id === deliveryId)?.agentName,
            turnStartRefusal: () => this.blockRefusalFor(store.header.id) ?? this.options.turnStartRefusal?.(store.header.id)
                ?? limits?.refusal(),
            onSessionUsed: () => { void this.options.forgetRestartRecords?.(store.header.id); },
            onSessionFactsChanged: (update) => {
                const current = this.agents.get(store.header.id);
                if (current?.agent === agent) {
                    if (transferring) {
                        // The first history update carries the resumed session's initial checkpoint.
                        // Updates through it seed session_updated deduplication without notifications.
                        changedSessionUpdate(current, this.defaultProvider);
                        if (update.type === "history") transferring = false;
                        return;
                    }
                    this.announceSessionUpdated(current);
                }
            },
            ...(ephemeral
                ? {}
                : {
                    onTurnFinished: (update: TurnFinishedUpdate) => {
                        // Read synchronously: a queued prompt can move the head before async work starts.
                        const headId = store.activeHeadId();
                        if (kind === "interactive") {
                            onProjectThreadTurnFinished(this, store, update, headId);
                        }
                        const payload = turnFinishedPayload(store, update);
                        nameSessionOnFirstTurn(this, payload);
                        this.options.onTurnFinished?.(payload);
                    },
                }),
            ...(ephemeral || this.options.onPreCompact === undefined
                ? {}
                : {
                    onCompactionStarted: (update: CompactionUpdate) => {
                        const payload = preCompactPayload(store, update);
                        if (payload !== undefined) {
                            this.options.onPreCompact?.(payload);
                        }
                    },
                }),
            onClientPrompt: () => {
                const woken = this.agents.get(store.header.id);
                if (woken !== undefined) {
                    woken.stopping = false;
                    woken.userStopped = false;
                    woken.userActedSinceStop = true;
                    woken.peerHop = 0;
                }
            },
            onClientRelease: () => {
                const released = this.agents.get(store.header.id);
                if (released !== undefined && store.queuedPrompts().length > 0) {
                    released.stopping = false;
                    released.userStopped = false;
                    released.userActedSinceStop = true;
                    released.peerHop = 0;
                }
            },
            onClientStop: () => {
                const stopped = this.agents.get(store.header.id);
                if (stopped !== undefined) stopped.userStopped = true;
            },
            clientPromptRefusal: () => this.options.turnsHeld?.() === true
                ? TURNS_HELD_REFUSAL
                : clientPromptRefusal ?? (modelSelectionCleared(this.agents.get(store.header.id)?.modelSettings)
                    ? "No model selected. Open Switch model before sending a request." : undefined),
            turnsHeld: () => this.options.turnsHeld?.() === true,
            stopHold: () => registryRoster.stopHold(this.agents.get(store.header.id), store),
            unreadStopNotices: () => registryRoster.unreadStopNotices(store),
        });
        const events = new EngineEventBus();
        events.subscribe((event) => agent.observeEngineEvent(event));
        const instructionRoot = resolveInstructionRoot(store.header.cwd);
        const storedSettings = store.modelSettings();
        const loopReady = Promise.withResolvers<void>();
        const resolvedProjectRole = await registrySettings.resolveProjectRole(this, store, {
            ...(projectRole === undefined ? {} : { projectRole }),
            ...(parentId === undefined ? {} : { parentId }),
            ephemeral,
            sessionStartReason,
        });
        const entry: RegisteredAgentEntry = {
            agent,
            store,
            kind,
            ephemeral,
            pendingPublication,
            ...(identity === undefined ? {} : { identity }),
            events,
            eventLogPath,
            ...(parentId === undefined
                ? {}
                : { parentId }),
            ...(resolvedProjectRole === undefined ? {} : { projectRole: resolvedProjectRole }),
            ...(adapter === undefined ? {} : { adapter }),
            ...(limits === undefined ? {} : { limits }),
            ...(setupUnavailable && (storedSettings === undefined || storedSettings.provider === undefined)
                ? { setupFallback: { provider: storedSettings?.provider === undefined, model: storedSettings === undefined } }
                : {}),
            modelSettings: supportedModelSettings(
                storedSettings === undefined
                    ? {
                        provider: this.defaultProvider,
                        model: this.defaultModel,
                        ...(this.defaultReasoningEffort === undefined
                            ? {}
                            : {
                                reasoningEffort: startingReasoningEffort(
                                    this.defaultProvider,
                                    this.defaultModel,
                                    this.defaultReasoningEffort,
                                    this.options.readPool?.(store.header.cwd),
                                    this.catalog,
                                ),
                            }),
                    }
                    : {
                        ...storedSettings,
                        provider: storedSettings.provider ?? this.defaultProvider,
                    },
                this.catalog,
            ),
            approvalMode: store.approvalMode() ?? this.defaultApprovalMode,
            ...(store.selectedAgent() === undefined
                ? {}
                : { selectedAgent: store.selectedAgent()!.snapshot }),
            run: Promise.resolve(),
            loopReady: loopReady.promise,
            markLoopReady: loopReady.resolve,
            completed: false,
            peerHop: 0,
            peerWakes: [],
            pendingAsyncTurns: 0,
            pendingCompletionDeliveries: 0,
            completionSequence: 0,
            ...(store.header.origin === undefined
                ? {}
                : { syncedSourceEntryId: store.header.origin.entryId }),
            ...(storedFailure === undefined
                ? {}
                : { failure: new Error(storedFailure.detail) }),
        };
        this.agents.set(agent.id, entry);
        this.notifyRosterChanged();
        const extensionTools = startupProfile === "default"
            ? this.options.extensionToolsForSession?.(
                agent.id,
                () => this.agents.get(agent.id) === entry && !agent.closed && !agent.failed,
            ) ?? [...(this.options.extensionTools ?? [])]
            : [];
        const turnPolicy = this.options.readConfiguredTurnPolicy?.();
        const sessionPermissionRules = turnPolicy?.permissionRules ?? this.options.permissionRules;
        const enabledToolEffects = this.toolEffectsFor(kind);
        const userCanAnswer = kind === "interactive";
        const unavailableForSession = mergeUnavailableTools(
            inheritedUnavailableTools === undefined
                ? undefined
                : new Set(inheritedUnavailableTools),
            unavailableTools(
                offerableTools(extensionTools),
                turnPolicy?.toolLoading,
                sessionPermissionRules,
            ),
        ) ?? new Set<string>();
        const onDemandForSession = onDemandTools(offerableTools(extensionTools), turnPolicy?.toolLoading);
        const trustNotices = this.options.trustNotices;
        if (trustNotices !== undefined && kind === "interactive" && startupProfile === "default") {
            events.subscribe(trustNoticeSubscriber({
                tools: trustNotices.tools,
                store: trustNotices.store,
                approvalMode: () => entry.approvalMode,
                append: (text) => agent.appendHarnessMessage(text, "soft"),
            }));
        }
        const onContextSizeTrigger = this.options.onContextSizeTrigger;
        if (!ephemeral && onContextSizeTrigger !== undefined) {
            events.subscribe((event) => {
                if (event.type === "context_size_trigger") {
                    onContextSizeTrigger(contextSizeTriggerPayload(store, event));
                }
            });
        }
        const contextSizeLevels = this.options.contextSizeLevels;
        if (!ephemeral && onContextSizeTrigger !== undefined && contextSizeLevels !== undefined) {
            const tracker = createContextSizeLevelTracker(
                contextSizeLevelBaseline(store.latestContextMeasurement()),
            );
            events.subscribe((event) => {
                if (event.type !== "context_measured") return;
                const crossed = tracker.observe(
                    contextSizeLevels(),
                    event.measurement.tokens,
                    event.measurement.capacity,
                );
                for (const level of crossed) {
                    onContextSizeTrigger(contextSizeLevelPayload(store, level, event.measurement));
                }
            });
        }
        const reconciled = this.reconcileResumedSelectedAgent(entry, events);
        if (storedFailure !== undefined) {
            agent.restoreFailure({
                type: "history",
                entries: projectTranscript(
                    store.messages(),
                    sessionAttachmentName(store),
                    store.activeMessageStamps(),
                    store.projectedHarnessMessages(),
                    store.deliveredMessages(),
                ),
                seq: 0,
            }, storedFailure.id, storedFailure.detail);
            return agent;
        }
        if (adapter === undefined) {
            throw new Error("Active resident agent has no model adapter");
        }
        const loadAgents = (): Promise<readonly AgentDefinition[]> =>
            subagentDefinitions(this, store.header.cwd);
        agent.setContextInventorySource(async () => {
            const selected = entry.selectedAgent;
            let agents: readonly AgentDefinition[] | undefined;
            if (agentAllowsTool(selected, "subagent")) {
                try {
                    agents = await loadAgents();
                } catch {
                    agents = undefined;
                }
            }
            const customAgents = agents === undefined ? undefined : [...agents]
                .sort((left, right) => left.name.localeCompare(right.name))
                .map((definition) => ({
                    name: definition.name,
                    ...(definition.description === undefined ? {} : { description: definition.description }),
                }));
            const tools = startupProfile === "prompt_only" ? undefined : toolInventory({
                extensionTools,
                agents: agents ?? [],
                onDemand: onDemandForSession,
                conditions: {
                    enabledEffects: new Set(enabledToolEffects),
                    userCanAnswer,
                    invocation: sessionIsSubagent(store.header) ? "subagent" : "top_level",
                    agentName: selected?.name,
                    agentTools: agentToolList(selected),
                    unavailable: unavailableForSession,
                    ...(sessionPermissionRules === undefined ? {} : { permissionRules: sessionPermissionRules }),
                    ...(turnPolicy?.toolLoading === undefined ? {} : { toolLoading: turnPolicy.toolLoading }),
                },
            });
            return {
                ...(tools === undefined ? {} : { tools }),
                extensionTools: extensionTools
                    .filter((tool) => agentAllowsTool(selected, tool.definition.name) && toolOpenToAgent(tool, selected?.name) && !unavailableForSession.has(tool.definition.name))
                    .map((tool) => ({
                        name: tool.definition.name,
                        ...(tool.definition.description === undefined ? {} : { description: tool.definition.description }),
                        owner: "extension",
                    })),
                ...(customAgents === undefined ? {} : { customAgents }),
            };
        });
        const readModelSettings = (): ModelTurnSettings =>
            registrySettings.modelSettingsForSession(this, entry);
        const readSubagentWindowSettings = () =>
            registrySettings.subagentWindowSettings(this, readModelSettings());
        const hooks = startupProfile === "default"
            ? this.options.createToolHooks?.() ?? new ToolHooks()
            : new ToolHooks();
        if (ownershipTransfer) {
            // The resumed loop calls runSessionStart first with reason "resume".
            // Compaction can call the same hooks again later.
            const runSessionStart = hooks.runSessionStart.bind(hooks);
            let first = true;
            hooks.runSessionStart = (payload, options) => {
                if (first) {
                    first = false;
                    return Promise.resolve([]);
                }
                return runSessionStart(payload, options);
            };
        }
        const spawnSubagent = createSubagentSpawner({
            ...(this.options.readToolOptions === undefined ? {} : { readToolOptions: this.options.readToolOptions }),
            adapter,
            hooks,
            readWindowSettings: readSubagentWindowSettings,
            unavailableTools: unavailableForSession,
            readPermissionRules: () => this.options.readConfiguredTurnPolicy?.().permissionRules
                ?? this.options.permissionRules
                ?? [],
            // The child's own model summarizes its session unless compaction slots name another.
            bindCompaction: (route) => bindCompaction(
                this.options.compaction,
                adapter,
                route,
                BUNDLED_COMPACTION_STRATEGIES,
                this.options.compactionModels,
                this.options.compactionOverrides,
                [
                    ...this.availableModels.filter((model) => model.contextWindow !== undefined),
                ],
            ),
            ...(this.options.toolResults === undefined
                ? {}
                : { readToolResults: () => this.options.toolResults }),
            loadAgent: async (name) => (await loadAgents())
                .find((definition) => definition.name === name),
            workspace: store.header.cwd,
            parentSessionId: store.header.id,
            readParentFolders: () => store.inheritedFolders(),
            instructionRoot,
            scratchDir: sessionScratchDir(store.header.id, this.options.home),
            processRegistry: this.processRegistry,
            get disabledPromptContributions() {
                return disabledPromptContributions();
            },
            get promptContributionOrder() {
                return registry.options.promptContributionOrder
                    ?? registry.options.readConfiguredTurnPolicy?.()
                        .promptContributionOrder;
            },
            get toolLoading() {
                return registry.options.readConfiguredTurnPolicy?.()
                    .toolLoading;
            },
            extensionTools,
            ...(startupProfile !== "default"
                || this.options.loadContextualContributions === undefined
                ? {}
                : {
                    loadContextualContributions:
                        this.options.loadContextualContributions,
                }),
            offerTools: startupProfile !== "prompt_only",
            loadOptionalContext: startupProfile === "default",
            ...(store.header.contextAssemblyMode === undefined
                    && store.header.writeRoots === undefined
                    && store.header.readRoots === undefined
                    && store.header.unattended === undefined
                    && store.header.limits === undefined
                ? {}
                : {
                    sessionMetadata: {
                        ...(store.header.contextAssemblyMode === undefined
                            ? {}
                            : {
                                contextAssemblyMode:
                                    store.header.contextAssemblyMode,
                            }),
                        ...(store.header.writeRoots === undefined
                            ? {}
                            : { writeRoots: store.header.writeRoots }),
                        ...(store.header.readRoots === undefined
                            ? {}
                            : { readRoots: store.header.readRoots }),
                        ...(store.header.unattended === undefined
                            ? {}
                            : { unattended: store.header.unattended }),
                        ...(store.header.limits === undefined
                            ? {}
                            : { limits: store.header.limits }),
                    },
                }),
            ...(this.options.readPool === undefined
                ? {}
                : {
                    readPool: () =>
                        this.options.readPool?.(store.header.cwd) ?? [],
                }),
            ...(this.options.subagentModel === undefined
                ? {}
                : { subagentModel: this.options.subagentModel }),
            readPolicy: () => delegatedSubagentPolicy(
                this.options.readPolicy === undefined
                    ? { allowSelf: true }
                    : this.options.readPolicy(store.header.cwd),
                store.header.delegation,
            ),
            requestMissingConfiguration: (request, context, signal) =>
                this.requestMissingSubagentConfiguration(
                    entry,
                    request,
                    context,
                    signal,
                ),
            relayToolApproval: async (update, sourceAgentId, sourceTask, signal) =>
                (await this.relayChildToolApproval(
                    entry,
                    update,
                    sourceAgentId,
                    sourceTask,
                    signal,
                )).decision,
            ...(this.options.modelFallback === undefined
                ? {}
                : { modelFallback: this.options.modelFallback }),
            ...(this.options.reviewer === undefined
                ? {}
                : { reviewer: this.options.reviewer }),
            readReviewer: () => this.readReviewer(),
            get reviewerFallbackEffort() {
                return registry.options.readConfiguredTurnPolicy?.()
                    .reviewerFallbackEffort;
            },
            get reviewerFallbackLevels() {
                return knownReasoningEfforts(
                    entry.modelSettings.provider ?? registry.defaultProvider,
                    entry.modelSettings.model,
                    registry.options.readPool?.(store.header.cwd),
                    {
                        ...registry.catalog,
                        ...(registry.options.home === undefined
                            ? {} : { userPath: join(registry.options.home, "pool.json") }),
                        repoRoot: store.header.cwd,
                    },
                );
            },
            mediateReviewDecision,
            ...(this.options.reviewers === undefined
                ? {}
                : { reviewers: this.options.reviewers }),
            ...(this.options.reviewLog === undefined
                ? {}
                : { reviewLog: this.options.reviewLog }),
            ...(this.options.permissionModes === undefined
                ? {}
                : { permissionModes: this.options.permissionModes }),
            ...(this.options.permissionRules === undefined
                ? {}
                : { permissionRules: this.options.permissionRules }),
        });
        entry.spawnSubagent = spawnSubagent;
        const applySubagentEffect = subagentEffectApplier(spawnSubagent);
        const boundCompaction = (): ReturnType<typeof bindCompaction> =>
            bindCompaction(
                this.options.compaction,
                adapter,
                {
                    ...(entry.modelSettings.provider === undefined
                        ? {}
                        : { provider: entry.modelSettings.provider }),
                    model: entry.modelSettings.model,
                    sessionId: store.header.id,
                },
                BUNDLED_COMPACTION_STRATEGIES,
                this.options.compactionModels,
                this.options.compactionOverrides,
                [
                    ...this.availableModels.filter((model) => model.contextWindow !== undefined),
                ],
            );
        const applyToolEffect: ApplyToolEffect = (effect, signal, context) => {
            if (effect.type === "spawn_async_subagent") {
                return this.spawnAsyncSubagent(
                    store,
                    effect,
                    context,
                    signal,
                );
            }
            if (effect.type === "list_subagents") {
                if (subagentListLimit(effect) === undefined) {
                    return Promise.resolve({ kind: "output", isError: true, output: JSON.stringify({ error: "invalid_page" }) });
                }
                const page = this.subagentSessions?.listSubagents(agent.id, effect)
                    ?? localListSubagents(this, agent.id, effect);
                return page.then((result) => ({
                    kind: "output" as const, isError: false,
                    output: JSON.stringify({
                        children: result.children.map(({ resident: _resident, ...row }) => row),
                        total: result.total,
                        next_cursor: result.nextCursor,
                    }),
                }));
            }
            if (effect.type === "read_subagent") {
                return this.subagentSessions?.readSubagent(agent.id, effect)
                    ?? localReadSubagent(this, agent.id, effect);
            }
            if (effect.type === "interrupt_subagent") {
                return this.subagentSessions?.interruptSubagent(agent.id, effect)
                    ?? localInterruptSubagent(this, agent.id, effect);
            }
            if (effect.type === "ask_parent") {
                return localAskParent(this, agent.id, effect, signal);
            }
            if (effect.type === "answer_subagent") {
                return this.subagentSessions?.answerSubagent(agent.id, effect)
                    ?? localAnswerSubagent(this, agent.id, effect);
            }
            if (effect.type === "answer_subagent_approval") {
                return this.subagentSessions?.answerSubagentApproval(agent.id, effect)
                    ?? localAnswerSubagentApproval(this, agent.id, effect);
            }
            if (effect.type === "message_subagent") {
                return this.messageSubagent(store, { ...effect, userWords: context.userWords ?? "" });
            }
            if (effect.type === "close_subagent") {
                return this.closeSubagent(agent.id, effect);
            }
            if (effect.type === "notify_parent") {
                return this.notifyParent(store, effect);
            }
            if (effect.type === "pool_add") {
                return this.applyPoolAddEffect(effect);
            }
            if (effect.type === "agent_roster") {
                return this.applyAgentRosterEffect(agent.id, effect.details);
            }
            if (effect.type === "agent_send") {
                return this.applyAgentSendEffect(agent.id, effect);
            }
            if (effect.type === "agent_inbox") {
                return this.applyAgentInboxEffect(agent.id, effect);
            }
            if (isProjectThreadEffect(effect)) {
                return applyProjectThreadEffect(this, agent.id, effect, signal);
            }
            if (isProjectDescriptionEffect(effect)) {
                return applyProjectDescriptionEffect(this, agent.id, effect, signal);
            }
            return applySubagentEffect(effect, signal, context);
        };
        const applyCommittedToolEffect: ApplyCommittedToolEffect = async (
            effect,
        ) => {
            if (effect.key !== "inbox.acknowledge") {
                throw new Error(`Unknown committed tool effect: ${effect.key}`);
            }
            const seq = effect.data.seq;
            if (!Number.isSafeInteger(seq) || (seq as number) <= 0) {
                throw new Error("Invalid inbox acknowledgement sequence");
            }
            if (entry.inbox === undefined) {
                throw new Error("inbox consumer closed before acknowledgement");
            }
            const acknowledged = entry.inbox.acknowledge(seq as number);
            if (acknowledged !== undefined) await acknowledged;
        };
        // The loop reads the access mode once, so a resumed session's narrowing must land first.
        await reconciled;
        const loopData: RunHeadlessLoopData = {
                sessionStartReason,
                eventLogPath,
                approvalMode: entry.approvalMode,
                unavailableTools: [...unavailableForSession],
                toolEnv: entry.identity?.env ?? {},
                instructionRoot,
                enabledToolEffects,
                enableUserInteraction: userCanAnswer,
                offerTools: startupProfile !== "prompt_only",
                loadOptionalContext: startupProfile === "default",
        };
        const adapterSpec = this.workerAdapterSpecFor(store, entry);
        const blockLatch = adapterSpec === undefined
            ? this.createInProcessBlockLatch(entry)
            : undefined;
        const loopServices: RunHeadlessLoopServices = {
                scratchDir: sessionScratchDir(store.header.id, this.options.home),
                ...(this.options.readToolOptions === undefined ? {} : { readToolOptions: this.options.readToolOptions }),
                sessionStore: store,
                ...(this.options.modelFailureLedger === undefined
                    ? {}
                    : { modelFailureLedger: this.options.modelFailureLedger }),
                eventBus: events,
                processRegistry: this.processRegistry,
                ...(this.options.createEffortPool === undefined
                    ? {}
                    : {
                        effortPool: this.options.createEffortPool(
                            store.header.cwd,
                        ),
                    }),
                readReviewer: () => this.readReviewer(),
                mediateReviewDecision,
                requestMediatedApproval: (call, reason, options) => {
                    const inbound = entry.workerOwnerRouter ?? entry.inbound;
                    return inbound === undefined
                        ? Promise.resolve({ behavior: "deny" as const, reason: "" })
                        : inbound.requestToolApproval(call, reason, options);
                },
                relayToolApproval: async (update, sourceAgentId, sourceTask, signal) =>
                    (await this.relayChildToolApproval(entry, update, sourceAgentId, sourceTask, signal)).decision,
                ...(this.options.reviewLog === undefined
                    ? {}
                    : { reviewLog: this.options.reviewLog }),
                get compaction() {
                    return boundCompaction();
                },
                ...(this.options.toolResults === undefined
                    ? {}
                    : { toolResults: this.options.toolResults }),
                applyToolEffect,
                requestMissingSubagentConfiguration:
                    (request, context, signal) =>
                        this.requestMissingSubagentConfiguration(
                            entry,
                            request,
                            context,
                            signal,
                        ),
                applyCommittedToolEffect,
                clientTools: agent.clientTools,
                extensionTools,
                haltCheck: () => blockLatch?.check() ?? entry.cutReason ?? limits?.haltReason(),
                ...(startupProfile !== "default"
                    || this.options.loadContextualContributions === undefined
                    ? {}
                    : {
                        loadContextualContributions:
                            this.options.loadContextualContributions,
                    }),
                checkSkillFile: skillFileRefusal,
                readPolicy: () => {
                    const reviewer = this.readReviewer();
                    const {
                        modelFallback: configuredFallback,
                        ...configured
                    } = registry.options.readConfiguredTurnPolicy?.() ?? {};
                    // A delegated session never falls back to another model.
                    const modelFallback = registry.options.modelFallback
                        ?? configuredFallback;
                    const reviewerFallbackLevels = configured.reviewerFallbackEffort === undefined
                        ? undefined
                        : knownReasoningEfforts(
                            entry.modelSettings.provider ?? this.defaultProvider,
                            entry.modelSettings.model,
                            this.options.readPool?.(store.header.cwd),
                            {
                                ...this.catalog,
                                ...(this.options.home === undefined
                                    ? {} : { userPath: join(this.options.home, "pool.json") }),
                                repoRoot: store.header.cwd,
                            },
                        );
                    return {
                        ...configured,
                        ...(reviewerFallbackLevels === undefined ? {} : { reviewerFallbackLevels }),
                        ...(store.header.delegation !== undefined
                                || modelFallback === undefined
                            ? {}
                            : { modelFallback }),
                        ...(registry.options.permissionModes === undefined
                            ? {}
                            : {
                                permissionModes:
                                    registry.options.permissionModes,
                            }),
                        ...(registry.options.permissionRules === undefined
                            ? {}
                            : {
                                permissionRules:
                                    registry.options.permissionRules,
                            }),
                        ...(reviewer === undefined ? {} : { reviewer }),
                        ...(registry.options.reviewers === undefined ? {} : {
                            reviewers: registry.options.reviewers,
                        }),
                        disabledPromptContributions:
                            disabledPromptContributions(),
                        ...(registry.options.promptContributionOrder
                                === undefined
                            ? {}
                            : {
                                promptContributionOrder:
                                    registry.options.promptContributionOrder,
                            }),
                        subagentPolicy: delegatedSubagentPolicy(
                            this.options.readPolicy === undefined
                                ? { allowSelf: true }
                                : this.options.readPolicy(store.header.cwd),
                            store.header.delegation,
                        ),
                    };
                },
                readModelSettings,
                readSubagentWindowSettings,
                readSelectedAgent: () => entry.selectedAgent,
                loadAgents,
                readApprovalMode: () => entry.approvalMode,
                ...(this.options.sandbox === undefined
                    ? {}
                    : {
                        readSandboxInspection: () =>
                            this.options.sandbox!.inspection(),
                    }),
                updateApprovalMode: (mode) =>
                    this.updateApprovalMode(agent.id, mode),
                ...(this.options.permissionPreferences === undefined ? {} : {
                    readPermissionPreferences: () =>
                        this.options.permissionPreferences!.list(),
                }),
                hooks,
                router: {
                    onInboundReady: (inbound) => {
                        entry.inbound = inbound;
                        entry.markLoopReady();
                        const reason = blockLatch?.check();
                        if (reason !== undefined) this.haltInProcess(entry, reason);
                        if (agent.attached) {
                            for (const change of this.options.readExtensionConfigDrift?.() ?? []) {
                                publishExtensionConfigDrift(agent, inbound, change);
                            }
                        }
                    },
                    hasPendingDeliveryTurn: () =>
                        entry.inbox?.hasAdmittedPending() === true,
                    onDeliveryTurnDiscarded: (reason) => {
                        agent.deliveryTurnDiscarded();
                        if (reason === "aborted") entry.inbox?.forgetWakes();
                    },
                    updateModelSettings: (patch) =>
                        this.updateModelSettings(agent.id, patch),
                    updateSessionModelSettings: (patch) =>
                        this.updateSessionModelSettings(agent.id, patch),
                    readSessionModelSettingsHistory: () =>
                        this.sessionModelSettingsHistory(agent.id),
                    updateSessionPermissionMode: (mode) =>
                        this.updateSessionPermissionMode(agent.id, mode),
                    selectAgent: (name) => this.selectAgentFor(agent.id, name),
                    listAgents: () => this.listAgentsFor(agent.id),
                    listCustomizationSources: async () => {
                        const pluginCatalog = readPluginCatalog();
                        return loadCustomizationCatalog({
                            workspace: store.header.cwd,
                            instructionRoot,
                            agents: await this.agentCatalogFor(
                                this.agents.get(agent.id)!,
                                pluginCatalog,
                            ),
                            pluginCatalog,
                        });
                    },
                    listSkills: () => this.listSkillsFor(agent.id),
                    invokeSkill: (name) =>
                        this.decideSkillInvocationFor(agent.id, name),
                    updateAgentDefaultPair: (name, pair) =>
                        this.updateAgentDefaultPairFor(agent.id, name, pair),
                    poolAdd: (poolEntry, onStep, poolOptions) =>
                        this.poolAdd(agent.id, poolEntry, onStep, poolOptions),
                    poolRemove: (poolEntry) =>
                        this.poolRemove(agent.id, poolEntry),
                    refreshCatalog: (provider) =>
                        this.refreshCatalog(agent.id, provider).then((result) =>
                            isCatalogRefreshRefusal(result) ? undefined : result),
                    poolName: (poolEntry, name) =>
                        this.poolName(agent.id, poolEntry, name),
                    poolMove: (poolEntry, delta) =>
                        this.poolMove(agent.id, poolEntry, delta),
                    ...(adapter === undefined ? {} : {
                        oneshot: (request, signal) =>
                            routedOneshot(
                                adapter,
                                { ...request, sessionId: store.header.id },
                                signal,
                            ),
                    }),
                    sendOneshotReply: (ownerId, reply) =>
                        agent.sendOneshotReply(ownerId, reply),
                    readApprovalModeOrigin: () =>
                        entry.store.approvalModeOrigin(),
                    ...(this.options.permissionPreferences === undefined
                        ? {}
                        : {
                            addPermissionPreference: async (when) => {
                                const added = await this.options
                                    .permissionPreferences!.add(when);
                                this.pushWorkerStateEverywhere();
                                return added;
                            },
                            removePermissionPreference: async (id) => {
                                const removed = await this.options
                                    .permissionPreferences!.remove(id);
                                this.pushWorkerStateEverywhere();
                                return removed;
                            },
                        }),
                    sessionFolders: sessionFolderControl(store),
                    updateSessionName: (name) =>
                        this.updateSessionName(agent.id, name),
                    sendTimelineReply: (ownerId, reply) =>
                        agent.sendTimelineReply(ownerId, reply),
                    sendSessionFolderReply: (ownerId, reply) =>
                        agent.sendSessionFolderReply(ownerId, reply),
                    sendSessionNameReply: (ownerId, reply) =>
                        agent.sendSessionNameReply(ownerId, reply),
                },
        };
        // Set only as the loop starts: a failed start reads it to decide whether a session_end may follow.
        entry.loopServices = loopServices;
        entry.run = (adapterSpec === undefined
            ? runHeadlessLoop(
                agent.engine,
                adapter,
                this.defaultModel,
                this.defaultReasoningEffort,
                loopData,
                loopServices,
            )
            : this.runInWorker({
                agent,
                store,
                entry,
                adapter: adapterSpec,
                data: loopData,
                services: loopServices,
                extensionTools,
            })
        ).catch(async (error: unknown) => {
            entry.inbox?.release();
            if (!agent.closed) {
                const failure = error instanceof Error ? error : new Error(String(error));
                entry.failure = failure;
                const failureId = randomUUID();
                const detail = failure.message.trim() || "Resident agent stopped unexpectedly";
                if (!(failure instanceof ReportedWorkerFailure)) {
                    try {
                        this.options.hostLog?.({
                            type: "resident_agent_failed",
                            level: "error",
                            session_id: agent.id,
                            message: detail,
                            stack: failure.stack ?? new Error(detail).stack,
                        });
                    } catch {
                    }
                }
                try {
                    await store.appendAgentFailure(failureId, detail);
                } catch {
                }
                agent.fail(failureId, detail);
            }
        }).finally(() => blockLatch?.close());
        if (this.options.inboxDelivery !== undefined) {
            const inboxDelivery = this.options.inboxDelivery;
            const admissionPath = kind === "interactive" && inboxDelivery.hasAdmissionPath();
            const inbox = inboxDelivery.attach({
                label: agent.id,
                actor: this.options.inboxActorForSession?.(agent.id) ?? null,
                repoRoot: agent.workspace,
                session: entry.identity?.name ?? agent.id,
                notify: (notice) => {
                    if (!agent.closed && !agent.failed) {
                        events.emit({
                            type: "notice",
                            key: "inbox",
                            count: notice.unreadCount,
                        });
                    }
                },
                canStartTurn: () => !agent.closed && !agent.failed,
                canWake: (candidate) => (kind === "interactive" && agent.attached)
                    || inboxDelivery.isDurablyAdmitted(candidate.seq),
                startTurn: (candidate) => {
                    const started = registryRoster.startAdmittedInboxTurn(this, entry, candidate);
                    // The inbox handles a rejection; the tracked copy only waits for the task to end.
                    this.trackDelivery(started.catch(() => undefined));
                    return started;
                },
                onStartFailure: (candidate: InboxAdmissionCandidate) => {
                    if (!agent.closed && !agent.failed && agent.attached) {
                        events.emit({
                            type: "task_notification",
                            deliveryId: `inbox-start:${candidate.seq}`,
                            sourceAgentId: agent.id,
                            content:
                                `Could not record a message from ${candidate.sourceFamily}; `
                                + "the inbox entry is still held.",
                            kind: "attention",
                        });
                    }
                },
                ...(admissionPath ? {
                    requestAdmission: (candidate: InboxAdmissionCandidate, signal: AbortSignal) =>
                        this.requestInboxAdmission(entry, candidate, signal),
                    onAdmissionFailure: (candidate: InboxAdmissionCandidate) => {
                        if (!agent.closed && !agent.failed && agent.attached) {
                            events.emit({
                                type: "task_notification",
                                deliveryId: `inbox-admission:${candidate.seq}`,
                                sourceAgentId: agent.id,
                                content:
                                    `Could not save admission for ${candidate.sourceFamily}; `
                                    + "the inbox entry is still held.",
                                kind: "attention",
                            });
                        }
                    },
                } : {}),
            });
            entry.inbox = inbox;
            agent.onAttachmentChanged((attached) => {
                inbox.clientAttachmentChanged(attached);
                if (attached) {
                    this.trackDelivery(inbox.pump());
                }
            });
            this.trackDelivery(inbox.pump());
        }
        agent.onAttachmentChanged((attached) => {
            if (attached) registryRoster.wakeForUnreadMessage(entry);
        });
        agent.onAttachmentChanged((attached) => {
            if (!attached || entry.inbound === undefined) return;
            // The attach replays its checkpoint and update window after this callback.
            queueMicrotask(() => {
                if (entry.inbound === undefined || !agent.attached) return;
                for (const change of this.options.readExtensionConfigDrift?.() ?? []) {
                    publishExtensionConfigDrift(agent, entry.inbound, change);
                }
            });
        });
        const pendingDeliveries = store.pendingDeliveries();
        for (const delivery of pendingDeliveries) {
            // The history carries an unread stop notice, so announcing it too would show it twice.
            if (registryRoster.isSessionStopNotice(delivery)) continue;
            events.emit({
                type: "task_notification",
                deliveryId: delivery.id,
                sourceAgentId: delivery.sourceAgentId,
                content: delivery.content,
                kind: delivery.kind ?? "completion",
                ...(delivery.sourceKind === undefined ? {} : { sourceKind: delivery.sourceKind }),
                ...(delivery.facts === undefined ? {} : { facts: { ...delivery.facts } }),
            });
        }
        // A next-step message never starts a turn here.
        const owesTurn = pendingDeliveries.some((delivery) =>
            delivery.deliverDuringTurn !== true
            && this.shouldWakeStoredDelivery?.(agent.id, delivery) !== false)
            || store.hasUnansweredDeliveryTurn()
            || registryRoster.stopHold(entry, store) === "restarting";
        // As before the restart, an unread next-step message wakes the session when a client attaches.
        entry.messageAwaitingClient = pendingDeliveries.some((delivery) => delivery.deliverDuringTurn === true);
        if (owesTurn) {
            agent.triggerDeliveryTurn();
        }
        return agent;
    }

    stopWaitTargets(): StopWaitTarget[] {
        const targets: StopWaitTarget[] = [];
        for (const [id, entry] of this.agents) {
            const agent = entry.agent;
            if (agent.idleForReplacement()) continue;
            // A blocked session runs nothing and its block survives the restart, so the wait does not hold for it.
            if (this.blockRefusalFor(id) !== undefined) continue;
            targets.push({
                session_id: id,
                name: entry.store.name() ?? null,
                status: agent.status === "idle" ? "queued" : agent.status,
            });
        }
        return targets;
    }

    workerAdapterSpecFor(
        store: SessionStore,
        entry: RegisteredAgentEntry,
    ): WorkerAdapterSpec | undefined {
        return registrySubagent.workerAdapterSpecFor(this, store, entry);
    }

    workerExtensions(): readonly VeraExtensionConfig[] | undefined {
        return registrySubagent.workerExtensions(this);
    }

    pushWorkerState(id: string): void {
        return registrySubagent.pushWorkerState(this, id);
    }

    pushWorkerStateEverywhere(): void {
        return registrySubagent.pushWorkerStateEverywhere(this);
    }

    liveWorkerCount(): number {
        return registrySubagent.liveWorkerCount(this);
    }

    async runInWorker(options: {
        readonly agent: ResidentAgent;
        readonly store: SessionStore;
        readonly entry: RegisteredAgentEntry;
        readonly adapter: WorkerAdapterSpec;
        readonly data: RunHeadlessLoopData;
        readonly services: RunHeadlessLoopServices;
        readonly extensionTools?: readonly RegisteredTool[];
    }): Promise<void> {
        return registrySubagent.runInWorker(this, options);
    }

    async requestInboxAdmission(
        entry: RegisteredAgentEntry,
        candidate: InboxAdmissionCandidate,
        signal: AbortSignal,
    ): Promise<InboxAdmissionDecision | undefined> {
        return registryRoster.requestInboxAdmission(this, entry, candidate, signal);
    }

    requestMissingSubagentConfiguration(
        entry: RegisteredAgentEntry,
        request: MissingSubagentConfigurationRequest,
        context: ToolEffectContext,
        signal: AbortSignal,
    ): Promise<SpawnModelResolution> {
        return registrySubagent.requestMissingSubagentConfiguration(this, entry, request, context, signal);
    }

    scheduleSubagentConfigurationBatch(
        batch: PendingSubagentConfigurationBatch,
    ): void {
        return registrySubagent.scheduleSubagentConfigurationBatch(this, batch);
    }

    async processMissingSubagentConfiguration(
        batch: PendingSubagentConfigurationBatch,
    ): Promise<void> {
        return registrySubagent.processMissingSubagentConfiguration(this, batch);
    }

    resolveConfiguredSubagentLaunch(
        entry: RegisteredAgentEntry,
        action: PendingSubagentLaunch,
    ): {
        readonly action: PendingSubagentLaunch;
        readonly resolution: SpawnModelResolution;
    } {
        return registrySubagent.resolveConfiguredSubagentLaunch(this, entry, action);
    }

    finishSubagentConfigurationBatch(
        batch: PendingSubagentConfigurationBatch,
        resolution: SpawnModelResolution,
    ): void {
        return registrySubagent.finishSubagentConfigurationBatch(this, batch, resolution);
    }

    completeSubagentConfigurationBatch(
        batch: PendingSubagentConfigurationBatch,
    ): void {
        return registrySubagent.completeSubagentConfigurationBatch(this, batch);
    }

    finishSubagentChoices(
        choices: readonly {
            readonly action: PendingSubagentLaunch;
            readonly resolution: SpawnModelResolution;
        }[],
        resolution: SpawnModelResolution,
    ): void {
        return registrySubagent.finishSubagentChoices(this, choices, resolution);
    }

    settlePendingSubagentLaunch(
        action: PendingSubagentLaunch,
        resolution: SpawnModelResolution,
    ): void {
        return registrySubagent.settlePendingSubagentLaunch(this, action, resolution);
    }

    async spawnAsyncSubagent(
        parentStore: SessionStore,
        effect: SpawnAsyncSubagentEffect,
        context: Parameters<ApplyToolEffect>[2],
        signal: AbortSignal,
    ): Promise<ToolOutput> {
        return registrySubagent.spawnAsyncSubagent(this, parentStore, effect, context, signal);
    }

    async messageSubagent(
        parentStore: SessionStore,
        effect: MessageSubagentEffect,
    ): Promise<ToolOutput> {
        return registrySubagent.messageSubagent(this, parentStore, effect);
    }

    async closeSubagent(
        callerId: string,
        effect: CloseSubagentEffect,
    ): Promise<ToolOutput> {
        return registrySubagent.closeSubagent(this, callerId, effect);
    }

    trackAsyncSubagentTurn(childId: string): void {
        return registrySubagent.trackAsyncSubagentTurn(this, childId);
    }

    monitorAsyncSubagent(
        parent: registrySubagent.SubagentParent,
        childEntry: RegisteredAgentEntry,
        attachment: AgentAttachment,
        completionSequence: number,
    ): void {
        return registrySubagent.monitorAsyncSubagent(this, parent, childEntry, attachment, completionSequence);
    }

    async notifyParent(
        childStore: SessionStore,
        effect: NotifyParentEffect,
    ): Promise<ToolOutput> {
        return registrySubagent.notifyParent(this, childStore, effect);
    }

    async deliverBackgroundResult(
        parent: registrySubagent.SubagentParent,
        childEntry: RegisteredAgentEntry,
        attachment: AgentAttachment,
        completionSequence: number,
    ): Promise<void> {
        return registrySubagent.deliverBackgroundResult(this, parent, childEntry, attachment, completionSequence);
    }

    async relayChildToolApproval(
        parent: RegisteredAgentEntry,
        update: ToolApprovalUiRequestUpdate,
        sourceAgentId: string,
        sourceTask: string,
        signal?: AbortSignal,
        timeoutMs?: number,
    ): Promise<registrySubagent.ChildApprovalRelayOutcome> {
        return registrySubagent.relayChildToolApproval(
            this,
            parent,
            update,
            sourceAgentId,
            sourceTask,
            signal,
            timeoutMs,
        );
    }

    trackDelivery(task: Promise<void>): void {
        return registrySubagent.trackDelivery(this, task);
    }

    /** Sends one notice per changed extension to every session listening in this process. */
    publishExtensionConfigChanges(changes: readonly ExtensionConfigChange[]): void {
        for (const entry of this.agents.values()) {
            if (entry.inbound === undefined) continue;
            for (const change of changes) {
                publishExtensionConfigChange(entry.inbound, change);
            }
        }
    }

    reserveId(id: string): void {
        return registryLifecycle.reserveId(this, id);
    }

    requireOpen(): void {
        return registryLifecycle.requireOpen(this);
    }
}

function publishExtensionConfigDrift(
    agent: ResidentAgent,
    inbound: InboundCommandRouter,
    change: ExtensionConfigChange,
): void {
    const text = extensionConfigNoticeText(change);
    if (agent.hasReplayNotice(EXTENSION_CONFIG_NOTICE_KEY, text)) return;
    publishExtensionConfigChange(inbound, change);
}

function publishExtensionConfigChange(
    inbound: InboundCommandRouter,
    change: ExtensionConfigChange,
): void {
    inbound.publishNotice({
        key: EXTENSION_CONFIG_NOTICE_KEY,
        text: extensionConfigNoticeText(change),
    });
}

async function pathExists(path: string): Promise<boolean> {
    try {
        await lstat(path);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
    }
}
