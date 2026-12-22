import type { HostOverrideSettingsPatch } from "./tool-settings-request.ts";
import { listedSelection, selectOnboardingModel } from "../providers/select-onboarding-model.ts";
import { createProviderSignInService } from "../providers/provider-sign-in.ts";
import { createConfiguredModelAdapter } from "../providers/configured.ts";
import { accessSync, constants, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve, basename } from "node:path";
import { configuredModelAssignments as modelOperationAssignments } from "../config.ts";
import { derivedModelName } from "../config/model-catalog.ts";
import { effectiveCatalog } from "../model/catalog.ts";
import { applyModelOperation } from "../model/model-operations.ts";
import { modelNameFromId } from "../model/model-names.ts";
import { admitModel } from "../model/admission.ts";
import { connectedProviderCatalogs, modelsFromConnectedCatalogs, type ProviderCatalogStateOptions } from "../providers/catalog-state.ts";
import { forgetProviderConnection } from "../providers/forget-provider.ts";
import { providerDisableRefusal } from "../providers/provider-disable-refusal.ts";
import { providerEnabled } from "../providers/provider-enabled.ts";
import { readModelCatalog } from "../providers/read-model-catalog.ts";
import { boundedRefusalReason, catalogRefreshRefusal, isCatalogRefreshRefusal, type CatalogRefreshRefusal } from "./catalog-refresh-refusal.ts";
import { resolveFeedUrl } from "./config-feed-url.ts";
import { ConfigEnvReferenceError, envReferenceName } from "../config/env-reference.ts";
import { ConfigEnvEndpointError, providerEndpointIdentity, resolveProviderEndpoint } from "../providers/config-env-endpoint.ts";

import {
    defaultVeraConfigPath,
    overridePatchDefaults,
    updateVeraConfigDefaults,
    type VeraConfig,
    type VeraProviderId,
} from "../config.ts";
import { loadEffectiveVeraConfig } from "../config/effective.ts";
import { createLiveEffectiveVeraConfigReader } from "../config/live-effective.ts";
import { eventLogRoot } from "../engine/events.ts";
import { canonicalPermissionPath } from "../engine/workspace-scope.ts";
import type { ModelTurnSettings } from "../engine/model-settings.ts";
import type { ToolReviewerSettings } from "../engine/reviewer.ts";
import type { ApprovalMode } from "../sdk/permissions.ts";
import type { ManagedProcessObservationHandlers } from "../tools/process-runtime.ts";
import {
    cachedProviderModels,
    readCachedWindowIndex,
    withCachedWindows,
} from "../model/cached-windows.ts";
import {
    DEFAULT_CATALOG_MAX_AGE_MS,
    providerCatalogCacheDir,
    readFreshProviderCatalogSnapshot,
    readSavedProviderCatalogSnapshot,
    removeStaleArenaSnapshot,
    writeProviderCatalogSnapshot,
} from "../model/catalog-cache.ts";
import {
    catalogRefreshScope,
    forgetCatalogRefreshRecord,
    writeCatalogRefreshRecord,
    type CatalogRefreshAttempt,
} from "../model/catalog-refresh-store.ts";
import { reduceModels } from "../model/catalog-reduction.ts";
import type {
    CatalogModel,
    ProviderCatalog,
} from "../model/catalog-shape.ts";
import { pooledModels } from "../model/catalog-view.ts";
import { isRefreshableProvider } from "../model/refreshable-providers.ts";
import type { SuggestedModel } from "../model/suggested-model.ts";
import type { ModelAdapter } from "../model/types.ts";
import {
    modelAvailabilityRecordPath,
    selectedVeraHome,
    VERA_HOME_ENV,
    veraBlockedDirectory,
    veraMachineDirectoryIn,
    veraArcDatabasePathIn,
} from "../profile-paths.ts";
import { sessionScratchRoot } from "../session-scratch.ts";
import { defaultReviewLogPath } from "../engine/review-log.ts";
import { createRequestOptionsSnapshotAdapter } from "../providers/routing.ts";
import { createArcAssessor, type AssessorModel } from "./arc-assessor.ts";
import { routedOneshot } from "./agent-registry/helpers.ts";
import { thisProcessBuildId } from "../release/stamp.ts";
import { defaultModelFailureLedgerPath } from "../store/model-failures.ts";
import { fileReadStamp } from "../store/read-cache.ts";
import {
    appendRestartRecord,
    clearRestartRecordsForSession,
    defaultRestartRecordPath,
    listRestartRecords,
    type RestartRecord,
} from "../store/restart-records.ts";
import {
    HOST_CAPABILITIES,
    HOST_CAPABILITY_ARC,
} from "./capabilities.ts";
import { createAsyncHostLogger, createHostLogger, defaultHostLogPath, hostErrorFields, type HostLog, type HostLogEntry } from "./host-log.ts";
import { observationFailureEntry, type ProcessObservationCoordinator } from "./process-observations.ts";
import {
    CATALOG_SCAN_MIN_FIRST_DELAY_MS,
    startCatalogRefreshTimer,
    type CatalogRefreshTimer,
} from "./catalog-refresh-timer.ts";
import { fetchCodexCatalogAtStart } from "./codex-start-refresh.ts";
import { createHostLockfile, defaultHostLockPath, defaultHostSocketPath } from "./lockfile.ts";
import { startClientWatchdog, type ClientWatchdog } from "./client-watchdog.ts";
import { removeStoppedPoolLock } from "./pool/worker-records.ts";
import { hasInterruptedPoolScan } from "./pool/crash-scan.ts";
import { stopRecordedWorkers } from "./pool/stop-worker.ts";
import { RestartLedger } from "./pool/restart-ledger.ts";
import { acquireHostStartupClaim, type HostStartupClaim } from "./startup-claim.ts";
import { startupClaimPath } from "./windows-pipe.ts";
import { HostSocketHeldError } from "./server.ts";
import { inspectWorkerRecords, settleWorkerRecords, type WorkerRecordScan } from "./pool/worker-record.ts";
import { occupiedWorkerSockets, workerCountFromReconnect } from "./pool/worker-sockets.ts";
import {
    LOG_PRUNE_INTERVAL_MS,
    logMaxAgeMs,
    openSidecarLogPaths,
    pruneLogs,
} from "./log-retention.ts";
import {
    pruneScratch,
    SCRATCH_PRUNE_INTERVAL_MS,
    scratchMaxAgeMs,
    type GuardedScratchDetach,
} from "./scratch-retention.ts";
import { createStorageMeasurer } from "./storage-measure.ts";
import {
    previewStorageCleanup,
    runStorageCleanup,
    type StorageCleanupOptions,
} from "./storage-cleanup.ts";
import { recoverCrashedTurns } from "./restart-scan.ts";
import { checkpointOpenStores } from "./store-checkpoint.ts";

import {
    type ExtensionRegistry,
    type ExtensionRegistryFailure,
} from "../extensions/registry.ts";
import { poolReachability } from "../model/assignment-reachability.ts";
import {
    CodexCatalogError,
    fetchCodexCatalog,
    readCodexCatalog,
    type CodexCatalogAuthorization,
} from "../model/codex-catalog.ts";
import { curatedCachePath, startCuratedRefresh } from "../model/curated-models.ts";
import { createPoolEffortPool } from "../model/effort-pool.ts";
import { createFeedRowReader } from "../model/feed-cache.ts";
import { feedResponseContainsUrlSecrets } from "../model/feed-http.ts";
import {
    refreshOpenAIProviderCatalog,
    type ProviderCatalogFailure,
    type ProviderCatalogRefreshResult,
} from "../model/openai-discovery.ts";
import {
    normalizeOpenRouterModels,
    refreshOpenRouterCatalogResult,
    type OpenRouterCatalogFailure,
    type OpenRouterCatalogRefreshOptions,
} from "../model/openrouter-catalog.ts";
import { admitToPool } from "../model/pool-admission.ts";
import { modelPricesCachePath, refreshModelPrices, type ModelPriceResult } from "../model/price-list.ts";
import {
    ModelAvailabilityStore,
    applyCatalogScan,
    trackedModels,
} from "../model/model-availability.ts";
import { loadPoolFile, userPoolFilePath } from "../model/pool-file-loader.ts";
import type { PoolFile } from "../model/pool-file.ts";
import {
    movePoolModel,
    namePoolModel,
    PoolFileWriteRefusedError,
    readUserPoolFile,
    setPoolMembership,
} from "../model/pool-file-store.ts";
import { reconcileSavedState } from "../migration/reconcile.ts";
import { poolNameRefusal } from "../model/pool-names.ts";
import {
    apiKey,
    createAuthStorage,
    defaultAuthStoragePath,
    type AuthStorage,
} from "../providers/auth-storage.ts";
import { endpointRequest, providerEndpointUrl } from "../providers/endpoint-url.ts";
import { catalogDiscoveryEndpoint, catalogMatchesEndpoint, catalogReferenceIdentity } from "../providers/catalog-endpoint.ts";
import { normalizeOllamaHost } from "../providers/ollama-openai.ts";
import { OPENAI_CODEX_PROVIDER_ID } from "../providers/openai-codex-oauth.ts";
import {
    configuredProviders,
    findConfiguredProvider,
    type ProviderDescriptor,
} from "../providers/registry.ts";
import { prepareStopForTarget, updateTargetProblem } from "../release/handoff.ts";
import {
    SchedulerRuntime,
    startSchedulerRuntime,
    type SchedulerRuntimeOptions,
} from "../scheduler/runtime.ts";
import { defaultSchedulePath, ScheduleStore } from "../scheduler/store.ts";
import {
    SCHEDULER_SOURCE,
    type EmittedScheduleRun,
} from "../scheduler/types.ts";
import {
    type ImportRoots,
} from "../session-import/discover.ts";
import { rememberSkillSettings } from "../skills/sources.ts";
import { defaultInboxPath, Inbox } from "../store/inbox.ts";
import { defaultSessionDirectory, readSessionHeader, SessionStore } from "../store/session-store.ts";
import { withSessionReservation, type RestoringSessions } from "./session-host/storage.ts";
import type { WatchSecretResolver } from "../watch/arc-connector.ts";
import {
    startWatchRuntimeIfConfigured,
    type WatchRuntime,
} from "../watch/runtime.ts";
import type { WatchConnector } from "../watch/source.ts";
import { AgentRegistry } from "./agent-registry.ts";
import type { RegisteredAgentEntry } from "./agent-registry/support.ts";
import { startPageServerProcess, type PageServerProcess } from "./page-server-process.ts";
import { readArcNodeId, readArcToken } from "./arc-identity.ts";
import { createHostArcOwner } from "./arc-lifecycle.ts";
import { executeArcTool } from "./arc-tool-handler.ts";
import { openHostArcStore } from "./arc-store.ts";
import { createConsumerRegistry } from "./consumers.ts";
import { InboxAdmissionPolicy } from "./inbox-admission.ts";
import { InboxDeliveryCoordinator } from "./inbox-delivery.ts";
import type { SpawnSessionFn } from "./inbox-spawn.ts";
import { requestHostIdentity, type CatalogRefreshOutcome } from "./protocol.ts";
import { startHostServer, type HostServer } from "./server.ts";
import type { SessionArtifacts } from "./session-trash.ts";
import {
    startSidecarRuntimeIfNeeded,
    type SidecarRuntime,
} from "./sidecar-runtime.ts";
import { StartupFindings } from "./startup-findings.ts";
import { StopWhenIdle, stopWaitWrapUpMessage, type CompletedHostStop, type StopWaitTarget } from "./stop-when-idle.ts";
import { offerInterruptingTurnMessage, offerTurnMessage } from "../engine/turn-message-slot.ts";
import { subagentPoolPolicy } from "./subagent-policy.ts";

import { startSessionHost, type SessionHost, type StartSessionHostOptions } from "./session-host.ts";
import { folderGrantProposals, revokeFolderGrant, startProjectCoordinator } from "./project-coordinator.ts";
import { isIncludedExtensionOn, PROJECTS_EXTENSION_ID, PROJECTS_OFF_MESSAGE } from "../extensions/included-state.ts";
import type { SessionHostServices } from "./session-host/types.ts";
import { inProcessWorkerSocket, prepareInProcessWorker, workerSessionOptions, type InProcessWorker } from "./pool/in-process.ts";
import type { SessionShard } from "./shard.ts";
import { prepareProcessWorker } from "./pool/process-worker.ts";
import { controlSocketPath } from "./pool/supervisor.ts";
import { cachedHostAuthStorage, createCredentialBroker } from "./pool/credentials.ts";
import type { GlobalChange } from "./pool/global-services.ts";
import type { WorkerGlobals } from "./pool/worker-globals.ts";
import type { WorkerExtensionServices } from "./pool/extension-catalog.ts";

// CRITICAL: the default is one session worker. Our load research measured one worker behind the host
// serving 100 sessions on under one core, while a larger pool used more CPU for the same throughput.
export const DEFAULT_SESSION_WORKERS = 1;
export { indexStoredSession } from "./session-host/storage.ts";

const MAX_SCHEDULE_WORK_ROWS = 50;

export interface StartResidentHostOptions {
    readonly config: VeraConfig;
    readonly pluginWorkerExtensions?: import("../plugins/catalog.ts").PluginWorkerExtensions;
    readonly onHostClaimed?: () => void | Promise<void>;
    readonly inProcessWorker?: boolean;
    readonly processWorker?: boolean;
    readonly processWorkerCount?: number;
    readonly processWorkerHeartbeatDeadlineMs?: number;
    readonly processWorkerHostGraceMs?: number;
    readonly skipStartupDiscovery?: boolean;
    // The Vera home itself, not the user's home. Every unset path below stays under it.
    readonly home?: string;
    // Where Claude Code and Codex keep their sessions. Read, never written.
    readonly importRoots?: ImportRoots;
    readonly configPath?: string;
    readonly createAdapter?: () => ModelAdapter;
    readonly socketPath?: string;
    readonly lockPath?: string;
    readonly pid?: number;
    readonly startedAt?: string;
    readonly buildId?: string;
    readonly projectRoot?: string;
    readonly sessionDirectory?: string;
    readonly blockedDirectory?: string;
    readonly permissionPreferencesPath?: string;
    readonly authStorage?: AuthStorage;
    readonly eventLogDirectory?: string;
    readonly trashSessionArtifacts?: (
        artifacts: SessionArtifacts,
    ) => Promise<void>;
    readonly modelFailureLedgerPath?: string;
    readonly inboxPath?: string;
    readonly inboxUserConfigPath?: string;
    readonly schedulePath?: string;
    readonly watchConnectors?: readonly WatchConnector[];
    readonly arcConfigPath?: string;
    readonly watchSecret?: WatchSecretResolver;
    readonly sidecarLogDirectory?: string;
    readonly sidecarGuardPath?: string;
    readonly spawnConsentPath?: string;
    readonly spawnSession?: SpawnSessionFn;
    readonly onExtensionFailure?: (
        failure: ExtensionRegistryFailure,
    ) => void;
    readonly startupLog?: HostLog;
    readonly startupFindings?: StartupFindings;
    readonly webRoot?: string;
    readonly startPageServer?: typeof startPageServerProcess;
    // Catalog requests only; model turns keep their own adapters.
    readonly catalogFetch?: typeof globalThis.fetch;
    // Tests point the Codex catalog at a fake endpoint.
    readonly codexCatalogBaseUrl?: string;
    // Shortens or re-clocks the daily catalog scan for tests.
    readonly catalogScan?: {
        readonly now?: () => number;
        readonly minDelayMs?: number;
        readonly intervalMs?: number;
    };
    readonly credentialFetch?: typeof globalThis.fetch;
    // Tests point models.dev refreshes at a fake endpoint.
    readonly modelPricesFetch?: typeof globalThis.fetch;
}

export interface HostHealth {
    readonly page_server: "ok" | "failed";
    readonly pageServerReason?: string;
    readonly workers?: readonly import("./pool/in-process.ts").WorkerHealth[];
}

export interface ResidentHost {
    readonly registry: AgentRegistry;
    readonly extensions: ExtensionRegistry;
    readonly server: HostServer;
    readonly shutdownRequested: Promise<void>;
    readonly shutdownCause?: () => HostShutdownCause;
    readonly health: HostHealth;
    readonly pageServerPid?: number;
    readonly buildId: string;
    readonly workerStopPids?: () => readonly number[];
    close(): Promise<void>;
}

export interface HostShutdownCause {
    readonly reason: CompletedHostStop["reason"] | "shutdown_if_idle" | "shutdown_for_replacement" | "shutdown_requested";
    readonly target_build_id?: string;
    readonly requester?: CompletedHostStop["requester"];
    readonly forced_by?: CompletedHostStop["forced_by"];
}

const activeResidentHostSockets = new Set<string>();

interface ResidentHostStartup {
    readonly claim: HostStartupClaim;
    readonly recovery: WorkerRecordScan;
    readonly interruptedScan: boolean;
    readonly settleRecovery: () => Promise<WorkerRecordScan>;
    readonly onClosed: () => void;
}

function hasWorkerRecovery(scan: WorkerRecordScan): boolean {
    return scan.recoverable.length > 0 || scan.stopped.length > 0 || scan.pending.length > 0 || scan.unrecorded.length > 0;
}

