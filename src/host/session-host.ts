import { randomUUID } from "node:crypto";
import { isCompiledRelease, runtimePath } from "../release/runtime-path.ts";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configuredTurnPolicy } from "../turn-policy.ts";
import { defaultTrustNoticePath, TrustNoticeStore } from "./trust-notice.ts";

import {
    configuredCompaction,
    configuredCompactionModels,
    configuredCompactionOverrides,
    configuredModelFallback,
    configuredOverrides,
    configuredReviewer,
    configuredReviewers,
    configuredSubagentModel,
    configuredToolResults,
    eventLogEnabled,
    sandboxConfigOf,
    searchToolOptionsOf,
    type VeraConfig,
} from "../config.ts";
import { defaultEventLogPath, eventLogRoot } from "../engine/events.ts";
import { createReviewLogger, defaultReviewLogPath } from "../engine/review-log.ts";
import { workerExtensionConfigs } from "../extensions/host-set.ts";
import { configuredMcpServerNames } from "./session-host/mcp-server-names.ts";
import { FEEDBACK_EXTENSION_ID, isIncludedExtensionOn, PROJECTS_EXTENSION_ID, PROJECTS_OFF_MESSAGE } from "../extensions/included-state.ts";
import { readPluginSnapshot, workerPluginSnapshot } from "../plugins/catalog.ts";
import { createExtensionConfigWatch } from "./extension-config-watch.ts";
import { adapterCacheFingerprint } from "../providers/routing.ts";
import { ModelFailureLedger } from "../store/model-failures.ts";
import { reserveSessionIdentity } from "./session-identity-reservation.ts";
import { createWorkerAdapterOptions } from "./worker/adapter.ts";

import {
    defaultPermissionPreferencesPath,
    PermissionPreferenceStore,
} from "../engine/permission-preferences.ts";
import { credentialFingerprint } from "../providers/auth-storage.ts";
import { createConfiguredModelAdapter } from "../providers/configured.ts";
import { createLeasedAdapter } from "./pool/leased-adapter.ts";
import { createLearnedFactObserver } from "./pool/learned-facts.ts";
import { applyConfigDefaults } from "./pool/config-defaults.ts";
import type { FailedRequestCapture } from "../providers/failed-request-capture.ts";
import { OpenRouterAllowanceGuard } from "../providers/openrouter-allowance-guard.ts";
import { skillScriptTool } from "../skills/script.ts";
import type { ManagedProcessObservationHandlers, ManagedProcessObservationSettlement } from "../tools/process-runtime.ts";
import {
    AgentRegistry,
    type RegisteredAgentSummary,
} from "./agent-registry.ts";
import { workerExtensionsEnabled } from "./agent-registry/helpers.ts";
import { createExtensionHostServices } from "./extension-host-services.ts";
import { createSessionShowHub } from "./session-show.ts";
import { createProjectChangeHub, publishAfterRequest } from "./project-changes.ts";
import { createProjectSessionHub } from "./project-sessions.ts";
import { ProcessObservationCoordinator } from "./process-observations.ts";
import { RunningCommandTracker } from "./running-commands.ts";
import { orderByExtension } from "./pool/extension-catalog.ts";
import { bindArcSessionTools } from "./arc-session-tools.ts";
import { SessionImportNotes } from "./session-import-note.ts";

import { SandboxManager } from "../sandbox/manager.ts";
import { startSessionExtensions, withoutArcExtension, withoutHostExtensions } from "./session-host/extensions.ts";
import { createSessionHandlers } from "./session-host/handlers.ts";
import { createSessionHooks } from "./session-host/hooks.ts";
import { indexClosedMembers, indexStoredSessions } from "./session-host/storage.ts";
import type { ExtensionSessionServices, SessionHost, StartSessionHostOptions } from "./session-host/types.ts";
import { createModelPriceSource } from "./model-prices.ts";

export type { SessionHost, StartSessionHostOptions } from "./session-host/types.ts";

export interface StartedSessionHost extends SessionHost {
    readonly startupConfig: VeraConfig;
    readonly currentConfig: () => VeraConfig;
}