export async function startResidentHost(
    options: StartResidentHostOptions,
): Promise<ResidentHost> {
    requireHomeForOverrides(options);
    const home = selectedVeraHome(options.home);
    const socketPath = options.socketPath ?? defaultHostSocketPath(home);
    const lockPath = options.lockPath ?? defaultHostLockPath(home);
    const activeSocket = resolve(socketPath);
    if (activeResidentHostSockets.has(activeSocket)) throw new HostSocketHeldError(process.pid, socketPath, true);
    activeResidentHostSockets.add(activeSocket);
    let claim: HostStartupClaim | undefined;
    let started = false;
    try {
        claim = await acquireHostStartupClaim({ path: process.platform === "win32" ? startupClaimPath(home) : `${socketPath}.starting`, pid: options.pid });
        const diagnosis = await createHostLockfile({ path: lockPath, socketPath }).diagnose!();
        if (diagnosis.record !== undefined && !(diagnosis.wedged === true && diagnosis.record.pid === process.pid)) {
            throw new HostSocketHeldError(diagnosis.record.pid, socketPath, diagnosis.wedged !== true);
        }
        if (process.platform !== "win32") {
            const answering = await requestHostIdentity(socketPath);
            if (answering !== undefined) throw new HostSocketHeldError(answering.pid, socketPath, true);
        }
        const heartbeatDeadline = options.processWorkerHeartbeatDeadlineMs ?? 10_000;
        if (!Number.isFinite(heartbeatDeadline) || heartbeatDeadline <= 0) throw new Error("Invalid worker heartbeat deadline");
        const startupLog = options.startupLog ?? createHostLogger({ path: defaultHostLogPath(home) });
        const buildId = options.buildId ?? thisProcessBuildId();
        await options.onHostClaimed?.();
        const workers = await inspectWorkerRecords(home, buildId);
        const configuredCount = options.processWorkerCount ?? DEFAULT_SESSION_WORKERS;
        if (!Number.isSafeInteger(configuredCount) || configuredCount < 1) throw new Error("Invalid session worker count");
        let sockets = await occupiedWorkerSockets(home, configuredCount);
        const recorded = new Set([...workers.recoverable.map((worker) => worker.record.socket_path),
            ...workers.pending.map((worker) => worker.record.socket_path)]);
        let recovery: WorkerRecordScan = { ...workers, unrecorded: sockets.filter((socket) => !recorded.has(socket.path)) };
        if (recovery.unrecorded.length > 0 && recovery.stopped.length === 0) {
            recovery = { ...recovery, stopped: recovery.stale };
        }
        let resolved = options;
        if (hasWorkerRecovery(recovery)) {
            const count = workers.count ?? await workerCountFromReconnect(home, sockets, buildId) ?? configuredCount;
            sockets = await occupiedWorkerSockets(home, count);
            recovery = { ...recovery, unrecorded: sockets.filter((socket) => !recorded.has(socket.path)) };
            const changeMode = options.processWorker === false
                || (options.processWorker === true && count !== configuredCount);
            if (changeMode) {
                await stopRecordedWorkers(home);
                const remaining = await inspectWorkerRecords(home, buildId);
                const occupied = await occupiedWorkerSockets(home, remaining.count ?? configuredCount);
                if (remaining.recoverable.length > 0 || remaining.pending.length > 0 || occupied.length > 0) {
                    throw new Error("A session process is still running; the requested host cannot start.");
                }
                recovery = remaining;
            } else {
                resolved = { ...options, inProcessWorker: false, processWorker: true, processWorkerCount: count };
            }
        }
        const interruptedScan = hasWorkerRecovery(recovery) && await hasInterruptedPoolScan(lockPath, recovery);
        const host = await startHostRuntime(resolved, undefined, undefined, undefined, undefined, undefined, {
            claim, recovery, interruptedScan,
            settleRecovery: () => settleWorkerRecords(recovery, buildId, heartbeatDeadline,
                (pid) => startupLog({ type: "session_process_unresponsive", message: `Session process PID ${pid} is not answering.` })),
            onClosed: () => { activeResidentHostSockets.delete(activeSocket); },
        }) as ResidentHost;
        started = true;
        return host;
    } finally {
        try { await claim?.release(); }
        finally { if (!started) activeResidentHostSockets.delete(activeSocket); }
    }
}

export interface SessionWorkerRuntime {
    readonly sessionHost: SessionHost;
    setPageServerUrl(url: string | undefined): void;
    close(): Promise<void>;
}

export async function startSessionWorkerRuntime(
    options: StartResidentHostOptions, restoringSessions: RestoringSessions, shard?: SessionShard,
    workerGlobals?: WorkerGlobals,
    remoteExtensions?: WorkerExtensionServices,
    externalTurnsHeld?: () => boolean,
    processObservations?: ManagedProcessObservationHandlers,
): Promise<SessionWorkerRuntime> {
    return await startHostRuntime(options, restoringSessions, shard, workerGlobals, remoteExtensions, externalTurnsHeld, undefined, processObservations) as SessionWorkerRuntime;
}