export async function startSessionHost(options: StartSessionHostOptions): Promise<StartedSessionHost> {
    const {
        home, configPath, cacheDirectory, sessionDirectory, sessionIdentityReservationRoot,
        blockedDirectory, modelFailureLedgerPath, authStorage, currentReachability,
        hostLog, startupFindings, timed, eventLogDirectory,
    } = options;
    let applyHostPaths = (config: VeraConfig): VeraConfig => config;
    const currentConfig = () => applyHostPaths(options.currentConfig());
    const logDirectory = eventLogRoot(home);
    const reviewLog = createReviewLogger({ path: defaultReviewLogPath(home) });
    const storedPreferences = options.workerGlobals?.permissionPreferences
        ?? await timed("permission_preferences", () => PermissionPreferenceStore.open(
            options.permissionPreferencesPath
            ?? defaultPermissionPreferencesPath(home),
        ));
    const permissionPreferences = options.onPreferencesChanged === undefined ? storedPreferences : {
        list: () => storedPreferences.list(),
        async add(when: Parameters<typeof storedPreferences.add>[0]) {
            const result = await storedPreferences.add(when);
            options.onPreferencesChanged!();
            return result;
        },
        async remove(id: string) {
            const removed = await storedPreferences.remove(id);
            if (removed) options.onPreferencesChanged!();
            return removed;
        },
    };
    let startupConfig = options.config;
    // The projects extension loads or stays out at host start, so its requests answer from the same startup config.
    const projectsOn = isIncludedExtensionOn(PROJECTS_EXTENSION_ID, options.config);
    if (options.sessionWorker !== true) {
        try {
            const { pluginStoreMigration } = await import("../migration/index.ts");
            if (pluginStoreMigration.pending(home)) {
                const { report, host_paths } = await pluginStoreMigration.run(home);
                for (const failure of report.failures) {
                    options.startupLog({
                        type: "host_startup_plugin_migration", outcome: "failed",
                        message: `Plugin migration: ${failure}`,
                    });
                }
                for (const kept of report.retained) {
                    options.startupLog({
                        type: "host_startup_plugin_migration", outcome: "retained",
                        message: `Plugin migration: ${kept} stays in the old store`,
                    });
                }
                if (report.migrated.length > 0 || report.rollback.length > 0) {
                    options.startupLog({
                        type: "host_startup_plugin_migration",
                        outcome: report.failures.length === 0 ? "completed" : "partial",
                        message: `Plugin migration copied ${report.migrated.length} package(s); ${report.failures.length} problem(s).`,
                    });
                }
                if (host_paths.length > 0) {
                    const { createMigratedHostPathMapper } = await import("../plugins/migrate-startup.ts");
                    applyHostPaths = createMigratedHostPathMapper(host_paths);
                    let current = applyHostPaths(options.config);
                    try { current = currentConfig(); } catch (error) {
                        options.startupLog({
                            type: "host_startup_plugin_migration", outcome: "failed",
                            message: `Plugin migration could not refresh config: ${error instanceof Error ? error.message : String(error)}`,
                        });
                    }
                    startupConfig = current;
                }
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const skipped = message.startsWith("Another operation is using ");
            options.startupLog({
                type: "host_startup_plugin_migration", outcome: skipped ? "skipped" : "failed",
                message: `Plugin migration ${skipped ? "skipped" : "failed"}: ${message}`,
            });
        }
    }
    // A session worker is handed its extension configs; only the host process reads the plugin registry.
    const pluginSnapshot = options.sessionWorker === true
        ? workerPluginSnapshot(home, options.pluginWorkerExtensions)
        : readPluginSnapshot({ veraHome: home });
    for (const warning of pluginSnapshot.warnings) {
        hostLog({ type: "host_startup_plugin_warning", message: warning });
    }
    const { extensions, sessionIdentity, extensionLoadFailures, pluginWorkerExtensions } = await startSessionExtensions({
        ...options,
        config: startupConfig,
        pluginSnapshot,
    });
    const extensionConfigWatch = options.sessionWorker === true || options.poolHost !== true
        ? createExtensionConfigWatch({
            configPath,
            config: startupConfig,
            currentConfig,
            pluginSnapshot,
        })
        : undefined;
    const hasModelRequestHooks = extensions.modelRequestHooks().length > 0;
    const openRouterAllowanceGuard = new OpenRouterAllowanceGuard();
    const sessionImportNotes = new SessionImportNotes((sessionId) => join(sessionDirectory, `${sessionId}.jsonl`));
    const createAdapter = options.createAdapter
        ?? ((
            provider?: string,
            repoRoot?: string,
            captureFailedRequest?: FailedRequestCapture,
        ) => {
            const config = currentConfig();
            const selected = {
                ...config,
                provider: (provider ?? config.provider) as
                    VeraConfig["provider"],
            };
            const adapterOptions = {
                authStorage,
                log: hostLog,
                openRouterAllowanceGuard,
                ...(repoRoot === undefined ? {} : { projectRoot: repoRoot }),
                ...(captureFailedRequest === undefined
                    ? {}
                    : { captureFailedRequest }),
            };
            const lease = options.workerGlobals?.lease.bind(options.workerGlobals) ?? options.hostCredentialLease;
            return lease === undefined
                ? createConfiguredModelAdapter(selected, adapterOptions)
                : createLeasedAdapter(selected, adapterOptions, lease);
        });
    const services = options.createServices(createAdapter, options.sessionWorker);
    const processObservations = options.workerGlobals === undefined && options.processObservations === undefined
        ? new ProcessObservationCoordinator(services.inboxDelivery.store, services.inboxDelivery, {
            formatProcessOutcome(extensionId, outcome, signal) {
                if (!isIncludedExtensionOn(extensionId, currentConfig())) {
                    return Promise.resolve(undefined);
                }
                return extensions.formatProcessOutcome(extensionId, outcome, signal);
            },
        })
        : undefined;
    const observationExecutorId = processObservations === undefined ? undefined : `local:${randomUUID()}`;
    const runningCommands = processObservations === undefined ? undefined
        : new RunningCommandTracker(services.inboxDelivery.store.runningCommands, hostLog);
    const observationHandlers = options.processObservations ?? (processObservations === undefined ? undefined : {
        async onObservationStarted(start) { processObservations.start(observationExecutorId!, start); },
        async onObservationSettled(settlement) { await processObservations.settle(observationExecutorId!, settlement); },
        async onObservationInterrupted(start) { await processObservations.interruptObservation(observationExecutorId!, start); },
        onProcessStarted(pid, startedAt, sessionId, processId) {
            runningCommands!.started({ processId, executorId: observationExecutorId!, sessionId, pid, startedAt });
        },
        onProcessSettled(_pid, _sessionId, processId) { runningCommands!.settled(observationExecutorId!, processId); },
    } satisfies ManagedProcessObservationHandlers);
    const eventLogPathForId = eventLogEnabled(currentConfig())
        ? (agentId: string, cwd: string) =>
            eventLogDirectory === undefined
                ? defaultEventLogPath(agentId, cwd, logDirectory)
                : join(eventLogDirectory, `${agentId}.jsonl`)
        : undefined;
    const storedSessionIndex = new Map<string, RegisteredAgentSummary>();
    const extensionEntries = (options.remoteExtensions === undefined
        ? extensions.toolsByExtension()
        : orderByExtension(options.remoteExtensions.catalog.extensionOrder,
            [...extensions.toolsByExtension(), ...options.remoteExtensions.tools], (entry) => entry.extensionId))
        .map((entry) => ({ ...entry, tool: { ...entry.tool, extensionId: entry.extensionId } }));
    const extensionTools = [...extensionEntries.map((entry) => entry.tool), skillScriptTool];
    const arcTools = new Set(extensionEntries.filter((entry) => entry.extensionId === "vera.arc").map((entry) => entry.tool));
    const sandbox = new SandboxManager({
        config: () => sandboxConfigOf(currentConfig()),
        permissionRules: () => currentConfig().permission_rules ?? [],
        log: hostLog,
    });
    // One hop for a project that gains a session: the registry publishes here and attached clients subscribe.
    const projectSessions = createProjectSessionHub();
    // One hop for a project record change, so a coordinator's edit reaches an open project view.
    const projectChanges = createProjectChangeHub();
    const registry: AgentRegistry = new AgentRegistry({
        sandbox,
        forgetRestartRecords: options.forgetRestartRecords,
        readToolOptions: () => searchToolOptionsOf(currentConfig()),
        processObservations: observationHandlers === undefined ? undefined : {
            ...observationHandlers,
            ...(observationHandlers.onObservationSettled === undefined ? {} : {
                async onObservationSettled(settlement: ManagedProcessObservationSettlement) {
                    try {
                        await observationHandlers.onObservationSettled!(settlement);
                    } catch (error) {
                        registry.agents.get(settlement.ownerId)?.agent.appendHarnessMessage(
                            `Could not confirm delivery of monitored process ${settlement.processId}. `
                                + "Inspect the process; any saved outcome will be retried when the host restarts.",
                            "error",
                        );
                        throw error;
                    }
                },
            }),
        },
        ...services.models,
        hostLog,
        ...(options.workerGlobals === undefined ? {} : {
            prepareModelCatalog: () => {
                applyConfigDefaults(registry, currentConfig());
                return options.workerGlobals!.ensureCatalog();
            },
            beforeModelTerminal: createLearnedFactObserver(options.workerGlobals, home, hostLog),
        }),
        ...createSessionHooks({ currentConfig, extensions, hostLog, home, startupFindings, sessionImportNotes }),
        sessionBlockDirectory: blockedDirectory,
        turnStartRefusal: (sessionId) => {
            const config = currentConfig();
            if (config.model === "") {
                applyConfigDefaults(registry, config);
                return "The home config cannot be used. Repair it or complete provider setup before starting a turn.";
            }
            if (registry.defaultModel === "") applyConfigDefaults(registry, config);
            const entry = registry.agents.get(sessionId);
            const fallback = entry?.setupFallback;
            if (entry !== undefined && fallback !== undefined) {
                const stored = entry.store.modelSettings();
                entry.modelSettings = {
                    ...entry.modelSettings,
                    ...(fallback.provider && stored?.provider === undefined ? { provider: config.provider } : {}),
                    ...(fallback.model && stored === undefined ? {
                        model: config.model,
                        ...(config.reasoning_effort === undefined ? {} : { reasoningEffort: config.reasoning_effort }),
                    } : {}),
                };
                delete entry.setupFallback;
                registry.pushWorkerState(sessionId);
                entry.agent.requestModelSettings();
            }
            return undefined;
        },
        turnsHeld: (): boolean => options.turnsHeld(),
        credentialFingerprint: (provider) => adapterCacheFingerprint(
            currentConfig(),
            credentialFingerprint(authStorage, provider),
            provider,
        ),
        createAdapter,
        modelMiddleware: extensions.modelMiddleware(),
        modelPrices: createModelPriceSource({
            home,
            url: () => currentConfig().model_prices_url,
        }),
        ...(options.sessionWorker === true || options.disableTurnWorker === true || options.createAdapter !== undefined || hasModelRequestHooks
            || (!workerExtensionsEnabled()
                && extensions.modelMiddleware().length > 0)
            ? {}
            : {
                workerAdapterSpec: (context: {
                    readonly provider: string;
                    readonly repoRoot: string;
                    readonly sessionId: string;
                }) => ({
                    module: WORKER_ADAPTER_MODULE,
                    export: isCompiledRelease() ? "runWorkerAdapter" : "createWorkerAdapter",
                    options: createWorkerAdapterOptions(
                        currentConfig(),
                        configPath,
                        context,
                    ),
                }),
            }),
        provider: options.config.provider,
        customProviderIds: () => Object.keys(currentConfig().providers ?? {}),
        model: options.config.model,
        approvalMode: options.config.approval_mode,
        cacheDir: cacheDirectory,
        home,
        ...(options.config.reasoning_effort === undefined
            ? {}
            : { reasoningEffort: options.config.reasoning_effort }),
        get modelFallback() {
            return configuredModelFallback(currentConfig());
        },
        readReviewer: () => configuredReviewer(
            currentConfig(),
            currentReachability(),
        ),
        get subagentModel() {
            return configuredSubagentModel(currentConfig());
        },
        get reviewers() {
            return configuredReviewers(currentConfig(), currentReachability());
        },
        reviewLog,
        get compaction() {
            return configuredCompaction(currentConfig());
        },
        configuredOverrides: () => configuredOverrides(currentConfig()),
        get compactionOverrides() {
            return configuredCompactionOverrides(currentConfig());
        },
        get toolResults() {
            return configuredToolResults(currentConfig());
        },
        get compactionModels() {
            return configuredCompactionModels(
                currentConfig(),
                currentReachability(),
            );
        },
        get permissionModes() {
            return currentConfig().permission_modes;
        },
        get permissionRules() {
            return currentConfig().permission_rules;
        },
        permissionPreferences,
        extensionTools,
        extensionToolsForSession: (sessionId, isActive) =>
            bindArcSessionTools(extensionTools, arcTools, sessionId, isActive),
        projectRequest: async (name, payload, signal) => {
            if (!projectsOn) throw new Error(PROJECTS_OFF_MESSAGE);
            return publishAfterRequest(
                projectChanges,
                name,
                payload,
                () => extensions.handleRequest(PROJECTS_EXTENSION_ID, name, payload, signal),
            );
        },
        onProjectSessionAdded: (projectId, sessionId, title) =>
            projectSessions.publish({ project_id: projectId, session_id: sessionId, title }),
        ...(extensionConfigWatch === undefined
            ? {}
            : { readExtensionConfigDrift: () => extensionConfigWatch.drift() }),
        trustNotices: {
            tools: extensions.installedUnreviewedTools(),
            store: new TrustNoticeStore(defaultTrustNoticePath(home)),
        },
        workerExtensions: () => options.poolHost === true
            ? withoutHostExtensions(workerExtensionConfigs(currentConfig(), pluginSnapshot))
            : withoutArcExtension(workerExtensionConfigs(currentConfig(), pluginSnapshot)),
        registeredAgents: extensions.agents(),
        sessionIdentity,
        reserveSessionIdentity: (sessionId, key) =>
            reserveSessionIdentity(sessionIdentityReservationRoot, sessionId, key),

        get disabledPromptContributions() {
            return currentConfig().disabled_prompt_contributions;
        },
        get promptContributionOrder() {
            return currentConfig().prompt_contribution_order;
        },
        readConfiguredTurnPolicy: () => configuredTurnPolicy(currentConfig()),
        readMcpServerNames: () => configuredMcpServerNames(currentConfig(), pluginSnapshot),
        inboxDelivery: services.inboxDelivery,
        inboxActorForSession: () => options.inboxActorForSession(),
        sessionPathForId: (agentId) =>
            join(sessionDirectory, `${agentId}.jsonl`),
        modelFailureLedger: new ModelFailureLedger(
            modelFailureLedgerPath,
        ),
        ...(eventLogPathForId === undefined ? {} : { eventLogPathForId }),
        ...(options.trashSessionArtifacts === undefined
            ? {}
            : { trashSessionArtifacts: options.trashSessionArtifacts }),
        onSessionsClosed: (members): Promise<void> =>
            indexClosedMembers(registry, members, storedSessionIndex),
    });
    extensionConfigWatch?.start((changes) => registry.publishExtensionConfigChanges(changes));
    const showHub = createSessionShowHub();
    const localExtensionSessions = createExtensionHostServices({
        registry,
        showHub,
        pageServerUrl: options.pageServerUrl,
        feedbackOn: isIncludedExtensionOn(FEEDBACK_EXTENSION_ID, options.config),
    });
    let extensionSessions: ExtensionSessionServices = localExtensionSessions;
    extensions.bindHost({
        ...localExtensionSessions,
        ...(options.arcTool === undefined ? {} : { arcTool: options.arcTool }),
        setSessionTitle: (id, title) => extensionSessions.setSessionTitle(id, title),
        showInSession: (id, target) => extensionSessions.showInSession(id, target),
        sendToSession: (extensionId, id, text, delivery) => extensionSessions.sendToSession(extensionId, id, text, delivery),
        stopSession: (caller, id, reason) => extensionSessions.stopSession(caller, id, reason),
        askSession: (call, signal) => extensionSessions.askSession(call, signal),
        investigate: (call, signal) => extensionSessions.investigate(call, signal),
    });

    let publishStoredSessions: (sessions: ReadonlyMap<string, RegisteredAgentSummary>) => void = () => { };
    const storedSessions = new Promise<ReadonlyMap<string, RegisteredAgentSummary>>((resolve) => {
        publishStoredSessions = resolve;
    });
    const handlers = createSessionHandlers({
        registry, showHub, projectSessions, projectChanges, extensions, extensionLoadFailures, sessionDirectory, blockedDirectory,
        projectsEnabled: projectsOn,
        ...(options.remoteExtensions === undefined ? {} : { remoteExtensions: options.remoteExtensions }),
        modelFailureLedgerPath, storedSessionIndex, storedSessions, eventLogPathForId,
        importRoots: options.importRoots,
        restoringSessions: options.restoringSessions,
        ...(options.shard === undefined ? {} : { shard: options.shard }),
        forgetRestartRecords: options.forgetRestartRecords,
        recentScheduleRuns: options.recentScheduleRuns,
        onWorkChanged: options.onWorkChanged,
        hostLog,
    });
    let parkIdleTimer: ReturnType<typeof setInterval> | undefined;
    let parkIdle = async (): Promise<void> => {
        const closed = await registry.parkExpiredIdle(Date.now(), (id) => handlers.trashSession(id, false));
        await indexClosedMembers(registry, closed, storedSessionIndex);
    };
    let storageStarted = false;
    const stopMaintenance = (): void => {
        extensionConfigWatch?.stop();
        if (parkIdleTimer !== undefined) {
            clearInterval(parkIdleTimer);
            parkIdleTimer = undefined;
        }
    };
    return {
        registry, extensions, pluginWorkerExtensions, handlers, createAdapter, localExtensionSessions,
        startupConfig, currentConfig, inboxDelivery: services.inboxDelivery,
        ...(processObservations === undefined ? {} : { processObservations, observationExecutorId, runningCommands }),
        setExtensionSessions(services) {
            extensionSessions = services;
        },
        setParkIdle(park) {
            parkIdle = park;
        },
        startStorage(storageOptions) {
            if (storageStarted) return;
            storageStarted = true;
            if (storageOptions?.scan === false) publishStoredSessions(storedSessionIndex);
            else void indexStoredSessions(sessionDirectory, storedSessionIndex, hostLog, options.shard).then(publishStoredSessions);
            if (options.sessionWorker !== true) {
                parkIdleTimer = setInterval(() => {
                    void parkIdle().catch(() => { });
                }, 30_000);
            }
        },
        stopMaintenance,
        async clearProviderSelection(provider) {
            for (const entry of registry.agents.values()) {
                if (entry.modelSettings.provider !== provider) continue;
                const settings = { ...entry.modelSettings, selectionCleared: true };
                await entry.store.appendModelSettings(settings, registry.originFor(entry, settings));
                entry.modelSettings = settings;
                registry.pushWorkerState(entry.agent.id);
                registry.announceSessionUpdated(entry);
            }
        },
        async closeAfterStartupFailure() {
            stopMaintenance();
            try {
                await extensions.close();
            } catch {
            } finally {
                await sandbox.dispose();
            }
            await registry.close();
        },
        async close() {
            stopMaintenance();
            // Sessions close first so their session_end hooks still have extensions to reach.
            try {
                await registry.close();
            } finally {
                await extensions.close();
                await sandbox.dispose();
            }
        },
    };
}

const WORKER_ADAPTER_MODULE = isCompiledRelease() ? "vera:worker-adapter" : runtimePath(fileURLToPath(
    new URL("./worker/adapter.ts", import.meta.url),
), "bundle/src/host/worker/adapter.js");