async function startHostRuntime(
    options: StartResidentHostOptions, workerReservations?: RestoringSessions, shard?: SessionShard,
    workerGlobals?: WorkerGlobals,
    remoteExtensions?: WorkerExtensionServices,
    externalTurnsHeld?: () => boolean,
    startup?: ResidentHostStartup,
    processObservations?: ManagedProcessObservationHandlers,
): Promise<ResidentHost | SessionWorkerRuntime> {
    const startupStarted = performance.now();
    requireHomeForOverrides(options);
    const home = selectedVeraHome(options.home);
    const logDirectory = eventLogRoot(home);
    const hostLog = createHostLogger({ path: defaultHostLogPath(home) });
    const asyncHostLog = options.processWorker === true ? createAsyncHostLogger({ path: defaultHostLogPath(home) }) : undefined;
    const logRestart = (entry: HostLogEntry): void | Promise<void> => {
        if (asyncHostLog === undefined) {
            hostLog(entry);
            return;
        }
        return asyncHostLog(entry);
    };
    const startupLog = options.startupLog ?? hostLog;
    const timed = async <T>(
        phase: string,
        run: () => T | Promise<T>,
    ): Promise<T> => {
        const started = performance.now();
        try {
            const result = await run();
            startupLog({
                type: "host_startup_phase",
                phase,
                outcome: "completed",
                duration_ms: performance.now() - started,
            });
            return result;
        } catch (error) {
            startupLog({
                type: "host_startup_phase",
                phase,
                outcome: "failed",
                duration_ms: performance.now() - started,
            });
            throw error;
        }
    };
    // The config as it stands on disk, not as it stood when the host came up. Every setting below is read through this, so changing one in the settings pane reaches a session.
    const configPath = options.configPath ?? defaultVeraConfigPath(home);
    const poolPath = options.home === undefined
        ? undefined
        : join(home, "pool.json");
    if (workerReservations === undefined && (loadEffectiveVeraConfig({ path: configPath })?.diagnostics.filter((diagnostic) => diagnostic.reason !== "removed_setting").length ?? 0) === 0) {
        reconcileSavedState({
            home,
            configPath,
            ...(poolPath === undefined ? {} : { poolPath }),
            log: hostLog,
        });
    }
    let announceGlobalChange: (kind: GlobalChange) => void = () => {};
    const readConfig = createLiveEffectiveVeraConfigReader(options.config, {
        path: configPath,
        ...(options.processWorker === true
            ? {}
            : { onChange: () => announceGlobalChange("config") }),
    });
    const projectsOn = isIncludedExtensionOn(PROJECTS_EXTENSION_ID, options.config);
    const currentConfig = options.processWorker !== true ? readConfig : () => {
        const before = fileReadStamp(configPath);
        try {
            return readConfig();
        } finally {
            if (fileReadStamp(configPath) !== before) announceGlobalChange("config");
        }
    };
    if (options.processWorker === true) currentConfig();
    rememberSkillSettings(options.projectRoot);
    const currentReachability = () => poolReachability(
        loadPoolFile(poolPath === undefined ? {} : { userPath: poolPath }).merged,
    );
    const cacheDirectory = providerCatalogCacheDir(home);
    const socketPath = options.socketPath
        ?? defaultHostSocketPath(home);
    const lockPath = options.lockPath ?? defaultHostLockPath(home);
    if (options.inProcessWorker === true && options.processWorker === true) {
        throw new Error("Choose one session worker transport");
    }
    if (options.processWorker === true && (options.createAdapter !== undefined
        || options.trashSessionArtifacts !== undefined)) {
        throw new Error("Process workers require serializable host services");
    }
    const workerCount = options.processWorker === true
        ? options.processWorkerCount ?? DEFAULT_SESSION_WORKERS : 1;
    if (!Number.isSafeInteger(workerCount) || workerCount < 1
        || (options.processWorkerCount !== undefined && options.processWorker !== true)) {
        throw new Error("Invalid session worker count");
    }
    if (options.processWorker === true) {
        controlSocketPath(home);
        for (let index = 0; index < workerCount; index += 1) {
            const candidate = inProcessWorkerSocket(home, index);
            if (resolve(candidate) === resolve(socketPath)) throw new Error("The host and worker socket paths must differ");
        }
    }
    const workerSocket = options.inProcessWorker === true || options.processWorker === true
        ? inProcessWorkerSocket(home) : undefined;
    if (workerSocket !== undefined && resolve(workerSocket) === resolve(socketPath)) {
        throw new Error("The host and worker socket paths must differ");
    }
    let inProcessWorker: InProcessWorker | undefined;
    const restartRecordPath = defaultRestartRecordPath(home);
    let cutShortDays = options.config.cut_short_max_age_days ?? 3;
    const restartLedger = options.processWorker === true ? new RestartLedger(restartRecordPath) : undefined;
    const clearFailure = (error: unknown): void => {
        hostLog({
            type: "restart_records_clear_failed",
            message: error instanceof Error ? error.message : String(error),
        });
    };
    const forgetRestartRecords = (sessionId: string): void | Promise<void> => {
        if (workerGlobals !== undefined) return workerGlobals.request<void>("forgetRestartRecords", sessionId).catch(clearFailure);
        if (restartLedger !== undefined) return restartLedger.clear(sessionId).then(() => {}, clearFailure);
        try {
            clearRestartRecordsForSession(sessionId, restartRecordPath);
        } catch (error) {
            clearFailure(error);
        }
    };
    const recordWriteFailure = (error: unknown): void => {
        hostLog({
            type: "restart_record_write_failed",
            message: error instanceof Error ? error.message : String(error),
        });
    };
    const recordStopCut = (record: RestartRecord): void | Promise<void> => {
        if (restartLedger !== undefined) return restartLedger.append(record).catch(recordWriteFailure);
        try {
            appendRestartRecord(record, restartRecordPath);
        } catch (error) {
            recordWriteFailure(error);
        }
    };
    const modelFailureLedgerPath = options.modelFailureLedgerPath
        ?? defaultModelFailureLedgerPath(home);
    const sessionDirectory = options.sessionDirectory
        ?? defaultSessionDirectory(home);
    const sessionIdentityReservationRoot = options.sessionDirectory === undefined
        ? veraMachineDirectoryIn(home)
        : sessionDirectory;
    const eventLogDirectory = options.eventLogDirectory;
    const diskAuthStorage = options.authStorage
        ?? createAuthStorage({ path: defaultAuthStoragePath(home) });
    const authStorage = workerGlobals !== undefined ? {
        getCredential: diskAuthStorage.getCredential.bind(diskAuthStorage),
        setCredential: () => { throw new Error("Worker credentials are read only"); },
        deleteCredential: () => { throw new Error("Worker credentials are read only"); },
    } : options.processWorker === true
        ? cachedHostAuthStorage(diskAuthStorage, defaultAuthStoragePath(home), () => announceGlobalChange("auth"))
        : diskAuthStorage;
    const credentials = options.processWorker === true ? createCredentialBroker({
        authStorage,
        config: currentConfig,
        ...(options.credentialFetch === undefined ? {} : { fetch: options.credentialFetch }),
    }) : undefined;
    const codexAuthorization: CodexCatalogAuthorization | undefined = credentials === undefined ? undefined : {
        async resolve() {
            const lease = await credentials.lease(OPENAI_CODEX_PROVIDER_ID);
            if (lease.kind !== "oauth") throw new Error("Provider authorization is unavailable");
            return lease.authorization;
        },
        async refreshRejected(token) {
            const lease = await credentials.lease(OPENAI_CODEX_PROVIDER_ID, token);
            if (lease.kind !== "oauth") throw new Error("Provider authorization is unavailable");
            return lease.authorization;
        },
    };
    const recordCatalogAttempt = (
        provider: string,
        config: VeraConfig,
        outcome: CatalogRefreshAttempt["outcome"],
        previousModels?: readonly SuggestedModel[],
    ): void => {
        const descriptor = findConfiguredProvider(provider, config);
        if (descriptor === undefined || !providerEnabled(config, provider)) return;
        const cacheOptions = { cacheDir: cacheDirectory };
        const snapshot = readSavedProviderCatalogSnapshot(provider, cacheOptions);
        const usableSnapshot = snapshot !== undefined && catalogMatchesEndpoint(descriptor, snapshot, cacheOptions) ? snapshot : undefined;
        const hasSavedList = retainedCatalogList(provider, usableSnapshot, previousModels);
        try {
            const identity = catalogReferenceIdentity(descriptor, cacheOptions, usableSnapshot);
            writeCatalogRefreshRecord(provider, catalogRefreshScope(descriptor, identity), {
                at: new Date().toISOString(), outcome, hasSavedList,
            }, cacheOptions);
        } catch (error) {
            hostLog({ type: "catalog_refresh_record_failed", provider, ...hostErrorFields(error) });
        }
    };
    const discoversModelsAtStartup = workerReservations === undefined
        && options.createAdapter === undefined && options.skipStartupDiscovery !== true
        && currentConfig().model !== "";
    let models = await timed("model_discovery", () =>
        discoversModelsAtStartup
            ? discoverAvailableModels(
                options.config,
                authStorage,
                hostLog,
                cacheDirectory,
                catalogMaxAgeMs(options.config),
                (provider, outcome, previousModels) => recordCatalogAttempt(provider, options.config, outcome, previousModels),
            )
            : configuredCatalog(options.config, cacheDirectory)
    );
    let catalogRefreshes: Promise<void> = Promise.resolve();
    const startupFindings = options.startupFindings ?? new StartupFindings();
    // The record and the timer belong to the host that owns the catalogs.
    const modelAvailability = workerReservations === undefined
        ? new ModelAvailabilityStore(modelAvailabilityRecordPath(home), hostLog)
        : undefined;
    let catalogRefreshTimer: CatalogRefreshTimer | undefined;
    let catalogScanStopped = false;
    let lastManualFullRefreshAt: number | undefined;
    const trackedPoolPath = poolPath ?? join(home, "pool.json");

    const refreshModelDetails = (force: boolean): Promise<ModelPriceResult> => {
        const url = currentConfig().model_prices_url;
        if (url === "") return Promise.resolve({ source: "none" });
        return refreshModelPrices({
            path: modelPricesCachePath(home),
            force,
            ...(url === undefined ? {} : { url }),
            ...(options.modelPricesFetch === undefined ? {} : { fetch: options.modelPricesFetch }),
        }).catch((error: unknown) => {
            const refusal = error instanceof Error ? error.message : String(error);
            hostLog({ type: "model_details_refresh_failed", message: refusal });
            return { source: "none", refusal };
        });
    };

    const readTrackedPool = (): PoolFile | undefined => {
        try {
            accessSync(trackedPoolPath, constants.R_OK);
            if (!statSync(trackedPoolPath).isFile()) return undefined;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
        }
        try {
            return loadPoolFile({ userPath: trackedPoolPath }).merged;
        } catch {
            return undefined;
        }
    };

    const applyCatalogListings = (config: VeraConfig, listings: readonly CatalogRefreshListing[]): void => {
        const previous = models;
        for (const listing of listings) {
            if (!listing.attempted) continue;
            const outcome = listing.outcome.failure === undefined ? "success" : "failure";
            recordCatalogAttempt(listing.provider, config, outcome, outcome === "failure" ? previous : undefined);
        }
        models = applyCatalogRefreshListings(previous, config, listings, cacheDirectory);
    };

    const runDailyCatalogScan = async (): Promise<void> => {
        if (modelAvailability === undefined) return;
        const startedAt = Date.now();
        if (lastManualFullRefreshAt !== undefined
            && startedAt - lastManualFullRefreshAt < CATALOG_SCAN_MIN_FIRST_DELAY_MS) {
            hostLog({ type: "model_catalog_scan_skipped", reason: "recent_manual_refresh" });
            return;
        }
        const config = currentConfig();
        if (config.model === "") return;
        const [listings, details] = await Promise.all([
            refreshProviderCatalogListings(config, {
                authStorage,
                cacheDir: cacheDirectory,
                log: hostLog,
                ...(codexAuthorization === undefined ? {} : { authorization: codexAuthorization }),
                ...(options.catalogFetch === undefined ? {} : { fetch: options.catalogFetch }),
            }),
            refreshModelDetails(false),
        ]);
        if (details.refusal !== undefined) {
            hostLog({ type: "model_details_refresh_failed", message: details.refusal });
        }
        applyCatalogListings(config, listings);
        if (!catalogScanStopped) announceGlobalChange("catalog");

        let tracked = 0;
        let dropped = 0;
        try {
            const pool = readTrackedPool();
            if (pool === undefined) {
                hostLog({ type: "model_availability_pool_unreadable", path: trackedPoolPath });
            } else {
                const watched = trackedModels(config, pool);
                if (watched.droppedFavorites > 0) {
                    hostLog({ type: "model_availability_over_cap", dropped: watched.droppedFavorites });
                }
                const applied = applyCatalogScan(
                    modelAvailability.read(),
                    watched.models,
                    listings,
                    new Date(startedAt).toISOString(),
                    (notice) => hostLog({ type: "model_dropped", ...notice }),
                );
                tracked = watched.models.length;
                dropped = applied.dropped;
                modelAvailability.write(applied.next);
            }
        } catch (error) {
            hostLog({
                type: "model_availability_scan_failed",
                reason: error instanceof Error ? error.message : String(error),
            });
        }
        hostLog({
            type: "model_catalog_scan",
            source: "daily",
            tracked,
            dropped,
            outcomes: listings.map((entry) => entry.outcome),
        });
    };

    const scanCatalogsDaily = (): Promise<void> => {
        const scanned = catalogRefreshes.then(() => runDailyCatalogScan());
        catalogRefreshes = scanned.then(() => undefined, () => undefined);
        return scanned;
    };
    const blockedDirectory = options.blockedDirectory ?? veraBlockedDirectory(home);
    let inbox!: Inbox;
    let consumers: ReturnType<typeof createConsumerRegistry>;
    let inboxDelivery!: InboxDeliveryCoordinator;
    let scheduleStore!: ScheduleStore;
    let curatedRefresh: ReturnType<typeof startCuratedRefresh>;
    const workChangeListeners = new Set<() => void>();
    const notifyWorkChanged = (): void => {
        for (const listener of [...workChangeListeners]) {
            try {
                listener();
            } catch {
            }
        }
    };
    let watches: WatchRuntime | null = null;
    let scheduler: SchedulerRuntime | null = null;
    let sidecars: SidecarRuntime | null = null;
    let publishedSocketPath = socketPath;
    const closeSidecars = async (): Promise<void> => {
        catalogScanStopped = true;
        catalogRefreshTimer?.close();
        catalogRefreshTimer = undefined;
        curatedRefresh.close();
        await sidecars?.close();
        sidecars = null;
    };
    const closeInbox = async (): Promise<void> => {
        await watches?.close();
        await scheduler?.close();
        scheduleStore.close();
        inboxDelivery.close();
        await inboxDelivery.drainRemote();
        inbox.close();
    };
    let stopWaitNotifications = Promise.resolve();
    const hostStarted = Promise.withResolvers<boolean>();
    const arcOwner = workerReservations === undefined
        ? createHostArcOwner(veraArcDatabasePathIn(home), hostStarted.promise, (path) => openHostArcStore(path, undefined, hostLog), (error) => hostLog({
            type: "arc_store_close_failed",
            message: (error instanceof Error ? error.message : String(error)).slice(0, 1_024),
        }), (message) => hostLog({ type: "arc_store_record_failed", message }))
        : undefined;
    const stopWhenIdle: StopWhenIdle = new StopWhenIdle({
        waitingOn: (): readonly StopWaitTarget[] => registry.stopWaitTargets(),
        ...(options.processWorker === true ? {
            setTurnsHeld: (held: boolean) => inProcessWorker?.setTurnsHeld?.(held) ?? Promise.resolve(),
            replyBeforeWorkerCheck: true,
        } : {}),
        ...(workerSocket === undefined ? {} : {
            waitingOnAsync: () => inProcessWorker?.waitingOn() ?? Promise.resolve(registry.stopWaitTargets()),
        }),
        onStopped: async (cause, bypass) => {
            if (!await hostStarted.promise) return;
            if (options.processWorker === true && !bypass) await stopWaitNotifications;
            await closeHost(cause);
        },
        targetProblem: updateTargetProblem,
        prepare: prepareStopForTarget,
        offerWrapUp: async (sessionId, kind, notes) => {
            const message = stopWaitWrapUpMessage(kind, notes);
            if (inProcessWorker?.offerWrapUp !== undefined) {
                return await inProcessWorker.offerWrapUp(sessionId, message.text, message.transcript);
            }
            const entry = registry.agents.get(sessionId);
            if (entry?.blockHeld?.() === true) return false;
            if (entry?.worker !== undefined) {
                return await entry.worker.offerTurnMessage?.(message, 2_000) ?? false;
            }
            return entry?.inbound === undefined ? false : offerTurnMessage(entry.inbound, message);
        },
        interruptWrapUp: async (sessionId, deadlineAt) => {
            const message = {
                text: "Vera is restarting for an update. Your current work has ended. You may leave one short note of what you completed and what remains, or finish silently. Start nothing new.",
                transcript: "Asked to close for an update.",
            };
            if (inProcessWorker?.interruptWrapUp !== undefined) {
                return await inProcessWorker.interruptWrapUp(sessionId, message.text, message.transcript, deadlineAt);
            }
            const entry = registry.agents.get(sessionId);
            if (entry?.worker !== undefined) {
                return await entry.worker.interruptTurnMessage?.({ ...message, deadlineAt }, 2_000) ?? false;
            }
            return entry?.inbound === undefined ? false : offerInterruptingTurnMessage(entry.inbound, message, deadlineAt);
        },
        cutSession: (sessionId, reason, stopCause) => inProcessWorker === undefined
            ? registry.cutSessionForStop(sessionId, reason, stopCause)
            : inProcessWorker.cutSession(sessionId, reason, stopCause),
        ...(workerGlobals === undefined ? { recordCut: recordStopCut } : {}),
    });
    if (options.processWorker === true) {
        stopWhenIdle.observe((event) => {
            stopWaitNotifications = stopWaitNotifications.then(async () => {
                await inProcessWorker?.publishStopWait?.(event);
            }).catch(() => {});
        });
    }
    const recentScheduleRuns = (): readonly EmittedScheduleRun[] => {
        try {
            return scheduleStore.recentlyEmitted(MAX_SCHEDULE_WORK_ROWS);
        } catch {
            return [];
        }
    };
    let setupCatalogConfig = (): VeraConfig => currentConfig();
    const idleCatalogOptions: ProviderCatalogStateOptions = {
        authStorage, cacheDir: cacheDirectory, modelPricesPath: modelPricesCachePath(home),
    };
    let setupCatalogOptions = (): ProviderCatalogStateOptions => idleCatalogOptions;
    let sharedServices: SessionHostServices | undefined;
    const restoringSessions: RestoringSessions = workerReservations ?? new Map();
    let pageServerUrl: string | undefined;
    const arcTool: StartSessionHostOptions["arcTool"] = arcOwner === undefined
        ? undefined
        : (name, input, sessionId, signal) => executeArcTool(arcOwner, name, input, sessionId, signal);
    const sessionOptions: StartSessionHostOptions = {
        sessions: "all",
        ...(arcTool === undefined ? {} : { arcTool }),
        ...(workerReservations === undefined ? {} : { sessionWorker: true }),
        ...(workerReservations === undefined || options.pluginWorkerExtensions === undefined
            ? {}
            : { pluginWorkerExtensions: options.pluginWorkerExtensions }),
        ...(options.processWorker === true ? { disableTurnWorker: true } : {}),
        ...(workerGlobals === undefined ? {} : { workerGlobals }),
        ...(processObservations === undefined ? {} : { processObservations }),
        ...(credentials === undefined ? {} : { hostCredentialLease: credentials.lease }),
        ...(options.processWorker === true ? { onPreferencesChanged: () => announceGlobalChange("preferences") } : {}),
        onToolDescriptionChanged: (extensionId, name, description) => {
            inProcessWorker?.notifyToolDescriptionChanged(extensionId, name, description);
        },
        ...(options.processWorker === true ? { poolHost: true } : {}),
        ...(remoteExtensions === undefined ? {} : { remoteExtensions }),
        config: options.config,
        home, configPath, cacheDirectory, currentConfig, currentReachability,
        sessionDirectory, sessionIdentityReservationRoot, blockedDirectory, restoringSessions,
        ...(shard === undefined ? {} : { shard }),
        modelFailureLedgerPath, authStorage, hostLog, startupLog, startupFindings, timed,
        permissionPreferencesPath: options.permissionPreferencesPath,
        eventLogDirectory,
        importRoots: options.importRoots,
        createAdapter: options.createAdapter,
        onExtensionFailure: options.onExtensionFailure,
        trashSessionArtifacts: options.trashSessionArtifacts,
        turnsHeld: () => stopWhenIdle.holdsTurns || externalTurnsHeld?.() === true,
        inboxActorForSession: () => readArcNodeId(options.arcConfigPath),
        pageServerUrl: () => pageServerUrl,
        forgetRestartRecords,
        recentScheduleRuns,
        onWorkChanged: (listener) => {
            workChangeListeners.add(listener);
            return () => { workChangeListeners.delete(listener); };
        },
        createServices: (createAdapter, sessionWorker) => {
            if (sharedServices !== undefined) {
                if (sessionWorker !== true) return sharedServices;
                return {
                    ...sharedServices,
                    inboxDelivery: new InboxDeliveryCoordinator(createConsumerRegistry(inbox, undefined, true), {
                        admissionFor: (repoRoot) => repoRoot === undefined
                            ? undefined
                            : InboxAdmissionPolicy.fromConfig(
                                options.config, repoRoot, options.inboxUserConfigPath ?? configPath,
                            ),
                    }),
                };
            }
            const inboxPath = options.inboxPath ?? defaultInboxPath(home);
            inbox = workerReservations === undefined ? Inbox.open(inboxPath) : Inbox.openReadOnly(inboxPath);
            consumers = createConsumerRegistry(inbox, undefined, workerReservations !== undefined);
            inboxDelivery = new InboxDeliveryCoordinator(consumers, {
                admissionFor: (repoRoot) => repoRoot === undefined
                    ? undefined
                    : InboxAdmissionPolicy.fromConfig(
                        options.config,
                        repoRoot,
                        options.inboxUserConfigPath ?? configPath,
                        workerGlobals === undefined ? undefined
                            : (family) => workerGlobals.request<void>("inboxRemember", family),
                        options.processWorker === true ? () => announceGlobalChange("config") : undefined,
                        workerGlobals === undefined ? undefined
                            : (family, repoRoot) => workerGlobals.request<void>("inboxRememberRepo", family, repoRoot),
                    ),
            });
            const schedulePath = options.schedulePath ?? defaultSchedulePath(home);
            scheduleStore = workerReservations === undefined
                ? ScheduleStore.open(schedulePath) : ScheduleStore.openReadOnly(schedulePath);
            const curatedUrl = resolveFeedUrl(options.config.curated_models_url, "curated_models_url", hostLog);
            const feedUrl = resolveFeedUrl(options.config.model_feed_url, "model_feed_url", hostLog);
            const curatedUnavailable = options.config.curated_models_url !== undefined
                && envReferenceName(options.config.curated_models_url) !== undefined && curatedUrl === undefined;
            curatedRefresh = workerReservations === undefined && !curatedUnavailable
                ? startCuratedRefresh({
                    path: curatedCachePath(home),
                    ...(options.processWorker === true ? {
                        onResult: (result) => {
                            if (result.source === "fetched") announceGlobalChange("catalog");
                        },
                    } : {}),
                    ...(curatedUrl === undefined ? {} : { url: curatedUrl }),
                    ...(options.config.curated_models_url !== undefined
                        && envReferenceName(options.config.curated_models_url) !== undefined ? { protectUrl: true } : {}),
                })
                : { close: () => {} };
            catalogRefreshTimer = modelAvailability === undefined
                ? undefined
                : startCatalogRefreshTimer({
                    readLastScanAt: () => modelAvailability.read()?.last_scan_at,
                    scan: scanCatalogsDaily,
                    log: hostLog,
                    ...(options.catalogScan ?? {}),
                });
            const readFeedRow = createFeedRowReader({
                ...(feedUrl === undefined ? {} : { url: feedUrl }),
                ...(options.config.model_feed_url !== undefined
                    && envReferenceName(options.config.model_feed_url) !== undefined ? { protectUrl: true } : {}),
            });
            const refreshProviderCatalogNow = async (
                provider: string,
                detailsRefresh: Promise<unknown>,
            ): Promise<readonly SuggestedModel[] | CatalogRefreshRefusal> => {
                const config = setupCatalogConfig();
                if (currentConfig().model === "") return catalogRefreshRefusal("No model is selected.");
                const previousModels = models;
                let attempted = false;
                let succeeded = false;
                try {
                    if (findConfiguredProvider(provider, config) === undefined) return catalogRefreshRefusal("This provider is not configured.");
                    if (!providerEnabled(config, provider)) return catalogRefreshRefusal("This provider is turned off.");
                    const descriptor = configuredProviders(config)
                        .find((entry) => entry.id === provider);
                    if (descriptor !== undefined && descriptor.baseUrl !== undefined && descriptor.protocol !== undefined
                        && (descriptor.protocol === "anthropic-messages" || descriptor.behaviorId === "openrouter")) {
                        const stored = authStorage.getCredential(provider);
                        const key = stored?.type === "api_key" ? stored.key : descriptor.envVar === undefined ? undefined : process.env[descriptor.envVar];
                        attempted = true;
                        const resolved = resolveProviderEndpoint(descriptor, config);
                        let catalog: ProviderCatalog;
                        try {
                            catalog = await readModelCatalog({
                                provider, baseUrl: resolved.baseUrl!, protocol: descriptor.protocol, apiKey: key,
                                ...(envReferenceName(descriptor.baseUrl) === undefined ? {} : {
                                    endpointIdentity: providerEndpointIdentity(
                                        providerEndpointUrl(descriptor.baseUrl, "/models"),
                                        providerEndpointUrl(resolved.baseUrl!, "/models"),
                                        cacheDirectory,
                                    ),
                                }),
                                ...(options.catalogFetch === undefined ? {} : { fetch: options.catalogFetch }),
                                ...(descriptor.behaviorId === "openrouter" ? { normalize: normalizeOpenRouterModels } : {})
                            });
                        } catch (error) {
                            return catalogRefreshRefusal(catalogErrorReason(error, descriptor.baseUrl, key));
                        }
                        writeProviderCatalogSnapshot(catalog, {
                            cacheDir: cacheDirectory,
                        });
                        models = modelsFromConnectedCatalogs(config, models, {
                            authStorage,
                            cacheDir: cacheDirectory,
                            modelPricesPath: modelPricesCachePath(home),
                        });
                        succeeded = true;
                        return models;
                    }
                    if (provider === OPENAI_CODEX_PROVIDER_ID) {
                        if (!hasCodexCredential(authStorage)) return catalogRefreshRefusal("The provider is not signed in.");
                        attempted = true;
                        const outcome = await refreshCodexCatalog(authStorage, {
                            log: hostLog,
                            cacheDir: cacheDirectory,
                            ...(codexAuthorization === undefined ? {} : { authorization: codexAuthorization }),
                            ...(options.catalogFetch === undefined ? {} : { fetch: options.catalogFetch }),
                        });
                        if (outcome === undefined) return catalogRefreshRefusal(REFRESH_FAILURE_REASON.unavailable);
                        if (outcome.failure !== undefined) return catalogRefreshRefusal(REFRESH_FAILURE_REASON[outcome.failure]);
                        const rows = discoveredCodexModels(config, {
                            authStorage,
                            cacheDir: cacheDirectory,
                        });
                        models = withProviderRefreshability(
                            replaceProviderRows(models, provider, rows),
                            config,
                        );
                        succeeded = true;
                        return models;
                    }
                    if (!isRefreshableProvider(provider, config)) return catalogRefreshRefusal("This provider has no model list to refresh.");
                    if (descriptor?.behaviorId === "ollama") {
                        attempted = true;
                        const discovered = await discoverConfiguredOllama(config, {
                            log: hostLog,
                            cacheDir: cacheDirectory,
                            ...(options.catalogFetch === undefined ? {} : { fetch: options.catalogFetch }),
                        }, true);
                        if (!discovered.available) {
                            return catalogRefreshRefusal(REFRESH_FAILURE_REASON[discovered.persistenceFailed ? "persistence_failed" : "unavailable"]);
                        }
                        models = replaceProviderRows(
                            models,
                            provider,
                            discovered.models,
                            config.provider === provider
                                ? {
                                    provider,
                                    model: config.model,
                                    label: config.model,
                                    description: "configured model",
                                }
                                : undefined,
                        );
                        succeeded = true;
                        return models;
                    }
                    attempted = true;
                    const standard = await standardProviderModels(
                        descriptor,
                        config,
                        authStorage,
                        {
                            cacheDir: cacheDirectory,
                            maxAgeMs: 0,
                            ...(options.catalogFetch === undefined ? {} : { fetch: options.catalogFetch }),
                        },
                    );
                    attempted = standard.attempted;
                    if (standard.failure !== undefined) return catalogRefreshRefusal(REFRESH_FAILURE_REASON[standard.failure]);
                    if (!standard.attempted) return catalogRefreshRefusal(REFRESH_FAILURE_REASON.unavailable);
                    models = withProviderRefreshability(
                        replaceProviderRows(
                            models,
                            provider,
                            standard.models,
                            config.provider === provider
                                ? {
                                    provider,
                                    model: config.model,
                                    label: config.model,
                                    description: "configured model",
                                }
                                : undefined,
                        ),
                        config,
                    );
                    succeeded = true;
                    return models;
                } catch (error) {
                    const rawEndpoint = findConfiguredProvider(provider, config)?.baseUrl;
                    if (error instanceof ConfigEnvReferenceError || error instanceof ConfigEnvEndpointError
                        || (rawEndpoint !== undefined && envReferenceName(rawEndpoint) !== undefined)) {
                        hostLog({ type: "provider_discovery_failed", provider, message: safeDiscoveryError(error, rawEndpoint) });
                        return catalogRefreshRefusal(catalogErrorReason(error, rawEndpoint, undefined));
                    }
                    throw error;
                } finally {
                    if (attempted && !succeeded) {
                        models = withoutMismatchedReferenceRows(models, config, provider, cacheDirectory);
                    }
                    if (attempted) recordCatalogAttempt(provider, config, succeeded ? "success" : "failure", succeeded ? undefined : previousModels);
                    await detailsRefresh;
                    announceGlobalChange("catalog");
                }
            };
            return sharedServices = {
                inboxDelivery,
                models: {
                    readAvailableModels: () => models,
                    refreshAvailableModels: options.createAdapter === undefined
                        ? () => {
                            const config = setupCatalogConfig();
                            models = withProviderRefreshability(modelsFromConnectedCatalogs(config, models, setupCatalogOptions()), config);
                            return models;
                        }
                        : undefined,
                    providerCatalogs: () => connectedProviderCatalogs(setupCatalogConfig(), setupCatalogOptions()),
                    // The draft read as an in-memory listing: the model step asks before the snapshot is saved.
                    catalogOptions: () => setupCatalogOptions(),
                    refreshableProviders: () => {
                        const config = setupCatalogConfig();
                        return connectedProviderCatalogs(config, setupCatalogOptions())
                            .filter((provider) => providerEnabled(config, provider.id))
                            .filter((provider) => isRefreshableProvider(provider.id, config)
                                || (provider.id === OPENAI_CODEX_PROVIDER_ID && hasCodexCredential(authStorage))
                                || configuredProviders(config).find((row) => row.id === provider.id)?.protocol === "anthropic-messages")
                            .map((provider) => provider.id);
                    },
                    refreshCatalog: (provider) => {
                        const details = refreshModelDetails(true);
                        const refreshed = catalogRefreshes.then(() => refreshProviderCatalogNow(provider, details));
                        // The queue carries the turn, not its failure: one refresh that throws must not leave every later one rejected.
                        catalogRefreshes = refreshed.then(() => undefined, () => undefined);
                        return refreshed;
                    },
                    readPool: (repoRoot) => {
                        const config = currentConfig();
                        return pooledModels(models, {
                            ...scoped(repoRoot), ...(options.processWorker === true ? { userPath: join(home, "pool.json") } : {}),
                        }).filter((entry) => providerEnabled(config, entry.provider));
                    },
                    createEffortPool: (repoRoot) => {
                        const pool = createPoolEffortPool({
                            ...scoped(repoRoot),
                            ...(options.processWorker === true ? { userPath: join(home, "pool.json"), path: join(home, "pool.json") } : {}),
                            onWriteRefused: (error) =>
                                hostLog({ type: "pool_write_refused", message: error.message }),
                        });
                        return options.processWorker === true ? {
                            ...pool,
                            recordLearned(ref, key, fact) {
                                pool.recordLearned(ref, key, fact);
                                announceGlobalChange("pool");
                            },
                        } : pool;
                    },
                    readPolicy: (repoRoot) => {
                        const config = currentConfig();
                        return {
                            ...subagentPoolPolicy({ ...scoped(repoRoot), config }),
                            candidates: pooledModels(models, { ...scoped(repoRoot), includeUncurated: true })
                                .filter((entry) => providerEnabled(config, entry.provider)),
                        };
                    },
                    admitToPool: (entry, onStep, admissionOptions) => {
                        const config = currentConfig();
                        if (config.model === "") throw new Error("Repair the home config or complete provider setup first.");
                        return admitToPool(entry, onStep, {
                            ...admissionOptions,
                            ...(options.processWorker === true ? { path: join(home, "pool.json") } : {}),
                            createAdapter: (provider) => createRequestOptionsSnapshotAdapter(
                                (selected) => createAdapter(selected),
                                provider,
                                config,
                            ),
                            readFeedRow,
                            onWriteRefused: (error) =>
                                hostLog({ type: "pool_write_refused", message: error.message }),
                        }).then((outcome) => {
                            if (outcome.verdict === "added") announceGlobalChange("pool");
                            return outcome;
                        });
                    },
                    removeFromPool: (entry) => {
                        refusedPoolWrite(() => {
                            setPoolMembership([`${entry.provider}/${entry.model}`], false,
                                options.processWorker === true ? { path: join(home, "pool.json") } : {});
                        }, hostLog);
                        announceGlobalChange("pool");
                    },
                    namePoolEntry: (entry, name, repoRoot) => {
                        const id = `${entry.provider}/${entry.model}`;
                        const merged = loadPoolFile({ repoRoot,
                            ...(options.processWorker === true ? { userPath: join(home, "pool.json") } : {}) }).merged;
                        if (
                            name !== null
                            && poolNameRefusal(merged, id, name) !== undefined
                        ) {
                            return false;
                        }
                        let named = false;
                        const refused = refusedPoolWrite(() => {
                            const file = namePoolModel(id, name ?? undefined,
                                options.processWorker === true ? { path: join(home, "pool.json") } : {});
                            named = file.models[id] !== undefined
                                && file.models[id]?.name === (name ?? undefined);
                        }, hostLog);
                        if (refused === undefined && named) announceGlobalChange("pool");
                        return refused === undefined && named;
                    },
                    movePoolEntry: (entry, delta) => {
                        const id = `${entry.provider}/${entry.model}`;
                        let held = false;
                        const refused = refusedPoolWrite(() => {
                            const poolOptions = options.processWorker === true ? { path: join(home, "pool.json") } : {};
                            held = Object.hasOwn(readUserPoolFile(poolOptions).models, id);
                            if (held) movePoolModel(id, delta, poolOptions);
                        }, hostLog);
                        if (refused === undefined && held) announceGlobalChange("pool");
                        return refused === undefined && held;
                    },
                    updateModelDefaults: (settings) => {
                        updateVeraConfigDefaults({
                            provider: settings.provider as VeraConfig["provider"],
                            model: settings.model,
                            // Explicitly null rather than omitted: settings that carry no effort mean the accepted model has none, so a stored default from an earlier model must not survive into the next.
                            reasoning_effort: settings.reasoningEffort ?? null,
                        }, options.processWorker === true ? { path: configPath } : {});
                        announceGlobalChange("config");
                    },
                    contextLimit: () => currentConfig().context_limit,
                    coordinatorContextLimit: () => currentConfig().projects?.coordinator_context_limit,
                    updateContextLimit: (limit) => {
                        updateVeraConfigDefaults({ context_limit: limit }, options.processWorker === true ? { path: configPath } : {});
                        announceGlobalChange("config");
                    },
                    updateCoordinatorContextLimit: (limit) => {
                        updateVeraConfigDefaults({ projects: { coordinator_context_limit: limit } }, options.processWorker === true ? { path: configPath } : {});
                        announceGlobalChange("config");
                    },
                    updateApprovalDefault: (mode) => {
                        updateVeraConfigDefaults({ approval_mode: mode }, options.processWorker === true ? { path: configPath } : {});
                        announceGlobalChange("config");
                    },
                    writeReviewer: (settings) => {
                        if (settings === null || settings.models.length === 0) {
                            updateVeraConfigDefaults({
                                model_assignment: { assignment: "reviewer", binding: null },
                            }, options.processWorker === true ? { path: configPath } : {});
                            announceGlobalChange("config");
                            return;
                        }
                        const defaultProvider = currentConfig().provider;
                        updateVeraConfigDefaults({
                            model_assignment: {
                                assignment: "reviewer",
                                binding: {
                                    models: settings.models.slice(0, 2).map((model) => {
                                        const provider = (model.provider ?? defaultProvider) as VeraProviderId;
                                        return {
                                            name: derivedModelName(provider, model.model),
                                            provider,
                                            model: model.model,
                                            ...(model.reasoningEffort === undefined
                                                ? {}
                                                : { reasoning_effort: model.reasoningEffort }),
                                        };
                                    }),
                                },
                            },
                        }, options.processWorker === true ? { path: configPath } : {});
                        announceGlobalChange("config");
                    },
                    updateOverrides: (patch) => {
                        updateVeraConfigDefaults(overridePatchDefaults(patch), options.processWorker === true ? { path: configPath } : {});
                        announceGlobalChange("config");
                    },
                    ...(workerGlobals === undefined ? {} : {
                        readAvailableModels: () => workerGlobals.models(),
                        refreshAvailableModels: () => workerGlobals.models(),
                        providerCatalogs: () => workerGlobals.providerCatalogs(),
                        refreshableProviders: () => workerGlobals.refreshableProviders(),
                        refreshCatalog: (provider: string) => workerGlobals.refreshCatalog(provider),
                        readPool: (repoRoot?: string) => {
                            const config = currentConfig();
                            return pooledModels(workerGlobals.models(), {
                                ...scoped(repoRoot), userPath: join(home, "pool.json"),
                            }).filter((entry) => providerEnabled(config, entry.provider));
                        },
                        readPolicy: (repoRoot?: string) => {
                            const config = currentConfig();
                            return {
                                ...subagentPoolPolicy({ ...scoped(repoRoot), config, userPath: join(home, "pool.json") }),
                                candidates: pooledModels(workerGlobals.models(), {
                                    ...scoped(repoRoot), userPath: join(home, "pool.json"), includeUncurated: true,
                                }).filter((entry) => providerEnabled(config, entry.provider)),
                            };
                        },
                        createEffortPool: (repoRoot: string) => ({
                            ...createPoolEffortPool({ ...scoped(repoRoot), userPath: join(home, "pool.json") }),
                            recordLearned: () => {},
                        }),
                        admitToPool: (entry: { provider: string; model: string }, onStep: Parameters<typeof admitToPool>[1],
                            admissionOptions?: { verify?: boolean }) => {
                            if (currentConfig().model === "") throw new Error("Repair the home config or complete provider setup first.");
                            return admitToPool(entry, onStep, {
                            ...admissionOptions,
                            createAdapter: (provider) => createRequestOptionsSnapshotAdapter(
                                (selected) => createAdapter(selected), provider, currentConfig(),
                            ),
                            readFeedRow,
                            commit: (id, declared, learned) => workerGlobals.commitPool({
                                id, declared, ...(learned === undefined ? {} : { learned }),
                            }),
                            onWriteRefused: (error) => hostLog({ type: "pool_write_refused", message: error.message }),
                        });
                        },
                        removeFromPool: (entry: { provider: string; model: string }) => workerGlobals.request<void>("poolRemove", entry),
                        namePoolEntry: (entry: { provider: string; model: string }, name: string | null, repoRoot: string) =>
                            workerGlobals.request<boolean>("poolName", entry, name, repoRoot),
                        movePoolEntry: (entry: { provider: string; model: string }, delta: number, repoRoot: string) =>
                            workerGlobals.request<boolean>("poolMove", entry, delta, repoRoot),
                        updateModelDefaults: (settings: ModelTurnSettings) => workerGlobals.request<void>("modelDefaults", settings),
                        updateContextLimit: (limit: number | null) => workerGlobals.request<void>("contextLimit", limit),
                        updateApprovalDefault: (mode: ApprovalMode) => workerGlobals.request<void>("approvalDefault", mode),
                        writeReviewer: (settings: ToolReviewerSettings | null) => workerGlobals.request<void>("reviewer", settings),
                        updateOverrides: (patch: HostOverrideSettingsPatch) => workerGlobals.request<void>("overrides", patch),
                    }),
                },
            };
        },
    };
    const sessionHost = await startSessionHost(sessionOptions);
    const { registry, extensions, createAdapter } = sessionHost;
    const arcAssessor = createArcAssessor({
        defaultModel: () => assessorModelOf(currentConfig(), (provider, model) =>
            effectiveCatalog(provider, { cacheDir: cacheDirectory, modelPricesPath: modelPricesCachePath(home) })
                .models.find((row) => row.id === model)),
        call: ({ provider, model, reasoningEffort, systemPrompt, evidence }, signal) => routedOneshot(
            createRequestOptionsSnapshotAdapter((selected) => createAdapter(selected), provider, currentConfig()),
            { provider, model, reasoningEffort, systemPrompt, messages: [{ role: "user", content: evidence }] },
            signal,
        ),
    });
    // The process-worker transport installs its own announcement; here a config
    // change has to reach live turn workers directly.
    let applyingConfigChange = false;
    if (options.processWorker !== true) {
        announceGlobalChange = (kind) => {
            if (kind === "catalog") {
                registry.notifyModelCatalogChanged();
                return;
            }
            if (kind !== "config" || applyingConfigChange) return;
            applyingConfigChange = true;
            try {
                registry.applyConfigChange(currentConfig());
            } finally {
                applyingConfigChange = false;
            }
        };
    }
    const removeScratchIfUnowned = (
        id: string,
        detach: GuardedScratchDetach,
    ): boolean | Promise<boolean> => inProcessWorker?.removeScratchIfUnowned !== undefined
        ? inProcessWorker.removeScratchIfUnowned(id, detach)
        : (() => {
            const unowned = () => !registry.agents.has(id) && !registry.startingIds.has(id)
                && !registry.trashingIds.has(id);
            return unowned() ? detach(unowned) : false;
        })();
    if (workerReservations !== undefined) {
        sessionHost.startStorage();
        sessionHost.setParkIdle(async () => {});
        return {
            sessionHost,
            setPageServerUrl(url) { pageServerUrl = url; },
            async close() {
                try {
                    await sessionHost.close();
                } finally {
                    await closeInbox();
                    await closeSidecars();
                }
            },
        };
    }
    // A cache from another build reads as empty, so the picker would lose every
    // Codex model until the daily scan. Fetch once here, after the host serves.
    const fetchCodexModelsAtStart = (): void => {
        if (!discoversModelsAtStartup) return;
        if (!providerEnabled(currentConfig(), OPENAI_CODEX_PROVIDER_ID)) return;
        const fetched = catalogRefreshes.then(async () => {
            if (catalogScanStopped) return;
            if (!providerEnabled(currentConfig(), OPENAI_CODEX_PROVIDER_ID)) return;
            try {
                const outcome = await fetchCodexCatalogAtStart({
                    authStorage,
                    cacheDir: cacheDirectory,
                    log: hostLog,
                    ...(codexAuthorization === undefined ? {} : { authorization: codexAuthorization }),
                    ...(options.catalogFetch === undefined ? {} : { fetch: options.catalogFetch }),
                    ...(options.codexCatalogBaseUrl === undefined ? {} : { baseUrl: options.codexCatalogBaseUrl }),
                });
                if (outcome.status === "skipped") return;
                const config = currentConfig();
                recordCatalogAttempt(OPENAI_CODEX_PROVIDER_ID, config,
                    outcome.status === "fetched" ? "success" : "failure",
                    outcome.status === "failed" ? models : undefined);
                if (catalogScanStopped) return;
                if (outcome.status === "fetched") {
                    models = withProviderRefreshability(replaceProviderRows(
                        models,
                        OPENAI_CODEX_PROVIDER_ID,
                        discoveredCodexModels(config, { authStorage, cacheDir: cacheDirectory }),
                    ), config);
                }
                registry.notifyModelCatalogChanged();
                announceGlobalChange("catalog");
            } catch (error) {
                hostLog({
                    type: "codex_catalog_start_refresh_failed",
                    message: error instanceof Error ? error.message : String(error),
                });
            }
        });
        catalogRefreshes = fetched.then(() => undefined, () => undefined);
    };

    const pageServerCredential = randomBytes(32).toString("base64url");
    let server!: HostServer;
    let pageServer: PageServerProcess | undefined;
    let pageServerUnavailable: string | undefined;
    const pageServerHealth: { page_server: "ok" | "failed"; pageServerReason?: string } = {
        page_server: "failed",
    };
    const markPageServerFailed = (reason: string): void => {
        pageServerUrl = undefined;
        void inProcessWorker?.notifyPageServerChanged(undefined).catch(() => {});
        pageServerUnavailable =
            `${reason} Restart the host to open Usage and other pages again.`;
        pageServerHealth.page_server = "failed";
        pageServerHealth.pageServerReason = reason;
    };
    const markPageServerOk = async (url: string): Promise<void> => {
        pageServerUrl = url;
        await inProcessWorker?.notifyPageServerChanged(url);
        pageServerUnavailable = undefined;
        pageServerHealth.page_server = "ok";
        delete pageServerHealth.pageServerReason;
    };
    let closing: Promise<void> | undefined;
    let shutdownCause: HostShutdownCause = { reason: "shutdown_requested" };
    let logPruneTimer: ReturnType<typeof setInterval> | undefined;
    let scratchPruneTimer: ReturnType<typeof setInterval> | undefined;
    // A pending page server restart. Cleared when the host closes, so a waiting restart never delays its exit.
    let pageServerRestartTimer: ReturnType<typeof setTimeout> | undefined;
    let scratchPruneStopped = false;
    let scratchPruning: Promise<void> | undefined;
    let clientWatchdog: ClientWatchdog | undefined;
    let announceShutdown: () => void = () => {};
    const shutdownRequested = new Promise<void>((resolve) => {
        announceShutdown = resolve;
    });
    const closeHost = (cause?: HostShutdownCause): Promise<void> => {
        arcOwner?.close();
        scratchPruneStopped = true;
        // A worker lost while the host closes must not be replaced.
        inProcessWorker?.stopSupervising?.();
        sessionHost.stopMaintenance();
        inProcessWorker?.stopMaintenance();
        clientWatchdog?.close();
        clientWatchdog = undefined;
        if (logPruneTimer !== undefined) {
            clearInterval(logPruneTimer);
            logPruneTimer = undefined;
        }
        if (scratchPruneTimer !== undefined) {
            clearInterval(scratchPruneTimer);
            scratchPruneTimer = undefined;
        }
        if (pageServerRestartTimer !== undefined) {
            clearTimeout(pageServerRestartTimer);
            pageServerRestartTimer = undefined;
        }
        if (closing === undefined) {
            if (cause !== undefined) shutdownCause = cause;
            const restorationStopped = server?.stopLockRestoration();
            const sidecarClose = closeSidecars();
            void sidecarClose.catch(() => undefined);
            announceShutdown();
            closing = (async () => {
                try {
                    try {
                        await restorationStopped;
                        await pageServer?.close();
                    } finally {
                        try {
                            if (inProcessWorker !== undefined) {
                                try {
                                    await server.close();
                                } finally {
                                    await inProcessWorker.close();
                                }
                            }
                        } finally {
                            await closeResidentHost(server, sessionHost, closeInbox, () => sidecarClose);
                        }
                    }
                    await removeStoppedPoolLock(home, lockPath, server.identity);
                } finally {
                    startup?.onClosed();
                }
            })();
        }
        return closing;
    };
    try {
        sessionHost.startStorage(workerSocket === undefined ? undefined : { scan: false });
        if (workerSocket !== undefined) {
            const workerOptions = {
                host: sessionHost, sessionOptions: workerSessionOptions(sessionOptions, sessionHost), hostSocket: socketPath,
                workerSocket, lockPath, buildId: options.buildId ?? thisProcessBuildId(),
                capabilities: HOST_CAPABILITIES,
            };
            inProcessWorker = options.processWorker === true
                ? prepareProcessWorker({ ...workerOptions, hostOptions: options, workerCount, credentials: credentials!,
                    interruptedScan: startup?.interruptedScan === true,
                    restartLedger: restartLedger!,
                    recoverableWorkers: startup?.recovery.recoverable ?? [],
                    stoppedWorkers: startup?.recovery.stopped ?? [],
                    pendingWorkers: startup?.recovery.pending ?? [],
                    unrecordedWorkers: startup?.recovery.unrecorded ?? [],
                    ...(startup === undefined ? {} : { settleRecovery: startup.settleRecovery }),
                    onGlobalChangeReady: (notify) => { announceGlobalChange = notify; } })
                : await prepareInProcessWorker(workerOptions);
        }
        const prepareAddress = async (address: string | null | undefined): Promise<void> => {
            if (address === null || address === undefined || inProcessWorker === undefined) return;
            if (inbox.offsetOf({ nodeId: consumers.nodeId, label: address }) !== null) return;
            if (await inProcessWorker.knowsSession(address)) {
                inbox.registerConsumer({ nodeId: consumers.nodeId, label: address });
            }
        };
        if (inProcessWorker !== undefined) {
            inboxDelivery.setBeforeAppend((entry) => prepareAddress(entry.address));
        }
        watches = startWatchRuntimeIfConfigured(inbox, {
            watches: extensions.contributions().watches(),
            ...(options.watchConnectors === undefined
                ? {}
                : { connectors: options.watchConnectors }),
            secret: options.watchSecret
                ?? (() => readArcToken(options.arcConfigPath)),
            ...(inProcessWorker === undefined ? {} : { beforeAdmit: prepareAddress }),
            onAppended: () => {
                void inboxDelivery.pumpAll();
            },
        });
        const schedulerOptions: SchedulerRuntimeOptions = {
            store: scheduleStore,
            emit: (key, entry) =>
                inboxDelivery.appendOnce(SCHEDULER_SOURCE, key, entry),
            onRunEmitted: notifyWorkChanged,
            onError: (error) => hostLog({
                type: "scheduler_failed",
                message: error instanceof Error ? error.message : String(error),
            }),
        };
        scheduler = workerSocket === undefined
            ? await timed("scheduler", () => startSchedulerRuntime(schedulerOptions))
            : new SchedulerRuntime(schedulerOptions);
        const providerGenerations = new Map<string, number>();
        const providerSignIn = createProviderSignInService({ configPath, cacheDir: cacheDirectory, authStorage, poolPath: poolPath ?? userPoolFilePath() });
        setupCatalogConfig = () => {
            const config = currentConfig();
            return config.model === "" ? providerSignIn.setupConfig() ?? config : config;
        };
        setupCatalogOptions = () => {
            const draft = providerSignIn.setupDraft();
            return draft === undefined
                ? { authStorage, cacheDir: cacheDirectory, modelPricesPath: modelPricesCachePath(home) }
                : {
                    authStorage: providerSignIn.setupAuthStorage(),
                    cacheDir: cacheDirectory,
                    modelPricesPath: modelPricesCachePath(home),
                    snapshot: draft.catalog,
                };
        };
        const storageMeasurer = createStorageMeasurer({
            home,
            sessionDirectory,
            logDirectory,
            scratchDirectory: () => sessionScratchRoot(home),
        });
        const storageCleanupOptions = (): StorageCleanupOptions => {
            let scratchDirectory: string | undefined;
            try {
                scratchDirectory = sessionScratchRoot(home);
            } catch {
                scratchDirectory = undefined;
            }
            return {
                sessionDirectory,
                scratchDirectory,
                logDirectory,
                removeIfUnowned: removeScratchIfUnowned,
                keepLog: (path) => {
                    const resolved = resolve(path);
                    // The running host and its reviewer append to these files by path.
                    if (resolved === resolve(defaultHostLogPath(home))) return true;
                    if (resolved === resolve(defaultReviewLogPath(home))) return true;
                    if (openSidecarLogPaths(sidecars?.statuses() ?? []).has(resolved)) return true;
                    const name = basename(resolved);
                    if (!name.endsWith(".jsonl")) return false;
                    const id = name.slice(0, -".jsonl".length);
                    if (registry.agents.has(id) || registry.startingIds.has(id) || registry.trashingIds.has(id)) {
                        return true;
                    }
                    return inProcessWorker?.hasSession(id) ?? false;
                },
            };
        };
        // A session that is starting has no entry yet; start() registers it before the turn loop runs.
        const awaitStartingAgent = async (sessionId: string) => {
            const resident = registry.agents.get(sessionId);
            if (resident !== undefined || !registry.startingIds.has(sessionId)) return resident;
            return await new Promise<RegisteredAgentEntry | undefined>((resolve) => {
                let settled = false;
                const finish = (entry: RegisteredAgentEntry | undefined): void => {
                    if (settled) return;
                    settled = true;
                    unsubscribe();
                    clearTimeout(timer);
                    resolve(entry);
                };
                const check = (): void => {
                    const entry = registry.agents.get(sessionId);
                    if (entry !== undefined || !registry.startingIds.has(sessionId)) finish(entry);
                };
                const unsubscribe = registry.onRosterChanged(check);
                // A start that never registers must not hold the extension request open.
                const timer = setTimeout(() => finish(registry.agents.get(sessionId)), 5_000);
                timer.unref();
                check();
            });
        };
        const workerSessionMiss = (error: unknown): boolean =>
            error instanceof Error && /not resident|session process is unavailable/i.test(error.message);
        // Applies one store change wherever the session lives: resident here, resident in a pooled worker,
        // starting here, or stored on disk. Stored writes hold the reservation so a resume cannot race them.
        const applyFolderChangeToSession = async (
            sessionId: string,
            apply: (store: SessionStore) => Promise<unknown>,
            applyWorker?: () => Promise<unknown>,
        ): Promise<boolean> => {
            const applyWorkerIfAny = async (): Promise<boolean> => {
                if (applyWorker === undefined || inProcessWorker === undefined
                    || !await inProcessWorker.hasSession(sessionId)) return false;
                try {
                    await applyWorker();
                    return true;
                } catch (error) {
                    // A starting worker answers hasSession for every id; the session itself may still be stored.
                    if (!workerSessionMiss(error)) throw error;
                    return false;
                }
            };
            const resident = await awaitStartingAgent(sessionId);
            if (resident !== undefined) {
                await apply(resident.store);
                return true;
            }
            if (await applyWorkerIfAny()) return true;
            const path = await sessionHost.handlers.storedSessionPath(sessionId);
            if (path === undefined) return false;
            await withSessionReservation(path, restoringSessions, async (canonicalPath) => {
                const resumed = registry.agents.get(sessionId);
                await apply(resumed === undefined
                    ? await SessionStore.open(canonicalPath)
                    : resumed.store);
            });
            return true;
        };
        const appendFolderGrants = async (sessionId: string, folders: readonly string[]): Promise<void> => {
            if (folders.length === 0) return;
            const proposals = folderGrantProposals(folders);
            const applied = await applyFolderChangeToSession(
                sessionId,
                async (store) => { await store.appendPermissionGrants(proposals); },
                inProcessWorker === undefined
                    ? undefined
                    : async () => { await inProcessWorker!.appendFolderGrants(sessionId, folders); },
            );
            if (!applied) {
                hostLog({
                    type: "project_folder_grant_unreachable",
                    message: `Session ${sessionId} is not resident or stored, so the grant for ${folders.join(", ")} was not written.`,
                });
            }
        };
        const projectRecord = async (projectId: string): Promise<{
            folders: readonly string[];
            sessions: readonly { id: string; role: string }[];
        } | undefined> => {
            try {
                const reply = await extensions.handleRequest(
                    PROJECTS_EXTENSION_ID,
                    "get",
                    { id: projectId },
                    AbortSignal.timeout(5_000),
                );
                if (typeof reply !== "object" || reply === null || Array.isArray(reply)) return undefined;
                const record = reply as { folders?: unknown; sessions?: unknown };
                if (!Array.isArray(record.folders)
                    || !record.folders.every((folder) => typeof folder === "string")
                    || !Array.isArray(record.sessions)) {
                    return undefined;
                }
                const sessions = record.sessions.flatMap((session) => {
                    if (typeof session !== "object" || session === null || Array.isArray(session)) return [];
                    const row = session as { id?: unknown; role?: unknown };
                    return typeof row.id === "string" && typeof row.role === "string"
                        ? [{ id: row.id, role: row.role }] : [];
                });
                return { folders: record.folders, sessions };
            } catch {
                return undefined;
            }
        };
        const grantAddedFolder = async (projectId: string, rawFolder: string): Promise<void> => {
            const record = await projectRecord(projectId);
            if (record === undefined) {
                hostLog({
                    type: "project_folder_grant_failed",
                    message: `Could not read project ${projectId} to grant ${rawFolder}.`,
                });
                return;
            }
            // The folder can be removed while the extension request runs.
            const canonical = canonicalPermissionPath(rawFolder);
            if (!record.folders.some((folder) => canonicalPermissionPath(folder) === canonical)) return;
            for (const session of record.sessions) {
                if (session.role !== "coordinator") continue;
                try {
                    await appendFolderGrants(session.id, [rawFolder]);
                } catch (error) {
                    hostLog({
                        type: "project_folder_grant_failed",
                        message: `Could not grant ${rawFolder} to session ${session.id}: ${error instanceof Error ? error.message : String(error)}`,
                    });
                }
            }
        };
        const folderAlreadyListed = async (projectId: string, rawFolder: string): Promise<boolean> => {
            const record = await projectRecord(projectId);
            if (record === undefined) return false;
            const canonical = canonicalPermissionPath(rawFolder);
            return record.folders.some((folder) => canonicalPermissionPath(folder) === canonical);
        };
        const revokeRemovedFolderGrants = async (payload: unknown): Promise<void> => {
            if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return;
            const fields = payload as Record<string, unknown>;
            const projectId = fields.project_id;
            const folder = fields.folder;
            if (typeof projectId !== "string" || typeof folder !== "string") return;
            const record = await projectRecord(projectId);
            if (record === undefined) {
                hostLog({
                    type: "project_folder_grant_revoke_failed",
                    message: `Could not read project ${projectId} for folder revocation.`,
                });
                return;
            }
            const sessions = record.sessions;
            for (const session of sessions) {
                try {
                    const applied = await applyFolderChangeToSession(
                        session.id,
                        async (store) => { await revokeFolderGrant(store, folder); },
                        inProcessWorker === undefined
                            ? undefined
                            : async () => { await inProcessWorker!.revokeFolderGrant(session.id, folder); },
                    );
                    if (!applied) {
                        hostLog({
                            type: "project_folder_grant_revoke_failed",
                            message: `Session ${session.id} is not resident or stored, so ${folder} was not revoked.`,
                        });
                    }
                } catch (error) {
                    hostLog({
                        type: "project_folder_grant_revoke_failed",
                        message: `Could not revoke ${folder} from session ${session.id}: ${error instanceof Error ? error.message : String(error)}`,
                    });
                }
            }
        };
        const handleExtensionRequest = inProcessWorker?.hostHandlers.handleExtensionRequest
            ?? sessionHost.handlers.handleExtensionRequest;
        server = await timed(
            "server_listen_and_lockfile",
            () => startHostServer({
                ...sessionHost.handlers,
                ...inProcessWorker?.hostHandlers,
                handleExtensionRequest: async (extensionId, name, payload, signal) => {
                    const added = extensionId === PROJECTS_EXTENSION_ID && name === "add-folder"
                        && typeof payload === "object" && payload !== null && !Array.isArray(payload)
                        ? payload as { project_id?: unknown; folder?: unknown }
                        : undefined;
                    const addition = added !== undefined && typeof added.project_id === "string" && typeof added.folder === "string"
                        ? { projectId: added.project_id, folder: added.folder }
                        : undefined;
                    const alreadyListed = addition === undefined
                        ? false : await folderAlreadyListed(addition.projectId, addition.folder);
                    const value = await handleExtensionRequest(extensionId, name, payload, signal);
                    if (extensionId === PROJECTS_EXTENSION_ID && name === "remove-folder") {
                        await revokeRemovedFolderGrants(payload);
                    }
                    if (addition !== undefined && !alreadyListed) {
                        await grantAddedFolder(addition.projectId, addition.folder);
                    }
                    return value;
                },
                startProjectCoordinator: async (request) => {
                    if (!projectsOn) {
                        return {
                            type: "agent_start_failed" as const,
                            operation: "create" as const,
                            reason: PROJECTS_OFF_MESSAGE,
                        };
                    }
                    const signal = new AbortController().signal;
                    const create = inProcessWorker?.hostHandlers.createAgent
                        ?? sessionHost.handlers.createAgent;
                    const close = inProcessWorker?.hostHandlers.closeAgent
                        ?? sessionHost.handlers.closeAgent;
                    if (create === undefined) {
                        return {
                            type: "agent_start_failed" as const,
                            operation: "create" as const,
                            reason: "The coordinator could not be started.",
                        };
                    }
                    return await startProjectCoordinator(request, {
                        forProject: async (projectId) => {
                            const reply = await extensions.handleRequest(
                                "vera.projects",
                                "for-project",
                                { project_id: projectId },
                                signal,
                            ) as { project: { id: string; title: string; folders: readonly string[]; files: string } | null };
                            return reply.project;
                        },
                        coordinatorCount: async (projectId) => {
                            const record = await extensions.handleRequest(
                                "vera.projects",
                                "get",
                                { id: projectId },
                                signal,
                            ) as { sessions: readonly { role: string }[] };
                            return record.sessions.filter(
                                (session) => session.role === "coordinator",
                            ).length;
                        },
                        createAgent: create,
                        addSession: async (projectId, sessionId) => {
                            await extensions.handleRequest(
                                "vera.projects",
                                "add-session",
                                { project_id: projectId, session_id: sessionId, role: "coordinator" },
                                signal,
                            );
                        },
                        grantFolders: async (sessionId, folders) => {
                            try {
                                await appendFolderGrants(sessionId, folders);
                            } catch (error) {
                                hostLog({
                                    type: "project_folder_grant_failed",
                                    message: `Could not grant folders to session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
                                });
                                throw error;
                            }
                        },
                        ...(close === undefined ? {} : { closeAgent: close }),
                    });
                },
                readApprovalDefault: () => currentConfig().approval_mode,
                pageServerExtensionCalls: {
                    credential: pageServerCredential,
                    handle: (callerId, extensionId, name, payload, signal) =>
                        extensions.callPageServerRequest(callerId, extensionId, name, payload, signal),
                    handlePageRequest: (extensionId, pageId, name, payload, signal) =>
                        extensions.handlePageRequest(extensionId, pageId, name, payload, signal),
                },
                readWorkerHealth: () => inProcessWorker?.workerHealth?.() ?? [],
                messageSessions: async (request) => {
                    const { MESSAGE_ALL_SOURCE, messageSessions } = await import("./message-sessions.ts");
                    const listAgents = inProcessWorker?.hostHandlers.listAgents ?? sessionHost.handlers.listAgents;
                    if (listAgents === undefined) throw new Error("Session list is unavailable");
                    const agents = await listAgents();
                    return await inboxDelivery.withAdmittedBatch((append) => messageSessions(
                        request,
                        agents,
                        (key, entry) => append(MESSAGE_ALL_SOURCE, key, entry),
                        (id) => inProcessWorker?.isResident?.(id) ?? true,
                        (id) => registry.blockRefusalFor(id),
                    ));
                },
                storageMeasure: (refresh) => storageMeasurer.measure(refresh),
                storageCleanupPreview: (area, maxAgeDays) =>
                    previewStorageCleanup(area, maxAgeDays, storageCleanupOptions()),
                storageCleanup: (area, maxAgeDays) =>
                    runStorageCleanup(area, maxAgeDays, storageCleanupOptions()),
                capabilities: [...HOST_CAPABILITIES, HOST_CAPABILITY_ARC],
                ...(arcOwner === undefined ? {} : { arcOwner, arcAssessor }),
                socketPath,
                home,
                lockPath,
                log: hostLog,
                ...(options.processWorker === true ? { poolWorkerCount: workerCount } : {}),
                ...(startup === undefined ? {} : { startupClaim: startup.claim }),
                ...(startup === undefined || !hasWorkerRecovery(startup.recovery) || startup.interruptedScan
                    ? {} : { publishBeforeWorkers: true }),
                ...(options.pid === undefined ? {} : { pid: options.pid }),
                ...(options.startedAt === undefined
                    ? {}
                    : { startedAt: options.startedAt }),
                ...(options.buildId === undefined
                    ? {}
                    : { buildId: options.buildId }),
                ...(options.projectRoot === undefined
                    ? {}
                    : { repoRoot: options.projectRoot }),
                ...(inProcessWorker === undefined ? {} : {
                    onListening: (identity) => inProcessWorker!.start(identity),
                }),
                recoverPrevious: async () => {
                    if (startup !== undefined && hasWorkerRecovery(startup.recovery) && !startup.interruptedScan) return;
                    try {
                        const scan = options.processWorker === true
                            ? await inProcessWorker!.recoverCrashedTurns!({ lockPath, sessionDirectory, recordPath: restartRecordPath })
                            : await recoverCrashedTurns({
                                lockPath,
                                sessionDirectory,
                                recordPath: restartRecordPath,
                                withSession: async (path, recover) => {
                                    await withSessionReservation(path, restoringSessions, async () => {
                                        const header = await readSessionHeader(path).catch(() => undefined);
                                        if (header === undefined) return;
                                        const { id } = header;
                                        if (
                                            registry.agents.has(id)
                                            || registry.startingIds.has(id)
                                            || registry.trashingIds.has(id)
                                            || await (inProcessWorker?.hasSession(id) ?? false)
                                        ) return;
                                        await recover();
                                    });
                                },
                            });
                        if ("failures" in scan && scan.failures.length > 0) {
                            const logged = logRestart({ type: "restart_scan_failed", message: [...new Set(scan.failures)].join(" ") });
                            if (logged !== undefined) await logged;
                        }
                        if (scan.recorded.length > 0) {
                            const logged = logRestart({
                                type: "restart_turns_recorded",
                                message: `${scan.recorded.length} session(s) had a turn open at the last exit`,
                            });
                            if (logged !== undefined) await logged;
                        }
                    } catch (error) {
                        const logged = logRestart({
                            type: "restart_scan_failed",
                            message: error instanceof Error ? error.message : String(error),
                        });
                        if (logged !== undefined) await logged;
                    }
                },
                restartRecords: {
                    list: () => {
                        const days = currentConfig().cut_short_max_age_days ?? 3;
                        // Retire rows under the previous limit before applying a wider one.
                        const since = Date.now() - Math.min(cutShortDays, days) * 86_400_000;
                        cutShortDays = days;
                        return restartLedger?.list(since) ?? listRestartRecords(restartRecordPath, since);
                    },
                    dismiss: (sessionId) =>
                        restartLedger?.clear(sessionId) ?? clearRestartRecordsForSession(sessionId, restartRecordPath),
                },

                stopWhenIdle,
                providerSignIn: {
                    ...providerSignIn,
                    save: async (input) => {
                        const saved = catalogRefreshes.then(async () => {
                            const result = await providerSignIn.save(input);
                            if (input.declaration.model_source !== undefined) void refreshModelDetails(true);
                            const config = setupCatalogConfig();
                            if (currentConfig().model !== "" && (isRefreshableProvider(input.id, config) || input.declaration.protocol === "anthropic-messages")) {
                                recordCatalogAttempt(input.id, config, "success");
                            }
                            if (currentConfig().model !== "" && input.replaces !== undefined && input.replaces !== input.id) {
                                try { forgetCatalogRefreshRecord(input.replaces, { cacheDir: cacheDirectory }); }
                                catch (error) { hostLog({ type: "catalog_refresh_record_forget_failed", provider: input.replaces, ...hostErrorFields(error) }); }
                            }
                            providerGenerations.set(input.id, (providerGenerations.get(input.id) ?? 0) + 1);
                            models = modelsFromConnectedCatalogs(config, models, setupCatalogOptions());
                            announceGlobalChange("config");
                            announceGlobalChange("catalog");
                            return result;
                        });
                        catalogRefreshes = saved.then(() => undefined, () => undefined);
                        return await saved;
                    },
                },
                selectProviderModel: async (provider, model, signal) => {
                    const generation = providerGenerations.get(provider) ?? 0;
                    const config = setupCatalogConfig();
                    const setupRequired = currentConfig().model === "";
                    const draft = setupRequired ? providerSignIn.setupDraft() : undefined;
                    if (draft !== undefined && draft.input.id !== provider) throw new Error("Provider connection changed; select a model from the current provider.");
                    const catalogOptions = setupCatalogOptions();
                    const isCurrent = () => generation === (providerGenerations.get(provider) ?? 0)
                        && (!setupRequired || draft === providerSignIn.setupDraft());
                    await selectOnboardingModel({ provider, model, configPath, poolPath: join(home, "pool.json"), signal, isCurrent,
                        ...(config.providers?.[provider] === undefined ? {} : { declaration: config.providers[provider] }),
                        ...(config.provider_endpoints?.[provider] === undefined ? {} : { endpoint: config.provider_endpoints[provider] }),
                        ...(draft === undefined ? {} : {
                            commitSetupConfig: (replace) => providerSignIn.commitSetupConfig(draft, replace),
                            onSetupSaved: () => providerSignIn.publishSetupDraft(draft),
                        }),
                        verify: async () => {
                            const discovered = modelsFromConnectedCatalogs(config, registry.modelsForClient(), catalogOptions);
                            const listed = listedSelection(discovered, provider, model);
                            if (setupRequired) {
                                if (listed.status === "failed") return listed;
                                const catalog = draft?.input.id === provider ? draft.catalog
                                    : effectiveCatalog(provider, { cacheDir: cacheDirectory, modelPricesPath: modelPricesCachePath(home) });
                                const verdict = await admitModel({ provider, model, signal,
                                    adapter: options.createAdapter === undefined
                                        ? createConfiguredModelAdapter({ ...config, provider }, { authStorage: draft === undefined ? authStorage : providerSignIn.setupAuthStorage(), log: hostLog })
                                        : createAdapter(provider),
                                    catalogModel: catalog.models.find((row) => row.id === model),
                                });
                                return verdict.status === "added"
                                    ? { provider, model, status: "passed" as const, learned: verdict.learned }
                                    : { provider, model, status: "failed" as const, reason: verdict.reason };
                            }
                            return listed;
                        },
                    });
                    registry.defaultProvider = provider;
                    registry.defaultModel = model;
                    registry.defaultReasoningEffort = undefined;
                    announceGlobalChange("config");
                    announceGlobalChange("pool");
                },
                setProviderEnabled: async (provider, enabled, workspace) => {
                    let changed = false;
                    const change = async () => {
                        const config = currentConfig();
                        if (findConfiguredProvider(provider, config) === undefined) {
                            throw new Error("Provider is no longer configured");
                        }
                        if (providerEnabled(config, provider) === enabled) return;
                        if (!enabled) {
                            const refusal = providerDisableRefusal(config, provider, { authStorage });
                            if (refusal !== undefined) throw new Error(refusal);
                        }
                        const write = () => updateVeraConfigDefaults({
                            provider_enabled: { id: provider, enabled },
                        }, { path: configPath });
                        if (credentials === undefined) write();
                        else await credentials.withProviderMutation(provider, write);
                        changed = true;
                        providerGenerations.set(provider, (providerGenerations.get(provider) ?? 0) + 1);
                        if (enabled) {
                            // Restore the cached catalog now; the refresh below replaces it if the provider answers.
                            models = modelsFromConnectedCatalogs(currentConfig(), models, {
                                authStorage,
                                cacheDir: cacheDirectory,
                            });
                        }
                        announceGlobalChange("config");
                        if (!enabled) {
                            models = models.filter((model) => model.provider !== provider);
                            announceGlobalChange("catalog");
                        }
                    };
                    const queued = catalogRefreshes.then(change);
                    catalogRefreshes = queued.then(() => undefined, () => undefined);
                    await queued;
                    if (!enabled || !changed) return { settings: registry.readHostModelSettings(workspace) };
                    let warning: string | undefined;
                    // The queue is free now, so the normal per-provider refresh can run without waiting on itself.
                    if (sharedServices !== undefined) {
                        const refresh = sharedServices.models.refreshCatalog;
                        const refreshableProviders = sharedServices.models.refreshableProviders;
                        if (refresh !== undefined) {
                            let refreshable = false;
                            if (refreshableProviders !== undefined) {
                                try {
                                    refreshable = refreshableProviders().includes(provider);
                                } catch {
                                    refreshable = false;
                                }
                            }
                            const refreshed = await refresh(provider).catch(() => undefined);
                            if (refreshable && (refreshed === undefined || isCatalogRefreshRefusal(refreshed))) {
                                const label = findConfiguredProvider(provider, currentConfig())?.label ?? provider;
                                warning = `${label} is on, but its model list could not be refreshed. The saved list stands.`;
                            }
                        }
                    }
                    return {
                        settings: registry.readHostModelSettings(workspace),
                        ...(warning === undefined ? {} : { warning }),
                    };
                },
                forgetProvider: async (provider, workspace) => {
                    const forget = async () => {
                        const write = () => forgetProviderConnection(provider, authStorage, options.processWorker === true ? {
                            configPath, poolPath: join(home, "pool.json"), cacheDir: cacheDirectory,
                        } : {});
                        if (credentials === undefined) write();
                        else await credentials.withProviderMutation(provider, write);
                        try { forgetCatalogRefreshRecord(provider, { cacheDir: cacheDirectory }); }
                        catch (error) { hostLog({ type: "catalog_refresh_record_forget_failed", provider, ...hostErrorFields(error) }); }
                        announceGlobalChange("config");
                        providerGenerations.set(provider, (providerGenerations.get(provider) ?? 0) + 1);
                        await sessionHost.clearProviderSelection(provider);
                        await inProcessWorker?.clearProviderSelection(provider);
                        return registry.readHostModelSettings(workspace);
                    };
                    const forgotten = catalogRefreshes.then(forget);
                    catalogRefreshes = forgotten.then(() => undefined, () => undefined);
                    return await forgotten;
                },
                operateModels: async (request, onResult, onStep) => {
                    if (currentConfig().model === "") throw new Error("Repair the home config or complete provider setup first.");
                    const generations = new Map(request.models.map(({ provider }) =>
                        [provider, providerGenerations.get(provider) ?? 0]));
                    await applyModelOperation(request, {
                        isCurrent: ({ provider }) => generations.get(provider) === (providerGenerations.get(provider) ?? 0),
                        discovered: registry.modelsForClient(),
                        assignments: modelOperationAssignments(currentConfig()).map((slot) => ({ label: slot.label, models: slot.declared })),
                        createAdapter: (provider) => createAdapter(provider),
                        catalog: (provider, model) =>
                            effectiveCatalog(provider, { cacheDir: cacheDirectory, modelPricesPath: modelPricesCachePath(home) })
                                .models.find((row) => row.id === model),
                        onResult,
                        onStep,
                    });
                    return registry.readHostModelSettings(request.workspace);
                },

                refreshCatalogs: () => {
                    const refreshed = catalogRefreshes.then(async () => {
                        const config = currentConfig();
                        if (config.model === "") throw new Error("Repair the home config or complete provider setup first.");
                        const [listings, details] = await Promise.all([
                            refreshProviderCatalogListings(config, {
                                authStorage,
                                cacheDir: cacheDirectory,
                                log: hostLog,
                                ...(codexAuthorization === undefined ? {} : { authorization: codexAuthorization }),
                                ...(options.catalogFetch === undefined ? {} : { fetch: options.catalogFetch }),
                            }),
                            refreshModelDetails(true),
                        ]);
                        if (details.refusal !== undefined) {
                            hostLog({ type: "model_details_refresh_failed", message: details.refusal });
                        }
                        applyCatalogListings(config, listings);
                        announceGlobalChange("catalog");
                        lastManualFullRefreshAt = Date.now();
                        return listings.map((listing) => listing.outcome);
                    });
                    catalogRefreshes = refreshed.then(() => undefined, () => undefined);
                    return refreshed;
                },

                readPageServer: () => pageServerUrl === undefined
                    ? {
                        unavailable: pageServerUnavailable
                            ?? "Usage and other pages can't open. Restart the host to bring them back.",
                    }
                    : { url: pageServerUrl },

                ...(scheduler === null ? {} : {
                    runScheduleOperation: (operation) => scheduler!.execute(operation),
                }),

                checkpointStores: async (destination) => {
                    await inProcessWorker?.flushStores();
                    return checkpointOpenStores({ destination, inbox, schedules: scheduleStore });
                },

                onShutdownAccepted: async (reason, requester) => {
                    if (!await hostStarted.promise) return;
                    await inProcessWorker?.waitForForwardedShutdowns();
                    await closeHost(reason === undefined ? undefined : {
                        reason, ...(requester === undefined ? {} : { requester }),
                    });
                },

            }),
        );
        if (sessionHost.processObservations !== undefined && sessionHost.observationExecutorId !== undefined) {
            await sessionHost.runningCommands?.stopAbandoned(sessionHost.observationExecutorId);
            await recoverProcessObservations(sessionHost.processObservations, sessionHost.observationExecutorId, hostLog);
        }
        if (workerSocket !== undefined) {
            await timed("scheduler", () => scheduler!.start());
        }
        // The page server can die while the host runs. It is started again a few times, with growing waits, before the host
        // gives up and says so. A host that is closing never restarts it.
        const PAGE_SERVER_RESTART_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];
        // A page server that ran this long counts as healthy, so the next crash starts the backoff again from the first wait.
        const PAGE_SERVER_STABLE_MS = 60_000;
        let pageServerStartedAt = 0;
        const schedulePageServerRestart = (failures: number): void => {
            const delay = PAGE_SERVER_RESTART_DELAYS_MS[failures];
            if (delay === undefined) return;
            if (pageServerRestartTimer !== undefined) clearTimeout(pageServerRestartTimer);
            pageServerRestartTimer = setTimeout(() => {
                pageServerRestartTimer = undefined;
                if (closing !== undefined || scratchPruneStopped) return;
                void launchPageServer(failures + 1);
            }, delay);
            // The restart alone never keeps the host process alive.
            pageServerRestartTimer.unref?.();
        };
        const launchPageServer = async (attempt: number): Promise<void> => {
            try {
                const started = await (options.startPageServer ?? startPageServerProcess)({
                    home,
                    hostSocketPath: server.socketPath,
                    extensionCallCredential: pageServerCredential,
                    extensionDirectories: [
                        ...new Set(
                            extensions.contributions().pages().map(
                                (page) => page.extensionDirectory,
                            ),
                        ),
                    ],
                    ...(options.webRoot === undefined
                        ? {}
                        : { assets: options.webRoot }),
                    onExit: (reason) => {
                        markPageServerFailed(reason);
                        hostLog({
                            type: "page_server_exited",
                            health: "page server: failed",
                            message: reason,
                        });
                        if (closing !== undefined || scratchPruneStopped) return;
                        const failures = Date.now() - pageServerStartedAt >= PAGE_SERVER_STABLE_MS ? 0 : attempt;
                        schedulePageServerRestart(failures);
                    },
                });
                // The host began closing while this page server was starting. Close it here: closeHost saw no page server to close.
                if (closing !== undefined || scratchPruneStopped) {
                    await started.close();
                    return;
                }
                pageServer = started;
                pageServerStartedAt = Date.now();
                await markPageServerOk(pageServer.url);
                if (pageServer.busyPort !== undefined) {
                    hostLog({
                        type: "page_server_port_busy",
                        wanted_port: pageServer.busyPort,
                        port: pageServer.port,
                    });
                }
            } catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                markPageServerFailed(reason);
                const entry = {
                    type: "page_server_failed",
                    health: "page server: failed",
                    ...hostErrorFields(error),
                };
                hostLog(entry);
                if (startupLog !== hostLog) startupLog(entry);
                // A start that throws is retried too, so a bad start does not leave the page server down for good.
                if (closing === undefined && !scratchPruneStopped) schedulePageServerRestart(attempt);
            }
        };
        await launchPageServer(0);
        publishedSocketPath = server.socketPath;
        sidecars = startSidecarRuntimeIfNeeded({
            sidecars: extensions.contributions().sidecars(),
            socketPath: server.socketPath,
            logDirectory: options.sidecarLogDirectory
                ?? join(logDirectory, "sidecars"),
            ...(options.sidecarGuardPath === undefined ? {} : { guardPath: options.sidecarGuardPath }),
            onStateChange: (status) => hostLog({
                type: "sidecar_state",
                sidecar: status.sidecarId,
                state: status.state,
                ...(status.pid === null ? {} : { pid: status.pid }),
                ...(status.lastError === null
                    ? {}
                    : { message: status.lastError }),
            }),
        });
    } catch (error) {
        hostStarted.resolve(false);
        arcOwner?.close();
        try {
            await closeSidecars();
        } catch {
        }
        if (workerSocket === undefined) {
            try { await server?.close(); } catch {}
            await sessionHost.closeAfterStartupFailure();
            await closeInbox();
            throw error;
        }
        try { await server?.close(); } catch {}
        try { await inProcessWorker?.close(); } catch {}
        try { await sessionHost.closeAfterStartupFailure(); } catch {}
        try { await closeInbox(); } catch {}
        throw error;
    }

    clientWatchdog = startClientWatchdog(home, { log: hostLog });
    const buildId = thisProcessBuildId();
    const pruneOldLogs = () => {
        void pruneLogs(logDirectory, {
            maxAgeMs: logMaxAgeMs(currentConfig()),
            keep: (path) => openSidecarLogPaths(sidecars?.statuses() ?? [])
                .has(resolve(path)),
        })
            .then((result) => {
                if (result.removedFiles === 0) return;
                hostLog({
                    type: "logs_pruned",
                    removed_files: result.removedFiles,
                    removed_bytes: result.removedBytes,
                });
            })
            .catch(() => {});
    };
    pruneOldLogs();
    logPruneTimer = setInterval(pruneOldLogs, LOG_PRUNE_INTERVAL_MS);
    logPruneTimer.unref();
    const pruneOldScratch = (): void => {
        if (scratchPruneStopped || scratchPruning !== undefined) return;
        let scratchDirectory: string;
        try {
            scratchDirectory = sessionScratchRoot(home);
        } catch {
            return;
        }
        const pending = pruneScratch(scratchDirectory, sessionDirectory, {
            maxAgeMs: scratchMaxAgeMs(currentConfig()),
            isStopped: () => scratchPruneStopped,
            removeIfUnowned: removeScratchIfUnowned,
        }).then(() => {}, () => {});
        scratchPruning = pending;
        void pending.then(() => { scratchPruning = undefined; });
    };
    pruneOldScratch();
    scratchPruneTimer = setInterval(pruneOldScratch, SCRATCH_PRUNE_INTERVAL_MS);
    scratchPruneTimer.unref();
    startupLog({
        type: "host_startup_complete",
        duration_ms: performance.now() - startupStarted,
        build_id: buildId,
    });
    hostStarted.resolve(true);
    fetchCodexModelsAtStart();
    return {
        registry,
        extensions,
        server,
        shutdownRequested,
        shutdownCause: () => shutdownCause,
        health: options.processWorker === true ? {
            get page_server() { return pageServerHealth.page_server; },
            get pageServerReason() { return pageServerHealth.pageServerReason; },
            get workers() { return inProcessWorker?.workerHealth?.(); },
        } : pageServerHealth,
        ...(pageServer === undefined ? {} : { pageServerPid: pageServer.pid }),
        ...(options.processWorker === true
            ? { workerStopPids: () => inProcessWorker?.stopPids?.() ?? [] }
            : {}),
        buildId,
        close: closeHost,
    };
}

function assessorModelOf(
    config: VeraConfig,
    catalogRow: (provider: string, model: string) => { readonly context_window?: number } | undefined,
): AssessorModel | null {
    if (config.model === "") return null;
    return {
        provider: config.provider,
        model: config.model,
        reasoningEffort: config.reasoning_effort,
        contextWindow: catalogRow(config.provider, config.model)?.context_window ?? null,
    };
}

function scoped(repoRoot?: string): { readonly repoRoot?: string } {
    return repoRoot === undefined ? {} : { repoRoot };
}

async function recoverProcessObservations(
    processObservations: ProcessObservationCoordinator,
    localExecutor: string,
    hostLog: HostLog,
): Promise<void> {
    try {
        await processObservations.recover(localExecutor, (observation, error) => {
            hostLog(observationFailureEntry(observation, error));
        });
    } catch (error) {
        hostLog(observationFailureEntry(undefined, error));
    }
}

function refusedPoolWrite(
    write: () => void,
    log: HostLog,
): {
    readonly verdict: "pool_write_refused";
    readonly reason: string;
} | undefined {
    try {
        write();
        return undefined;
    } catch (error) {
        if (!(error instanceof PoolFileWriteRefusedError)) {
            throw error;
        }
        log({ type: "pool_write_refused", message: error.message });
        return { verdict: "pool_write_refused", reason: error.message };
    }
}

function requireHomeForOverrides(options: StartResidentHostOptions): void {
    const selectedHome = options.home ?? process.env[VERA_HOME_ENV]?.trim();
    if ((selectedHome === undefined || selectedHome.length === 0) && overridesHomeState(options)) {
        throw new Error(
            "startResidentHost was given explicit paths but no home. Pass `home` or set VERA_HOME so every path comes from one home.",
        );
    }
}

// Explicit paths select parts of a home, so the rest needs the same home.
function overridesHomeState(options: StartResidentHostOptions): boolean {
    return options.configPath !== undefined
        || options.socketPath !== undefined
        || options.lockPath !== undefined
        || options.sessionDirectory !== undefined
        || options.permissionPreferencesPath !== undefined
        || options.eventLogDirectory !== undefined
        || options.modelFailureLedgerPath !== undefined
        || options.inboxPath !== undefined
        || options.schedulePath !== undefined
        || options.sidecarLogDirectory !== undefined
        || options.spawnConsentPath !== undefined;
}

export function catalogMaxAgeMs(config: VeraConfig): number {
    const days = config.model_catalog_max_age_days;
    return days === undefined
        ? DEFAULT_CATALOG_MAX_AGE_MS
        : days * 24 * 60 * 60 * 1000;
}

export type { CatalogRefreshOutcome };

export function retainedCatalogList(
    provider: string,
    snapshot: ProviderCatalog | undefined,
    models?: readonly SuggestedModel[],
): boolean {
    if (snapshot === undefined || snapshot.provider !== provider) return false;
    if (snapshot.models.length === 0) return provider !== "ollama" || snapshot.fetched_at !== undefined;
    if (models === undefined) return true;
    const saved = new Set(snapshot.models.map((model) => model.id));
    return models.some((model) => model.provider === provider
        && model.description !== "configured model" && saved.has(model.model));
}

export type CatalogRefreshFailure =
    | ProviderCatalogFailure
    | "missing_credential"
    | "persistence_failed"
    | "invalid";

export interface CatalogRefreshOptions {
    readonly authStorage?: AuthStorage;
    readonly cacheDir?: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly authorization?: CodexCatalogAuthorization;
    readonly log?: HostLog;
}

/** A refresh outcome plus the provider's full list when the answer was authoritative. */
export interface CatalogRefreshListing {
    readonly provider: string;
    readonly outcome: CatalogRefreshOutcome;
    readonly attempted: boolean;
    readonly rows?: readonly SuggestedModel[];
    /** Present only for a full, parsed, non-empty answer with no failure. */
    readonly listed?: readonly string[];
}

export async function refreshProviderCatalogs(
    config: VeraConfig,
    options: CatalogRefreshOptions = {},
): Promise<readonly CatalogRefreshOutcome[]> {
    return (await refreshProviderCatalogListings(config, options)).map((entry) => entry.outcome);
}

export async function refreshProviderCatalogListings(
    config: VeraConfig,
    options: CatalogRefreshOptions = {},
): Promise<readonly CatalogRefreshListing[]> {
    const cacheOptions = options.cacheDir === undefined
        ? {}
        : { cacheDir: options.cacheDir };
    removeStaleArenaSnapshot(cacheOptions);
    const authStorage = options.authStorage ?? createAuthStorage();
    const descriptors = standardProviderDescriptors(config);
    const anthropicDescriptors = anthropicProviderDescriptors(config);
    const ollamaEnabled = providerEnabled(config, "ollama");
    const openrouterEnabled = providerEnabled(config, "openrouter");
    const codexEnabled = providerEnabled(config, OPENAI_CODEX_PROVIDER_ID);
    const [ollama, openrouter, standard, codex, anthropic] = await Promise.all([
        ollamaEnabled
            ? discoverConfiguredOllama(config, {
                ...cacheOptions,
                ...(options.log === undefined ? {} : { log: options.log }),
                ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            })
            : undefined,
        openrouterEnabled
            ? discoveredOpenRouterModelsResult(config, {
                ...cacheOptions,
                maxAgeMs: 0,
                ...(options.log === undefined ? {} : { log: options.log }),
                ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            })
            : undefined,
        Promise.all(descriptors.map((descriptor) =>
            standardProviderModels(descriptor, config, authStorage, {
                ...cacheOptions,
                maxAgeMs: 0,
                ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            }).catch((error) => {
                options.log?.({ type: "provider_discovery_failed", message: safeDiscoveryError(error, descriptor.baseUrl) });
                return { models: [], attempted: true, failure: "invalid" as const };
            })
        )),
        codexEnabled
            ? refreshCodexCatalog(authStorage, {
                ...cacheOptions,
                ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
                ...(options.authorization === undefined ? {} : { authorization: options.authorization }),
            })
            : undefined,
        Promise.all(anthropicDescriptors.map((descriptor) =>
            anthropicProviderModels(descriptor, config, authStorage, {
                ...cacheOptions, maxAgeMs: 0,
                ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
                ...(options.log === undefined ? {} : { log: options.log }),
            })
        )),
    ]);
    const listings: CatalogRefreshListing[] = [];
    if (ollama !== undefined && ollama.available) {
        const models = ollama.models.map((model) => model.model);
        listings.push({
            provider: "ollama",
            outcome: { provider: "ollama", models: models.length },
            attempted: true,
            rows: ollama.models,
            ...(models.length === 0 ? {} : { listed: models }),
        });
    } else if (ollama !== undefined) {
        listings.push({
            provider: "ollama",
            outcome: { provider: "ollama", failure: ollama.persistenceFailed ? "persistence_failed" : "unavailable" },
            attempted: true,
        });
    }
    if (!openrouterEnabled) {
        // Off providers get no listing, so the daily scan records no miss for them.
    } else if (openrouter === undefined || (!openrouter.attempted && !hasOpenRouterCredential(config))) {
        listings.push({
            provider: "openrouter",
            outcome: { provider: "openrouter", failure: "missing_credential" },
            attempted: false,
        });
    } else if (openrouter.failure !== undefined) {
        listings.push({
            provider: "openrouter",
            outcome: {
                provider: "openrouter",
                failure: openrouter.failure,
                ...(openrouter.keptModels === 0
                    ? {}
                    : { keptModels: openrouter.keptModels }),
            },
            attempted: openrouter.attempted,
        });
    } else {
        const models = openrouter.models.map((model) => model.model);
        listings.push({
            provider: "openrouter",
            outcome: { provider: "openrouter", models: models.length },
            attempted: openrouter.attempted,
            rows: openrouter.models,
            ...(models.length === 0 ? {} : { listed: models }),
        });
    }
    for (const [index, result] of standard.entries()) {
        const descriptor = descriptors[index]!;
        listings.push({
            provider: descriptor.id,
            outcome: standardRefreshOutcome(descriptor.id, result),
            attempted: result.attempted,
            ...(result.failure === undefined ? { rows: result.models } : {}),
            ...(result.failure === undefined && result.models.length > 0
                ? { listed: result.models.map((model) => model.model) }
                : {}),
        });
    }
    for (const [index, result] of anthropic.entries()) {
        const provider = anthropicDescriptors[index]!.id;
        listings.push({ provider, outcome: standardRefreshOutcome(provider, result), attempted: result.attempted,
            ...(result.failure === undefined ? { rows: result.models } : {}),
            ...(result.failure === undefined && result.models.length > 0 ? { listed: result.models.map((model) => model.model) } : {}) });
    }
    if (codex !== undefined) {
        listings.push(codexListing(codex, options.cacheDir));
    }
    return listings;
}

function codexListing(
    outcome: CatalogRefreshOutcome,
    cacheDir: string | undefined,
): CatalogRefreshListing {
    if (outcome.failure !== undefined) {
        return { provider: outcome.provider, outcome, attempted: true };
    }
    const catalog = readCodexCatalog(cacheDir);
    const saved = catalog.models.map((model) => model.id);
    return {
        provider: outcome.provider,
        outcome,
        attempted: true,
        rows: catalog.models.map((model) => ({
            provider: outcome.provider,
            model: model.id,
            label: model.label,
            description: model.description ?? "",
            ...(model.context_window === undefined ? {} : { contextWindow: model.context_window }),
        })),
        ...(saved.length === 0 || saved.length !== outcome.models ? {} : { listed: saved }),
    };
}

// Signed out returns undefined: Codex is optional, unlike the configured providers.
export async function refreshCodexCatalog(
    authStorage: AuthStorage,
    options: {
        readonly cacheDir?: string;
        readonly fetch?: typeof globalThis.fetch;
        readonly log?: HostLog;
        readonly authorization?: CodexCatalogAuthorization;
    },
): Promise<CatalogRefreshOutcome | undefined> {
    if (!hasCodexCredential(authStorage)) return undefined;
    const log = options.log ?? createHostLogger();
    try {
        const catalog = await fetchCodexCatalog({ authStorage, ...options });
        return { provider: OPENAI_CODEX_PROVIDER_ID, models: catalog.models.length };
    } catch (error) {
        const failure = error instanceof CodexCatalogError ? error.failure : "unavailable";
        log({
            type: "codex_catalog_refresh_failed",
            failure,
            message: error instanceof Error ? error.message : String(error),
        });
        const kept = readCodexCatalog(options.cacheDir).models.length;
        return { provider: OPENAI_CODEX_PROVIDER_ID, failure, ...(kept === 0 ? {} : { keptModels: kept }) };
    }
}

export function replaceProviderRows(
    models: readonly SuggestedModel[],
    provider: string,
    rows: readonly SuggestedModel[],
    configured?: SuggestedModel,
): readonly SuggestedModel[] {
    const named = new Set(rows.map((row) => row.model));
    const replacement = named.has(configured?.model ?? "")
        ? [...rows]
        : configured === undefined
            ? [...rows]
            : [...rows, configured];
    return [
        ...models.filter((model) => model.provider !== provider),
        ...replacement,
    ];
}

export function applyCatalogRefreshListings(
    models: readonly SuggestedModel[],
    config: VeraConfig,
    listings: readonly CatalogRefreshListing[],
    cacheDir?: string,
): readonly SuggestedModel[] {
    let updated = models;
    for (const listing of listings) {
        if (listing.outcome.failure !== undefined || listing.rows === undefined) {
            if (listing.attempted) updated = withoutMismatchedReferenceRows(updated, config, listing.provider, cacheDir);
            continue;
        }
        const named = new Set(listing.rows.map((row) => row.model));
        const configured = updated.filter((row) => row.provider === listing.provider
            && row.description === "configured model" && !named.has(row.model));
        updated = replaceProviderRows(updated, listing.provider, [...listing.rows, ...configured]);
    }
    return withProviderRefreshability(withCachedWindows(
        updated.filter((model) => providerEnabled(config, model.provider)),
        readCachedWindowIndex(cacheDir === undefined ? {} : { cacheDir }),
    ), config);
}

function withoutMismatchedReferenceRows(
    models: readonly SuggestedModel[],
    config: VeraConfig,
    provider: string,
    cacheDir?: string,
): readonly SuggestedModel[] {
    const descriptor = findConfiguredProvider(provider, config);
    if (descriptor?.baseUrl === undefined || envReferenceName(descriptor.baseUrl) === undefined) return models;
    const options = cacheDir === undefined ? {} : { cacheDir };
    const snapshot = readSavedProviderCatalogSnapshot(provider, options);
    if (snapshot !== undefined && catalogMatchesEndpoint(descriptor, snapshot, options)) return models;
    return models.filter((model) => model.provider !== provider || model.description === "configured model");
}

function standardRefreshOutcome(
    provider: string,
    result: StandardProviderModelsResult,
): CatalogRefreshOutcome {
    return result.failure === undefined
        ? { provider, models: result.models.length }
        : {
            provider,
            failure: result.failure,
            ...(result.models.length === 0
                ? {}
                : { keptModels: result.models.length }),
        };
}

function standardProviderDescriptors(
    config: VeraConfig,
): readonly ProviderDescriptor[] {
    return configuredProviders(config).filter((provider) =>
        providerEnabled(config, provider.id) &&
        (provider.protocol === "openai-chat"
            || provider.protocol === "openai-responses")
        && provider.behaviorId === undefined
        && provider.discovery?.mode === "models"
    );
}

function anthropicProviderDescriptors(config: VeraConfig): readonly ProviderDescriptor[] {
    return configuredProviders(config).filter((provider) => providerEnabled(config, provider.id)
        && provider.protocol === "anthropic-messages" && provider.baseUrl !== undefined);
}

async function anthropicProviderModels(
    descriptor: ProviderDescriptor,
    config: VeraConfig,
    authStorage: Pick<AuthStorage, "getCredential">,
    options: { readonly cacheDir?: string; readonly maxAgeMs: number; readonly fetch?: typeof fetch; readonly log?: HostLog },
): Promise<StandardProviderModelsResult> {
    const cacheOptions = options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir };
    let resolved: ProviderDescriptor;
    try {
        resolved = resolveProviderEndpoint(descriptor, config);
    } catch (error) {
        options.log?.({ type: "provider_discovery_failed", message: safeDiscoveryError(error, descriptor.baseUrl) });
        return { models: [], attempted: true, failure: "invalid" };
    }
    let identity: string | undefined;
    try {
        identity = descriptor.baseUrl !== undefined && envReferenceName(descriptor.baseUrl) !== undefined
            ? providerEndpointIdentity(providerEndpointUrl(descriptor.baseUrl, "/models"), providerEndpointUrl(resolved.baseUrl!, "/models"), options.cacheDir)
            : undefined;
    } catch (error) {
        options.log?.({ type: "provider_discovery_failed", message: safeDiscoveryError(error, descriptor.baseUrl) });
        return { models: [], attempted: true, failure: "persistence_failed" };
    }
    const endpoint = identity ?? providerEndpointUrl(resolved.baseUrl!, "/models");
    const fresh = readFreshProviderCatalogSnapshot(descriptor.id, options.maxAgeMs, cacheOptions, endpoint);
    const rows = (catalog: ProviderCatalog | undefined): SuggestedModel[] => catalog?.models.map((model) => ({
        provider: descriptor.id, model: model.id, label: model.label, description: model.description ?? "",
    })) ?? [];
    if (fresh !== undefined) return { models: rows(fresh), attempted: false };
    const key = apiKey(authStorage, descriptor.id) ?? (descriptor.envVar === undefined ? undefined : process.env[descriptor.envVar]);
    if (descriptor.credential === "api_key" && !key) return { models: [], attempted: false, failure: "missing_credential" };
    let catalog: ProviderCatalog;
    try {
        catalog = await readModelCatalog({ provider: descriptor.id, baseUrl: resolved.baseUrl!, protocol: descriptor.protocol!,
            ...(identity === undefined ? {} : { endpointIdentity: identity }),
            ...(key === undefined ? {} : { apiKey: key }), ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
    } catch {
        const saved = readSavedProviderCatalogSnapshot(descriptor.id, cacheOptions);
        return { models: rows(saved?.endpoint === endpoint ? saved : undefined), attempted: true, failure: "unavailable" };
    }
    try {
        writeProviderCatalogSnapshot(catalog, cacheOptions);
    } catch {
        const saved = readSavedProviderCatalogSnapshot(descriptor.id, cacheOptions);
        return { models: rows(saved?.endpoint === endpoint ? saved : undefined), attempted: true, failure: "persistence_failed" };
    }
    return { models: rows(catalog), attempted: true };
}

async function standardProviderModels(
    descriptor: ProviderDescriptor | undefined,
    config: VeraConfig,
    authStorage: Pick<AuthStorage, "getCredential">,
    options: { readonly cacheDir?: string; readonly maxAgeMs: number; readonly fetch?: typeof globalThis.fetch },
): Promise<StandardProviderModelsResult> {
    if (
        descriptor === undefined
        || descriptor.baseUrl === undefined
        || descriptor.discovery === undefined
    ) {
        return { models: [], attempted: false, failure: "invalid" };
    }
    const resolved = resolveProviderEndpoint(descriptor, config);
    const key = descriptor.discovery.credential === "none"
        ? undefined
        : apiKey(authStorage, descriptor.id)
            ?? (descriptor.envVar === undefined
                ? undefined
                : process.env[descriptor.envVar]);
    if (
        descriptor.discovery.credential === "required"
        && key === undefined
    ) {
        return { models: [], attempted: false, failure: "missing_credential" };
    }
    const catalog = await refreshOpenAIProviderCatalog({
        provider: descriptor.id,
        baseUrl: resolved.baseUrl!,
        ...(key === undefined ? {} : { apiKey: key }),
        ...(descriptor.discovery.credential === "required"
            ? {}
            : { preserveEmpty: true }),
        catalogLayers: descriptor.compatibility?.catalog ?? [],
        endpoint: standardProviderDiscoveryEndpoint(resolved),
        ...(envReferenceName(descriptor.baseUrl) === undefined ? {} : {
            endpointIdentity: providerEndpointIdentity(
                standardProviderDiscoveryEndpoint(descriptor), standardProviderDiscoveryEndpoint(resolved), options.cacheDir,
            ),
        }),
        ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        maxAgeMs: options.maxAgeMs,
    });
    const previous = catalog.status === "persistence_failed"
        ? readSavedProviderCatalogSnapshot(descriptor.id, options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir })
        : undefined;
    const selected = catalog.status === "persistence_failed"
        ? previous !== undefined && catalogMatchesEndpoint(descriptor, previous, options) ? previous : undefined
        : providerCatalog(catalog);
    const models = selected?.models.map((model) => ({
        provider: descriptor.id,
        model: model.id,
        label: model.label,
        description: model.description ?? "",
        ...(model.context_window === undefined ? {} : { contextWindow: model.context_window }),
    })) ?? [];
    return {
        models,
        attempted: catalog.status !== "fresh",
        ...standardProviderFailure(catalog),
    };
}

interface StandardProviderModelsResult {
    readonly models: readonly SuggestedModel[];
    readonly attempted: boolean;
    readonly failure?: CatalogRefreshFailure;
}

function providerCatalog(
    result: ProviderCatalogRefreshResult,
) {
    return result.status === "failed" ? undefined : result.catalog;
}

function standardProviderFailure(
    result: ProviderCatalogRefreshResult,
): { readonly failure?: CatalogRefreshFailure } {
    if (result.status === "stale" || result.status === "failed") {
        return { failure: result.failure };
    }
    return result.status === "persistence_failed"
        ? { failure: "persistence_failed" }
        : {};
}

export function standardProviderDiscoveryEndpoint(
    descriptor: ProviderDescriptor,
): string {
    return catalogDiscoveryEndpoint(descriptor)!;
}

export function withProviderRows(
    models: readonly SuggestedModel[],
    provider: string,
    rows: readonly SuggestedModel[],
): readonly SuggestedModel[] {
    if (rows.length === 0) {
        return models;
    }
    const named = new Set(rows.map((row) => row.model));
    const others = models.filter((model) =>
        model.provider !== provider
        || (model.description === "configured model" && !named.has(model.model))
    );
    return [...others, ...rows];
}

async function discoverAvailableModels(
    config: VeraConfig,
    authStorage: AuthStorage,
    log: HostLog,
    cacheDir?: string,
    maxAgeMs = catalogMaxAgeMs(config),
    onAttempt?: (provider: string, outcome: CatalogRefreshAttempt["outcome"], models?: readonly SuggestedModel[]) => void,
): Promise<readonly SuggestedModel[]> {
    const catalog = catalogModels(config);
    const cacheOptions = cacheDir === undefined ? {} : { cacheDir };
    const descriptors = standardProviderDescriptors(config);
    const anthropicDescriptors = anthropicProviderDescriptors(config);
    const [ollama, openrouter, standard, anthropic] = await Promise.all([
        providerEnabled(config, "ollama")
            ? discoverConfiguredOllama(config, { log, ...cacheOptions })
            : Promise.resolve(undefined),
        providerEnabled(config, "openrouter")
            ? discoveredOpenRouterModelsResult(config, { ...cacheOptions, maxAgeMs, log })
            : Promise.resolve(undefined),
        Promise.all(descriptors.map((descriptor) =>
            standardProviderModels(descriptor, config, authStorage, {
                ...cacheOptions,
                maxAgeMs,
            }).catch((error) => {
                log({ type: "provider_discovery_failed", message: safeDiscoveryError(error, descriptor.baseUrl) });
                return { models: [], attempted: true, failure: "invalid" as const };
            })
        )),
        Promise.all(anthropicDescriptors.map((descriptor) => anthropicProviderModels(descriptor, config, authStorage, { ...cacheOptions, maxAgeMs, log }))),
    ]);
    catalog.push(...(ollama?.models ?? []));
    catalog.push(...standard.flatMap((result) => result.models));
    catalog.push(...anthropic.flatMap((result) => result.models));
    if ((openrouter?.models.length ?? 0) > 0) {
        for (let index = catalog.length - 1; index >= 0; index -= 1) {
            if (catalog[index]!.provider === "openrouter") {
                catalog.splice(index, 1);
            }
        }
        catalog.push(...openrouter!.models);
    }
    catalog.push(...discoveredCodexModels(config, cacheOptions));
    catalog.push(...cachedProviderModels(
        configuredProviders(config)
            .filter((provider) => providerEnabled(config, provider.id))
            .map((provider) => provider.id),
        catalog,
        {
            ...cacheOptions,
            acceptSnapshot: (provider, snapshot) => {
                const descriptor = configuredProviders(config).find((entry) => entry.id === provider);
                return descriptor !== undefined && catalogMatchesEndpoint(descriptor, snapshot, cacheOptions);
            },
        },
    ));
    if (!catalog.some((item) =>
        item.provider === config.provider && item.model === config.model
    )) {
        catalog.unshift({
            provider: config.provider,
            model: config.model,
            label: config.model,
            description: "configured model",
        });
    }
    const discovered = withProviderRefreshability(
        withCachedWindows(
            catalog.filter((model) => providerEnabled(config, model.provider)),
            readCachedWindowIndex(cacheOptions),
        ),
        config,
    );
    if (ollama !== undefined) onAttempt?.("ollama", ollama.available ? "success" : "failure", ollama.available ? undefined : discovered);
    if (openrouter?.attempted === true) onAttempt?.("openrouter", openrouter.failure === undefined ? "success" : "failure", openrouter.failure === undefined ? undefined : discovered);
    for (const [index, result] of standard.entries()) {
        if (result.attempted) onAttempt?.(descriptors[index]!.id, result.failure === undefined ? "success" : "failure", result.failure === undefined ? undefined : discovered);
    }
    for (const [index, result] of anthropic.entries()) {
        if (result.attempted) onAttempt?.(anthropicDescriptors[index]!.id, result.failure === undefined ? "success" : "failure", result.failure === undefined ? undefined : discovered);
    }
    return discovered;
}

function withProviderRefreshability(
    models: readonly SuggestedModel[],
    config: VeraConfig,
): readonly SuggestedModel[] {
    return models.map((model) =>
        isRefreshableProvider(model.provider, config)
            ? { ...model, refreshable: true }
            : model.refreshable === undefined
                ? model
                : { ...model, refreshable: undefined }
    );
}

function hasProviderCredential(
    provider: string,
    authStorage?: Pick<AuthStorage, "getCredential">,
): boolean {
    try {
        return authStorage?.getCredential(provider) !== undefined;
    } catch {
        return false;
    }
}

export interface CodexDiscoveryOptions {
    readonly authStorage?: AuthStorage;
    readonly cacheDir?: string;
}

export function discoveredCodexModels(
    config: VeraConfig,
    options: CodexDiscoveryOptions = {},
): readonly SuggestedModel[] {
    if (!providerEnabled(config, OPENAI_CODEX_PROVIDER_ID)) return [];
    if (
        config.provider !== "openai-codex"
        && !hasCodexCredential(options.authStorage)
    ) {
        return [];
    }

    return readCodexCatalog(options.cacheDir).models.map((model) => ({
        provider: "openai-codex",
        model: model.id,
        label: model.label,
        description: model.description ?? "",
        ...(model.context_window === undefined
            ? {}
            : { contextWindow: model.context_window }),
    }));
}

function hasCodexCredential(authStorage?: AuthStorage): boolean {
    try {
        return (authStorage ?? createAuthStorage())
            .getCredential("openai-codex") !== undefined;
    } catch {
        return false;
    }
}

const REFRESH_FAILURE_REASON: Record<CatalogRefreshFailure, string> = {
    authentication: "The provider rejected the credentials.",
    unavailable: "No response from the provider.",
    malformed_response: "The provider's model list could not be read.",
    empty_response: "The provider listed no models.",
    missing_credential: "No API key is set.",
    persistence_failed: "The saved list could not be written.",
    invalid: "The provider's settings are not valid.",
};

/** The error text is safe only when it does not echo the key. */
function catalogErrorReason(error: unknown, rawEndpoint: string | undefined, apiKey: string | undefined): string {
    const secrets = endpointSecrets(rawEndpoint);
    if (apiKey !== undefined && apiKey.length >= 8) secrets.push(apiKey);
    const message = boundedRefusalReason(safeDiscoveryError(error, rawEndpoint), secrets);
    if (message === "" || (apiKey !== undefined && apiKey !== "" && message.includes(apiKey))) {
        return "The provider could not be asked for its models.";
    }
    return /[.!?…]$/.test(message) ? message : `${message}.`;
}

function safeDecode(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function endpointSecrets(rawEndpoint: string | undefined): string[] {
    if (rawEndpoint === undefined) return [];
    let url: URL;
    try {
        url = new URL(rawEndpoint);
    } catch {
        return [];
    }
    const secrets: string[] = [];
    if (url.search.length > 1) secrets.push(url.search.slice(1));
    if (url.password !== "") {
        secrets.push(`${url.username}:${url.password}`);
        secrets.push(`${safeDecode(url.username)}:${safeDecode(url.password)}`);
    }
    return secrets;
}

function safeDiscoveryError(error: unknown, rawEndpoint?: string): string {
    if (error instanceof ConfigEnvReferenceError || error instanceof ConfigEnvEndpointError) return error.message;
    if (rawEndpoint !== undefined && envReferenceName(rawEndpoint) !== undefined) return "Provider discovery failed";
    return error instanceof Error ? error.message : "Provider discovery failed";
}

async function discoverConfiguredOllama(
    config: VeraConfig,
    options: OllamaDiscoveryOptions,
    throwConfigError = false,
): Promise<OllamaDiscoveryResult> {
    const descriptor = findConfiguredProvider("ollama", config);
    const raw = descriptor?.baseUrl;
    try {
        const resolved = descriptor === undefined ? undefined : resolveProviderEndpoint(descriptor, config);
        return await discoverOllamaModelCatalog({
            ...options,
            ...(config.provider_endpoints?.ollama === undefined ? {} : { host: resolved?.baseUrl }),
            ...(raw === undefined || envReferenceName(raw) === undefined || resolved?.baseUrl === undefined
                ? {} : { hostIdentity: providerEndpointIdentity(raw, resolved.baseUrl, options.cacheDir) }),
        });
    } catch (error) {
        if (throwConfigError && (error instanceof ConfigEnvReferenceError || error instanceof ConfigEnvEndpointError)) {
            throw error;
        }
        options.log?.({ type: "provider_discovery_failed", message: safeDiscoveryError(error, raw) });
        return { available: false, models: [] };
    }
}

export interface OllamaDiscoveryOptions {
    readonly host?: string;
    readonly cacheDir?: string;
    readonly fetch?: (
        input: string | URL | Request,
        init?: RequestInit,
    ) => Promise<Response>;
    readonly log?: HostLog;
    readonly hostIdentity?: string;
}

export interface OllamaDiscoveryResult {
    readonly available: boolean;
    readonly models: readonly SuggestedModel[];
    readonly persistenceFailed?: true;
}

/** An Ollama that is not running must not delay startup or empty the picker. */
export async function discoveredOllamaModels(
    options: OllamaDiscoveryOptions = {},
): Promise<readonly SuggestedModel[]> {
    return (await discoverOllamaModelCatalog(options)).models;
}

export async function discoverOllamaModelCatalog(
    options: OllamaDiscoveryOptions = {},
): Promise<OllamaDiscoveryResult> {
    const host = normalizeOllamaHost(
        options.host ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434",
        options.hostIdentity !== undefined,
    );
    const fetchImplementation = options.fetch ?? globalThis.fetch;
    const log = options.log ?? (() => {});
    const loggedHost = options.hostIdentity ?? host;

    let ids: readonly string[];
    try {
        const url = providerEndpointUrl(host, "/v1/models");
        const init: RequestInit = { signal: AbortSignal.timeout(750) };
        const request = options.hostIdentity === undefined ? { url, init } : endpointRequest(url, init);
        const response = await fetchImplementation(request.url, request.init);
        if (!response.ok) {
            log({
                type: "ollama_discovery_unavailable",
                host: loggedHost,
                reason: `HTTP ${response.status}`,
            });
            return { available: false, models: [] };
        }
        const body: unknown = await response.json();
        if (typeof body !== "object" || body === null || !Array.isArray(Reflect.get(body, "data"))) {
            throw new Error("response did not contain a model list");
        }
        ids = (Reflect.get(body, "data") as unknown[])
            .flatMap((item) => typeof item === "object" && item !== null
                && typeof Reflect.get(item, "id") === "string" && Reflect.get(item, "id") !== ""
                ? [Reflect.get(item, "id") as string] : []);
        if (options.hostIdentity !== undefined && feedResponseContainsUrlSecrets(ids, host)) {
            throw new Error("The model list contains URL credentials");
        }
    } catch (error) {
        log({
            type: "ollama_discovery_unavailable",
            host: loggedHost,
            reason: options.hostIdentity === undefined
                ? error instanceof Error ? error.message : String(error)
                : "No response from that host",
        });
        return { available: false, models: [] };
    }
    log({ type: "ollama_discovery_listed", host: loggedHost, models: ids });

    const described = await Promise.allSettled(ids.map(async (id) => {
        const url = providerEndpointUrl(host, "/api/show");
        const init: RequestInit = {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: id }),
            signal: AbortSignal.timeout(750),
        };
        const request = options.hostIdentity === undefined ? { url, init } : endpointRequest(url, init);
        const response = await fetchImplementation(request.url, request.init);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body: unknown = await response.json();
        const capabilities = ollamaCapabilities(body);
        if (options.hostIdentity !== undefined && feedResponseContainsUrlSecrets(capabilities, host)) {
            throw new Error("The model description contains URL credentials");
        }
        return {
            id,
            capabilities,
            contextWindow: ollamaContextWindow(body),
        };
    }));

    const models: SuggestedModel[] = [];
    const entries: CatalogModel[] = [];
    for (const [index, outcome] of described.entries()) {
        const id = ids[index]!;
        const detail = outcome.status === "fulfilled"
            ? outcome.value
            : { id, capabilities: undefined, contextWindow: undefined };
        const { capabilities, contextWindow } = detail;
        if (outcome.status === "rejected") {
            log({
                type: "ollama_model_probe_failed",
                model: id,
                reason: options.hostIdentity !== undefined ? "Model probe failed"
                    : outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
            });
        } else {
            log({
                type: "ollama_model_described",
                model: id,
                ...(capabilities === undefined ? {} : { capabilities }),
                ...(contextWindow === undefined
                    ? {}
                    : { context_window: contextWindow }),
            });
        }
        if (capabilities !== undefined) {
            if (
                capabilities.includes("embedding")
                || !capabilities.includes("completion")
            ) {
                log({
                    type: "ollama_model_excluded",
                    model: id,
                    reason: capabilities.includes("embedding")
                        ? "embedding model"
                        : "no completion capability",
                });
                continue;
            }
        }
        models.push({
            provider: "ollama",
            model: id,
            label: id,
            description: "installed locally",
            ...(contextWindow === undefined ? {} : { contextWindow }),
        });
        entries.push({
            id,
            label: modelNameFromId(id),
            description: "installed locally",
            ...(contextWindow === undefined
                ? {}
                : { context_window: contextWindow }),
            ...(capabilities?.includes("tools") ? { tool_support: true } : {}),
            ...(capabilities?.includes("thinking") ? { thinking_support: true } : {}),
            ...(capabilities === undefined ? { levels_known: false } : {}),
            levels: [],
        });
    }

    try {
        writeProviderCatalogSnapshot({
            schema_version: 2,
            provider: "ollama",
            fetched_at: new Date().toISOString(),
            ...(options.hostIdentity === undefined
                ? { endpoint: `${host}/v1/models` }
                : { endpoint: options.hostIdentity }),
            models: entries,
        }, options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir });
        log({
            type: "ollama_catalog_written",
            models: entries.map((entry) => entry.id),
        });
    } catch (error) {
        log({
            type: "ollama_catalog_write_failed",
            reason: error instanceof Error ? error.message : String(error),
        });
        return { available: false, models: [], persistenceFailed: true };
    }
    return { available: true, models };
}

export function ollamaCapabilities(
    value: unknown,
): readonly string[] | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return undefined;
    }
    const declared = (value as { capabilities?: unknown }).capabilities;
    return Array.isArray(declared)
        ? declared.filter((entry): entry is string => typeof entry === "string")
        : undefined;
}

export function ollamaContextWindow(value: unknown): number | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return undefined;
    }
    const body = value as { model_info?: unknown };
    if (
        typeof body.model_info !== "object"
        || body.model_info === null
        || Array.isArray(body.model_info)
    ) {
        return undefined;
    }
    const lengths = Object.entries(body.model_info)
        .filter(([key]) => key.endsWith(".context_length"))
        .map(([, value]) => value)
        .filter((value): value is number =>
            Number.isSafeInteger(value) && (value as number) > 0
        );
    return lengths[0];
}

export interface OmlxDiscoveryOptions {
    readonly baseUrl?: string;
    readonly apiKey?: string;
    readonly cacheDir?: string;
    readonly fetch?: (
        input: string | URL | Request,
        init?: RequestInit,
    ) => Promise<Response>;
    readonly log?: HostLog;
}

export interface OmlxDiscoveryResult {
    readonly available: boolean;
    readonly models: readonly SuggestedModel[];
}

const DEFAULT_OMLX_BASE_URL = "http://127.0.0.1:8000/v1";

function omlxDiscoveryAuth(
    authStorage: Pick<AuthStorage, "getCredential">,
): { apiKey?: string } {
    const stored = apiKey(authStorage, "omlx");
    const value = stored !== undefined && stored.length > 0
        ? stored
        : process.env.OMLX_API_KEY;
    return value === undefined ? {} : { apiKey: value };
}

export async function discoveredOmlxModels(
    options: OmlxDiscoveryOptions = {},
): Promise<readonly SuggestedModel[]> {
    return (await discoverOmlxModelCatalog(options)).models;
}

export async function discoverOmlxModelCatalog(
    options: OmlxDiscoveryOptions = {},
): Promise<OmlxDiscoveryResult> {
    const baseUrl = options.baseUrl ?? DEFAULT_OMLX_BASE_URL;
    const endpoint = providerEndpointUrl(baseUrl, "/models");
    const fetchImplementation = options.fetch ?? globalThis.fetch;
    const log = options.log ?? (() => {});
    let entries: readonly {
        readonly id?: unknown;
        readonly max_model_len?: unknown;
    }[];
    try {
        const response = await fetchImplementation(endpoint, {
            ...(options.apiKey === undefined
                ? {}
                : { headers: { authorization: `Bearer ${options.apiKey}` } }),
            signal: AbortSignal.timeout(750),
        });
        if (!response.ok) {
            log({
                type: "omlx_discovery_unavailable",
                endpoint,
                reason: `HTTP ${response.status}`,
            });
            return { available: false, models: [] };
        }
        const body = await response.json() as { data?: unknown };
        if (!Array.isArray(body.data)) {
            throw new Error("response did not contain a model list");
        }
        entries = body.data.filter(isOmlxModelEntry);
    } catch (error) {
        log({
            type: "omlx_discovery_unavailable",
            endpoint,
            reason: error instanceof Error ? error.message : String(error),
        });
        return { available: false, models: [] };
    }

    const models = entries.flatMap((entry) => {
        if (typeof entry.id !== "string" || entry.id.length === 0) {
            return [];
        }
        const contextWindow = positiveModelLength(entry.max_model_len);
        return [{
            provider: "omlx",
            model: entry.id,
            label: modelNameFromId(entry.id),
            description: "served locally",
            ...(contextWindow === undefined ? {} : { contextWindow }),
        }];
    });
    log({
        type: "omlx_discovery_listed",
        endpoint,
        models: models.map((model) => model.model),
    });
    try {
        writeProviderCatalogSnapshot({
            schema_version: 2,
            provider: "omlx",
            fetched_at: new Date().toISOString(),
            models: models.map((model) => ({
                id: model.model,
                label: model.label,
                description: model.description,
                ...(model.contextWindow === undefined
                    ? {}
                    : { context_window: model.contextWindow }),
                levels: [],
            })),
        }, options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir });
        log({
            type: "omlx_catalog_written",
            models: models.map((model) => model.model),
        });
    } catch (error) {
        log({
            type: "omlx_catalog_write_failed",
            reason: error instanceof Error ? error.message : String(error),
        });
    }
    return { available: true, models };
}

function isOmlxModelEntry(value: unknown): value is {
    readonly id?: unknown;
    readonly max_model_len?: unknown;
} {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveModelLength(value: unknown): number | undefined {
    return Number.isSafeInteger(value) && (value as number) > 0
        ? value as number
        : undefined;
}

export function configuredCatalog(
    config: VeraConfig,
    cacheDir?: string,
): readonly SuggestedModel[] {
    const catalog = catalogModels(config);
    const complete = config.model === "" || catalog.some((item) =>
        item.provider === config.provider && item.model === config.model
    )
        ? catalog
        : [{
            provider: config.provider,
            model: config.model,
            label: config.model,
            description: "configured model",
        }, ...catalog];
    return withCachedWindows(
        complete.filter((model) => providerEnabled(config, model.provider)),
        readCachedWindowIndex(cacheDir === undefined ? {} : { cacheDir }),
    );
}

function catalogModels(config: VeraConfig): SuggestedModel[] {
    const models: SuggestedModel[] = [];
    const seen = new Set(models.map((model) => `${model.provider}/${model.model}`));
    for (const configured of config.models ?? []) {
        const id = `${configured.provider}/${configured.model}`;
        if (seen.has(id)) continue;
        seen.add(id);
        models.push({
            provider: configured.provider,
            model: configured.model,
            label: configured.name,
            description: "configured model",
        });
    }
    return models;
}

function hasOpenRouterCredential(config: VeraConfig): boolean {
    return config.provider === "openrouter"
        || Boolean(process.env.OPENROUTER_API_KEY);
}

export interface OpenRouterDiscoveryOptions extends OpenRouterCatalogRefreshOptions {
    readonly log?: HostLog;
}

export async function discoveredOpenRouterModels(
    config: VeraConfig,
    options: OpenRouterDiscoveryOptions = {},
): Promise<readonly SuggestedModel[]> {
    return (await discoveredOpenRouterModelsResult(config, options)).models;
}

export interface OpenRouterDiscoveryResult {
    readonly models: readonly SuggestedModel[];
    readonly attempted: boolean;
    readonly failure?: OpenRouterCatalogFailure;
    /** Models already on disk when the fetch failed or returned nothing usable. */
    readonly keptModels: number;
}

export async function discoveredOpenRouterModelsResult(
    config: VeraConfig,
    options: OpenRouterDiscoveryOptions = {},
): Promise<OpenRouterDiscoveryResult> {
    if (!providerEnabled(config, "openrouter")) {
        return { models: [], attempted: false, keptModels: 0 };
    }
    const moved = config.provider_endpoints?.openrouter;
    const descriptor = findConfiguredProvider("openrouter", config);
    let endpoint = moved;
    if (moved !== undefined && options.endpoint === undefined && descriptor !== undefined) {
        try {
            endpoint = resolveProviderEndpoint(descriptor, config).baseUrl;
        } catch (error) {
            options.log?.({ type: "provider_discovery_failed", message: safeDiscoveryError(error, moved) });
            return { models: [], attempted: true, keptModels: 0, failure: "unavailable" };
        }
    }
    if (!hasOpenRouterCredential(config)) {
        return { models: [], attempted: false, keptModels: 0 };
    }
    let refreshed: Awaited<ReturnType<typeof refreshOpenRouterCatalogResult>>;
    try {
        refreshed = await refreshOpenRouterCatalogResult(
            endpoint === undefined || options.endpoint !== undefined
                ? options
                : {
                    ...options,
                    endpoint: providerEndpointUrl(endpoint, "/models"),
                    ...(moved === undefined || envReferenceName(moved) === undefined
                        ? {} : { endpointIdentity: providerEndpointIdentity(
                            providerEndpointUrl(moved, "/models"), providerEndpointUrl(endpoint, "/models"), options.cacheDir,
                        ) }),
                },
        );
    } catch (error) {
        if (moved === undefined || envReferenceName(moved) === undefined) throw error;
        options.log?.({ type: "provider_discovery_failed", message: safeDiscoveryError(error, moved) });
        return { models: [], attempted: true, keptModels: 0, failure: "unavailable" };
    }
    const catalog = refreshed.catalog;
    if (catalog === undefined) {
        return {
            models: [],
            attempted: refreshed.attempted,
            keptModels: 0,
            ...(refreshed.failure === undefined
                ? {}
                : { failure: refreshed.failure }),
        };
    }
    const hidden = reduceModels(catalog.models, {
        now: Math.floor(Date.now() / 1000),
        ...(config.model_picker_collapse_versions === true
            ? { collapseVersions: true }
            : {}),
        ...(config.model_picker_max_age_months === undefined
            ? {}
            : { maxAgeMonths: config.model_picker_max_age_months }),
        keep: new Set(
            catalog.models
                .filter((model) => model.recommended === true)
                .map((model) => model.id),
        ),
    });
    return {
        models: catalog.models.map((model) => ({
            provider: "openrouter",
            model: model.id,
            label: model.label,
            description: model.description ?? "",
            ...(model.context_window === undefined
                ? {}
                : { contextWindow: model.context_window }),
            ...(model.created === undefined ? {} : { created: model.created }),
            ...(hidden.has(model.id)
                ? { hiddenByDefault: hidden.get(model.id) }
                : {}),
        })),
        attempted: refreshed.attempted,
        ...(refreshed.failure === undefined
            ? {}
            : { failure: refreshed.failure }),
        keptModels: refreshed.keptModels,
    };
}

async function closeResidentHost(
    server: HostServer,
    sessionHost: SessionHost,
    closeInbox: () => void | Promise<void> = () => {},
    closeSidecars: () => void | Promise<void> = () => {},
): Promise<void> {
    try {
        await closeSidecars();
    } finally {
        await closeServerAndRest(server, sessionHost, closeInbox);
    }
}

async function closeServerAndRest(
    server: HostServer,
    sessionHost: SessionHost,
    closeInbox: () => void | Promise<void>,
): Promise<void> {
    try {
        await server.close();
    } finally {
        try {
            await sessionHost.close();
        } finally {
            await closeInbox();
        }
    }
}
