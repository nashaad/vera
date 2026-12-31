import type { StartResidentHostOptions } from "../runtime.ts";
import { inProcessWorkerSocket, type InProcessWorker, type InProcessWorkerOptions } from "./in-process.ts";
import { ControlReservations } from "./reservations.ts";
import type { HostLog } from "../host-log.ts";
import type { ProcessObservation } from "../../store/process-observations.ts";
import { observationFailureEntry, type ProcessObservationCoordinator } from "../process-observations.ts";
import { receiveCommandReport } from "./running-command-reports.ts";
import { remoteSessionEndpoint } from "./remote-endpoint.ts";
import { serveRoutedMethod } from "./remote-routing.ts";
import { prepareRoutedHost, projectReportCarried } from "./routing.ts";
import { SESSION_WORKER_STARTUP_TIMEOUT_MS, startSessionWorkerSupervisor, WorkerGenerations, type SessionWorkerSupervisor } from "./supervisor.ts";
import { COMMON_METHODS, type WorkerBootstrap, type WorkerStartOptions } from "./worker-control.ts";
import { ControlPeer } from "./control.ts";
import { HostInboxBridge } from "./inbox.ts";
import { ForwardedShutdowns, servePublicRequest } from "./public-forward.ts";
import type { WorkerOwner } from "./roster.ts";
import type { SessionEndpoint } from "./session-endpoint.ts";
import type { WorkerRecoverySession } from "./router.ts";
import { readSessionSnapshot, readSessionTurnState } from "../../store/session-store.ts";
import { recoveryFileStamp, sameRecoveryFile } from "./recovery-file.ts";
import { startWorkerControlServer, type WorkerControlServer } from "./control-server.ts";
import type { createCredentialBroker } from "./credentials.ts";
import { createHostGlobals, type GlobalChange } from "./global-services.ts";
import { applyConfigDefaults } from "./config-defaults.ts";
import { buildExtensionCatalog, serveWorkerExtensionRequest, setCatalogToolDescription } from "./extension-catalog.ts";
import { stopWorkerProcess, type WorkerStopIdentity } from "./stop-worker.ts";
import { checkRecordIdentity, processIsAlive } from "../process-identity.ts";
import type { StopWaitEvent } from "../stop-when-idle.ts";
import type { PendingWorkerRecord, RecoverableWorker, WorkerRecord, WorkerRecordScan } from "./worker-record.ts";
import { occupiedWorkerSockets, socketOccupied, verifiedWorkerHello, type WorkerSocket } from "./worker-sockets.ts";
import { requestHostIdentity } from "../protocol.ts";
import { withAttachedClients } from "../interactive-attachments.ts";
import { recoverPoolCrashedTurns } from "./crash-scan.ts";
import type { CrashSessionPath } from "./worker-crash-scan.ts";
import type { RestartLedger } from "./restart-ledger.ts";
import type { ManagedProcessObservationSettlement, ManagedProcessObservationStart } from "../../tools/process-runtime.ts";
import { isIncludedExtensionOn, PROJECTS_EXTENSION_ID } from "../../extensions/included-state.ts";

export interface ProcessWorkerOptions extends InProcessWorkerOptions {
    readonly hostOptions: StartResidentHostOptions;
    readonly workerCount: number;
    readonly credentials: ReturnType<typeof createCredentialBroker>;
    readonly interruptedScan: boolean;
    readonly restartLedger: RestartLedger;
    readonly recoverableWorkers: readonly RecoverableWorker[];
    readonly stoppedWorkers: readonly WorkerRecord[];
    readonly pendingWorkers: readonly PendingWorkerRecord[];
    readonly unrecordedWorkers: readonly WorkerSocket[];
    readonly settleRecovery?: () => Promise<WorkerRecordScan>;
    readonly onGlobalChangeReady: (notify: (kind: GlobalChange) => void) => void;
}

interface ProcessRecoverySession extends WorkerRecoverySession {
    processWake?: boolean;
}

const LOST_WORKER_CLEANUP_ATTEMPTS = 3;

interface ObservationRecoveryFailure {
    readonly observation?: ProcessObservation;
    readonly error: unknown;
}

interface LostExecutorObservations {
    readonly slot: string;
    readonly executor: string;
    readonly coordinator: Pick<ProcessObservationCoordinator, "interruptExecutor">;
    readonly onDelivered: (ownerId: string) => void;
    readonly log: HostLog;
}

interface WorkerSlot {
    readonly id: WorkerOwner;
    readonly index: number;
    readonly socket: string;
    connected: PromiseWithResolvers<ControlPeer>;
    controlReady: PromiseWithResolvers<void>;
    controlReadyReceived: boolean;
    started: PromiseWithResolvers<void>;
    exited: PromiseWithResolvers<void>;
    readonly endpoint: SessionEndpoint;
    broker: ControlReservations;
    inbox: HostInboxBridge;
    peer?: ControlPeer;
    supervisor?: SessionWorkerSupervisor;
    cleanup?: () => Promise<void>;
    cleanupPending: boolean;
    generation: number;
    catalogRevision: number;
    ready: boolean;
    starting: boolean;
    closed: boolean;
    lastHeartbeat: number;
    lastInbound: number;
    rssBytes?: number;
    eventLoopLagMs?: number;
    failures: number[];
    recoverySessions: readonly ProcessRecoverySession[];
    reason?: string;
    spawnPid?: number;
    spawnIdentity?: WorkerStopIdentity;
    spawnStop?: Promise<void>;
    stopping?: Promise<void>;
    restarting?: Promise<void>;
}

export function processWorkerStartOptions(
    hostOptions: StartResidentHostOptions,
    sessionOptions: Pick<InProcessWorkerOptions["sessionOptions"],
        "config" | "home" | "configPath" | "blockedDirectory" | "modelFailureLedgerPath">,
    pluginWorkerExtensions: InProcessWorkerOptions["host"]["pluginWorkerExtensions"],
): WorkerStartOptions {
    return {
        config: sessionOptions.config,
        pluginWorkerExtensions,
        home: sessionOptions.home,
        configPath: sessionOptions.configPath,
        blockedDirectory: sessionOptions.blockedDirectory,
        modelFailureLedgerPath: sessionOptions.modelFailureLedgerPath,
        ...(hostOptions.sessionDirectory === undefined ? {} : { sessionDirectory: hostOptions.sessionDirectory }),
        ...(hostOptions.projectRoot === undefined ? {} : { repoRoot: hostOptions.projectRoot }),
        ...(hostOptions.permissionPreferencesPath === undefined ? {} : { permissionPreferencesPath: hostOptions.permissionPreferencesPath }),
        ...(hostOptions.eventLogDirectory === undefined ? {} : { eventLogDirectory: hostOptions.eventLogDirectory }),
        ...(hostOptions.importRoots === undefined ? {} : { importRoots: hostOptions.importRoots }),
        ...(hostOptions.inboxPath === undefined ? {} : { inboxPath: hostOptions.inboxPath }),
        ...(hostOptions.inboxUserConfigPath === undefined ? {} : { inboxUserConfigPath: hostOptions.inboxUserConfigPath }),
        ...(hostOptions.schedulePath === undefined ? {} : { schedulePath: hostOptions.schedulePath }),
        ...(hostOptions.arcConfigPath === undefined ? {} : { arcConfigPath: hostOptions.arcConfigPath }),
    };
}

function workerExecutor(id: string, worker: Pick<SessionWorkerSupervisor, "pid" | "startedAt">): string {
    return `worker:${id}:${worker.pid}:${worker.startedAt}`;
}

export function observationInterruptStage(options: LostExecutorObservations): () => Promise<void> {
    let attempt = 0;
    return async () => {
        attempt += 1;
        const failures: ObservationRecoveryFailure[] = [];
        try {
            const result = await options.coordinator.interruptExecutor(options.executor, options.onDelivered, (observation, error) => {
                failures.push({ observation, error });
            });
            if (result.failed === 0) return;
        } catch (error) {
            failures.push({ error });
        }
        if (attempt < LOST_WORKER_CLEANUP_ATTEMPTS) {
            throw new Error(`Process observation recovery failed for ${failures.length} item(s).`);
        }
        for (const failure of failures) {
            options.log({ ...observationFailureEntry(failure.observation, failure.error), slot: options.slot });
        }
    };
}

/** Commands that are still running after the last try stay recorded for the next host start. */
export function lostCommandsStage(stopLostCommands: () => Promise<number>): () => Promise<void> {
    let attempt = 0;
    return async () => {
        attempt += 1;
        const failed = await stopLostCommands();
        if (failed > 0 && attempt < LOST_WORKER_CLEANUP_ATTEMPTS) {
            throw new Error(`Could not stop ${failed} background command(s) of the lost worker.`);
        }
    };
}

export async function retryWorkerRecoveryStage(options: {
    readonly slot: string;
    readonly stage: string;
    readonly action: () => Promise<void>;
    readonly isClosing: () => boolean;
    readonly onFailure: () => void;
    readonly log: (entry: { type: string; slot: string; stage: string; message?: string }) => void;
    readonly sleep?: (delay: number) => Promise<unknown>;
    readonly closingSignal?: AbortSignal;
}): Promise<void> {
    let delay = 250;
    let failed = false;
    options.log({ type: "session_process_recovery_stage", slot: options.slot, stage: options.stage });
    while (!options.isClosing()) {
        try {
            await options.action();
            return;
        } catch (error) {
            options.onFailure();
            if (!failed) {
                failed = true;
                options.log({
                    type: "session_process_recovery_failed", slot: options.slot, stage: options.stage,
                    message: error instanceof Error ? error.message : String(error),
                });
            }
            if (options.closingSignal === undefined) {
                await (options.sleep ?? Bun.sleep)(delay);
            } else if (!options.closingSignal.aborted) {
                const signal = options.closingSignal;
                await new Promise<void>((resolve, reject) => {
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    const finish = () => {
                        signal.removeEventListener("abort", finish);
                        if (timer !== undefined) clearTimeout(timer);
                        resolve();
                    };
                    signal.addEventListener("abort", finish, { once: true });
                    if (options.sleep === undefined) {
                        timer = setTimeout(finish, delay);
                    } else {
                        options.sleep(delay).then(finish, (error) => {
                            signal.removeEventListener("abort", finish);
                            reject(error);
                        });
                    }
                });
            }
            delay = Math.min(delay * 2, 30_000);
        }
    }
    throw new Error("Session process recovery stopped");
}

export function prepareProcessWorker(options: ProcessWorkerOptions, dependencies: {
    readonly startSupervisor?: typeof startSessionWorkerSupervisor;
    readonly startControlServer?: typeof startWorkerControlServer;
    readonly recoverySleep?: (delay: number) => Promise<unknown>;
    readonly processIsAlive?: typeof processIsAlive;
} = {}): InProcessWorker {
    const reservations = options.sessionOptions.restoringSessions ?? new Map();
    const forwardedShutdowns = new ForwardedShutdowns();
    const generations = new WorkerGenerations();
    const changes = new Set<() => void>();
    const knownSessions = new Set<string>();
    let control: WorkerControlServer | undefined;
    let closing = false;
    const closingController = new AbortController();
    let initializing = true;
    let turnsHeld = false;
    let stopWaitVersion = 0;
    let catalogRevision = 0;
    const changedToolDescriptions = new Map<string, {
        readonly extensionId: string;
        readonly name: string;
        readonly description: string;
    }>();
    let stopWaitState: Extract<StopWaitEvent, { type: "wait" | "wait_cleared" }> | undefined;
    const adopting = new Map(options.recoverableWorkers.map((worker) => [worker.record.index, worker]));
    const adoptedIndices = new Set(adopting.keys());
    const stoppedIndices = new Set(options.stoppedWorkers.map((worker) => worker.index));
    const pendingIndices = new Set(options.pendingWorkers.map((worker) => worker.record.index));
    const unknownSockets = new Set(options.unrecordedWorkers.map((worker) => worker.path));
    const unknownIndices = new Set(options.unrecordedWorkers.map((worker) => worker.index));
    let restoring = options.recoverableWorkers.length > 0 || options.stoppedWorkers.length > 0
        || options.pendingWorkers.length > 0 || options.unrecordedWorkers.length > 0;
    let scanning = false;
    let deferredRecovery = false;
    let recoveryFailed = false;
    let recordCrash: ((id: string) => Promise<void>) | undefined;
    const recoveryPending = (): boolean => scanning;
    const reportsPending = (): boolean => restoring && unknownSockets.size === 0;
    const ownershipUncertain = (): boolean => restoring || unknownSockets.size > 0 || deferredRecovery || recoveryFailed;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    let startupDeadline = 0;
    const deadline = options.hostOptions.processWorkerHeartbeatDeadlineMs ?? 10_000;
    if (!Number.isFinite(deadline) || deadline <= 0) throw new Error("Invalid worker heartbeat deadline");
    const hostGraceMs = options.hostOptions.processWorkerHostGraceMs ?? 30_000;
    if (!Number.isFinite(hostGraceMs) || hostGraceMs <= 0) throw new Error("Invalid worker host grace");
    const makeInbox = (index: number, connection: () => Promise<ControlPeer>): HostInboxBridge => new HostInboxBridge(
        options.host.inboxDelivery,
        async (method, args, signal) => await (await connection()).request(`inbox.${method}`, args, signal),
        (id) => routed.router.inboxOwner(id) === `w${index}`,
    );
    const slots: WorkerSlot[] = Array.from({ length: options.workerCount }, (_, index) => {
        const connected = Promise.withResolvers<ControlPeer>();
        const exited = Promise.withResolvers<void>();
        void connected.promise.catch(() => {});
        void exited.promise.catch(() => {});
        let slot!: WorkerSlot;
        slot = {
            id: `w${index}`, index, socket: inProcessWorkerSocket(options.sessionOptions.home, index),
            connected, controlReady: Promise.withResolvers<void>(), controlReadyReceived: false,
            started: Promise.withResolvers<void>(), exited, endpoint: remoteSessionEndpoint(() => slot.connected.promise),
            broker: new ControlReservations(reservations),
            inbox: makeInbox(index, () => slot.connected.promise),
            generation: 0, catalogRevision: 0, ready: false, starting: true, closed: false, cleanupPending: false,
            lastHeartbeat: performance.now(), lastInbound: performance.now(), failures: [], recoverySessions: [],
        };
        return slot;
    });
    const notifyGlobalChange = (kind: GlobalChange): void => {
        if (kind === "config") applyConfigDefaults(options.host.registry, options.sessionOptions.currentConfig());
        for (const slot of slots) void slot.peer?.event("config_changed", kind).catch(() => {});
    };
    options.onGlobalChangeReady(notifyGlobalChange);
    const globals = createHostGlobals({
        host: options.host,
        home: options.sessionOptions.home,
        lease: options.credentials.lease,
        changed: notifyGlobalChange,
        config: options.sessionOptions.currentConfig,
        configPath: options.hostOptions.inboxUserConfigPath ?? options.sessionOptions.configPath,
        forgetRestartRecords: options.sessionOptions.forgetRestartRecords,
    });
    const requestWorker = async <T>(slot: WorkerSlot, method: string, args: readonly unknown[] = []): Promise<T> =>
        await (await slot.connected.promise).request<T>(method, args, AbortSignal.timeout(5_000));
    // A worker receives the bootstrap catalog at its handshake, before it is ready.
    // Replay every change made since then so a startup window cannot miss one.
    const catchUpToolDescriptions = async (slot: WorkerSlot): Promise<void> => {
        while (slot.catalogRevision !== catalogRevision) {
            const revision = catalogRevision;
            const changed = [...changedToolDescriptions.values()];
            for (const tool of changed) {
                await requestWorker(slot, "worker.setToolDescription",
                    [tool.extensionId, tool.name, tool.description]);
            }
            slot.catalogRevision = revision;
        }
    };
    const workerOptions = (slot: WorkerSlot) => ({
        id: slot.id, endpoint: slot.endpoint, socket: slot.socket,
        generation: () => slot.generation, ready: () => slot.ready,
        pid: () => slot.supervisor?.pid ?? slot.spawnPid,
        canShutdown: async () => slot.ready && await requestWorker<boolean>(slot, "worker.canShutdown"),
        canReplace: async () => slot.ready && await requestWorker<boolean>(slot, "worker.canReplace"),
    });
    const first = slots[0]!;
    const routed = prepareRoutedHost({
        host: options.host, worker: first.endpoint, hostSocket: options.hostSocket,
        workerSocket: first.socket, buildId: options.buildId, reservations,
        workerGeneration: () => first.generation,
        workerReady: () => first.ready,
        workerPid: () => first.supervisor?.pid ?? first.spawnPid,
        workerStarting: () => slots.some((slot) => slot.starting),
        recoveryPending,
        reportsPending,
        ownershipUncertain,
        waitForWorkerStart: () => Promise.all(slots.map((slot) => slot.started.promise)).then(() => undefined),
        workerCanShutdown: () => workerOptions(first).canShutdown(),
        workerCanReplace: () => workerOptions(first).canReplace(),
        extraWorkers: slots.slice(1).map(workerOptions),
        keepResidentOwner: true,
        onWorkerChanged: (listener) => { changes.add(listener); return () => { changes.delete(listener); }; },
        projectContextWarning: (message) => options.sessionOptions.hostLog({ type: "project_context_cursor_warning", level: "warn", message }),
        projectsEnabled: isIncludedExtensionOn(PROJECTS_EXTENSION_ID, options.sessionOptions.config),
    });
    const notifyChanges = (): void => { for (const listener of [...changes]) listener(); };
    const recoveryFenced = (slot: WorkerSlot): boolean =>
        slot.reason?.startsWith("recovery_") === true && slot.reason.endsWith("_pending");
    const waitForReplacement = async (slot: WorkerSlot, replacement: Promise<void>): Promise<void> => {
        if (recoveryFenced(slot)) return;
        await new Promise<void>((resolve, reject) => {
            const finish = () => { changes.delete(onChange); resolve(); };
            const onChange = () => { if (recoveryFenced(slot)) finish(); };
            changes.add(onChange);
            replacement.then(finish, (error) => { changes.delete(onChange); reject(error); });
            onChange();
        });
    };
    const publishSnapshot = (): void => {
        const summaries = withAttachedClients(routed.snapshots.list(), routed.attachments.counts());
        const value = { summaries, workIndex: routed.snapshots.workIndex() };
        for (const summary of value.summaries) knownSessions.add(summary.id);
        ControlPeer.broadcastEvent(slots.flatMap((slot) => slot.peer === undefined ? [] : [slot.peer]), "snapshot", value);
    };
    const stopSnapshotChanges = routed.snapshots.onChanged(publishSnapshot);
    const stopCountChanges = routed.attachments.onCountsChanged(publishSnapshot);
    const stopSnapshots = (): void => {
        stopSnapshotChanges();
        stopCountChanges();
    };
    const childOptions = processWorkerStartOptions(
        options.hostOptions,
        options.sessionOptions,
        options.host.pluginWorkerExtensions,
    );
    const bootstrap: WorkerBootstrap = {
        options: childOptions, hostSocket: options.hostSocket, lockPath: options.lockPath,
        buildId: options.buildId, capabilities: options.capabilities,
        extensionCatalog: buildExtensionCatalog(options.host.extensions),
        heartbeatIntervalMs: Math.max(1, Math.min(1_000, Math.floor(deadline / 3))),
        get turnsHeld() { return turnsHeld; },
        hostGraceMs,
    };
    const startSlot = async (slot: WorkerSlot): Promise<void> => {
        const adopted = adopting.get(slot.index);
        adopting.delete(slot.index);
        if (stoppedIndices.has(slot.index) && adopted === undefined) generations.observe(slot.id, 1);
        const generation = adopted?.identity.worker_generation ?? generations.next(slot.id);
        if (adopted !== undefined) generations.observe(slot.id, generation);
        slot.generation = generation;
        slot.lastHeartbeat = performance.now();
        slot.lastInbound = slot.lastHeartbeat;
        try {
            const startupTimeoutMs = initializing && options.interruptedScan
                ? Math.max(1, Math.min(adopted?.unrecorded === true ? 2_000 : SESSION_WORKER_STARTUP_TIMEOUT_MS,
                    startupDeadline - performance.now()))
                : adopted?.unrecorded === true ? 2_000 : undefined;
            slot.catalogRevision = catalogRevision;
            slot.supervisor = await (dependencies.startSupervisor ?? startSessionWorkerSupervisor)({
                home: options.sessionOptions.home, socket: slot.socket, bootstrap,
                control,
                ...(adopted === undefined ? {} : { adopt: adopted }),
                ...(startupTimeoutMs === undefined ? {} : { startupTimeoutMs }),
                index: slot.index, count: slots.length, generation: slot.generation,
                onCleanupReady(cleanup) { slot.cleanup = cleanup; },
                onSpawn(pid, startedAt) {
                    slot.spawnPid = pid;
                    slot.spawnIdentity = { pid, started_at: startedAt ?? new Date().toISOString() };
                    if (closing) {
                        slot.spawnStop = stopWorkerProcess(slot.spawnIdentity);
                        void slot.spawnStop.catch(() => {});
                    }
                },
                onConnected(peer) {
                    peer.setFrameObserver(() => {
                        if (slot.generation === generation && !slot.closed) slot.lastInbound = performance.now();
                    });
                    slot.peer = peer;
                    slot.connected.resolve(peer);
                    void peer.closed.then(() => slotLost(slot, generation, "control_closed"));
                },
                onReady() {
                    slot.controlReadyReceived = true;
                    slot.controlReady.resolve();
                },
                onEvent(event, value) {
                    if (slot.generation !== generation) return;
                    if (event === "heartbeat") {
                        slot.lastHeartbeat = performance.now();
                        if (typeof value === "object" && value !== null) {
                            const metrics = value as Record<string, unknown>;
                            if (typeof metrics.rss_bytes === "number" && Number.isFinite(metrics.rss_bytes) && metrics.rss_bytes >= 0) {
                                slot.rssBytes = metrics.rss_bytes;
                            }
                            if (typeof metrics.event_loop_lag_ms === "number" && Number.isFinite(metrics.event_loop_lag_ms)
                                && metrics.event_loop_lag_ms >= 0) slot.eventLoopLagMs = metrics.event_loop_lag_ms;
                        }
                    }
                    if (event === "roster_delta") notifyChanges();
                },
                async handler(method, args, signal) {
                    const reporter = slot.supervisor === undefined || slot.generation !== generation
                        ? undefined
                        : workerExecutor(slot.id, slot.supervisor);
                    if (receiveCommandReport(method, args[0], reporter, options.host.runningCommands)) return;
                    if (method === "process.observationStart" || method === "process.observationSettled"
                        || method === "process.observationInterrupted") {
                        const observation = args[0];
                        const supervisor = slot.supervisor;
                        const coordinator = options.host.processObservations;
                        if (typeof observation !== "object" || observation === null || !("ownerId" in observation)
                            || typeof observation.ownerId !== "string" || supervisor === undefined || coordinator === undefined) {
                            throw new Error("Invalid process observation request");
                        }
                        const executor = workerExecutor(slot.id, supervisor);
                        if (method === "process.observationStart") {
                            const start = observation as ManagedProcessObservationStart;
                            if (routed.router.inboxOwner(observation.ownerId) !== slot.id
                                && !coordinator.acceptsPreviousStart(executor, start)) {
                                throw new Error("Process observation owner is not assigned to this worker");
                            }
                            coordinator.start(executor, start);
                        } else if (method === "process.observationInterrupted") {
                            await coordinator.interruptObservation(executor, observation as ManagedProcessObservationStart);
                        } else {
                            await coordinator.settle(executor, observation as ManagedProcessObservationSettlement);
                        }
                        return;
                    }
                    if (method === "recovery.owns" && typeof args[0] === "string") {
                        return routed.router.inboxOwner(args[0]) === slot.id;
                    }
                    if (method === "recovery.recordCrash" && typeof args[0] === "string") {
                        if (recordCrash === undefined || routed.router.inboxOwner(args[0]) !== slot.id) {
                            throw new Error("Session crash recovery is unavailable.");
                        }
                        await recordCrash(args[0]);
                        return;
                    }
                    if (method.startsWith("globals.")) return await globals.handle(method, args);
                    if (method.startsWith("extension.")) {
                        return await serveWorkerExtensionRequest(
                            options.host.extensions, method, args, signal,
                            (id) => routed.router.waitForWorkerSession(id, slot.id, signal, async (residentSignal) => {
                                if (slot.peer === undefined || slot.generation !== generation || slot.closed) return undefined;
                                return await slot.peer.request("session.resident", [id], residentSignal);
                            }),
                        );
                    }
                    if (method.startsWith("inbox.")) return await slot.inbox.handle(method.slice(6), args, signal);
                    if (method === "public.request") {
                        if (slot.peer === undefined) throw new Error("Worker control is unavailable");
                        await servePublicRequest(slot.peer, options.hostSocket, args, signal, forwardedShutdowns);
                        return;
                    }
                    if (method === "reservation.acquire") {
                        if (!Array.isArray(args[0]) || !args[0].every((path) => typeof path === "string")) {
                            throw new Error("Invalid session reservation");
                        }
                        return await slot.broker.acquire(args[0] as string[], signal);
                    }
                    if (method === "reservation.release" && typeof args[0] === "string") {
                        slot.broker.release(args[0]);
                        return;
                    }
                    if (method.startsWith("router.")) {
                        if (recoveryPending() && method !== "router.endWorkerOpen" && method !== "router.endBranch") {
                            throw new Error("The session processes are starting.");
                        }
                        return await serveRoutedMethod(routed.router, "router", method.slice(7), args, signal);
                    }
                    if (method.startsWith("attachment.")) {
                        if (method === "attachment.restore") {
                            if (typeof args[0] !== "string" || typeof args[1] !== "string" || typeof args[2] !== "string") {
                                throw new Error("Invalid attachment lease");
                            }
                            return await routed.attachments.restore(args[0], args[1], args[2]);
                        }
                        if (recoveryPending() && method !== "attachment.abandon") throw new Error("The session processes are starting.");
                        return await serveRoutedMethod(routed.attachments, "attachment", method.slice(11), args, signal);
                    }
                    if (method === "project.reportCarried") {
                        const carried = projectReportCarried(args[0]);
                        if (carried === undefined) throw new Error("Invalid project report carried request");
                        await routed.markReportCarried?.(carried);
                        return;
                    }
                    if (method === "host.findWorker" && typeof args[0] === "string") {
                        if (recoveryPending()) throw new Error("The session processes are starting.");
                        const id = args[0];
                        // The worker's word that it holds the session open; find() would queue behind every other open.
                        if (args[1] === true && routed.router.isSettledOn(slot.id, id)) return true;
                        await routed.router.waitForImports();
                        return await routed.reserveAgent(id, async (reserved, path) => {
                            if (!await routed.router.find(slot.id, id, reserved, path)) return false;
                            await routed.snapshots.wait();
                            return true;
                        });
                    }
                    if (method.startsWith("host.") && (COMMON_METHODS as readonly string[]).includes(method.slice(5))) {
                        const name = method.slice(5) as keyof typeof routed.common;
                        const invoke = routed.common[name] as (...values: unknown[]) => unknown;
                        return await invoke(...args);
                    }
                    throw new Error("Unknown host control request");
                },
            });
            slot.spawnIdentity ??= { pid: slot.supervisor.pid, started_at: slot.supervisor.startedAt };
            void slot.supervisor.exited.then(
                () => slotLost(slot, generation, "process_exited"),
                () => slotLost(slot, generation, "process_exited"),
            );
            if (closing || slot.closed) throw new Error("Session worker closed before ready");
            if (generation > 1 && adopted === undefined) {
                const candidates = await Promise.all(slot.recoverySessions.map(async (session) => {
                    const heldWakes = slot.inbox.heldFor(session.id);
                    if ("baseline" in session && heldWakes.length === 0 && session.processWake !== true) {
                        try {
                            const current = await recoveryFileStamp(session.path);
                            if (sameRecoveryFile(session.file ?? null, current) || current === null) return undefined;
                            const snapshot = await readSessionSnapshot(session.path);
                            const last = snapshot.messages.at(-1);
                            const head = last === undefined ? null : snapshot.messageStamps.get(last)?.id ?? null;
                            if (head === session.baseline) return undefined;
                            const state = await readSessionTurnState(session.path);
                            if (!state.turnOpen && !state.needsQueueRecovery) return undefined;
                        } catch (error) {
                            if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
                            throw error;
                        }
                    }
                    return { id: session.id, path: session.path, heldWakes };
                }));
                const sessions = candidates.filter((session) => session !== undefined);
                await slot.supervisor.peer.request("worker.recover", [sessions], AbortSignal.timeout(30_000));
                if (slot.closed) throw new Error("Session worker closed during recovery");
            }
            slot.recoverySessions = [];
            await slot.supervisor.peer.request("worker.setTurnsHeld", [turnsHeld], AbortSignal.timeout(5_000));
            if (slot.closed) throw new Error("Session process closed during recovery");
            while (true) {
                const version = stopWaitVersion;
                const state = stopWaitState;
                if (state !== undefined) await requestWorker(slot, "worker.stopWaitEvent", [state]);
                if (version === stopWaitVersion) break;
            }
            routed.router.observe(slot.id, slot.supervisor.snapshot.residents);
            routed.router.observeStored(slot.id, slot.supervisor.snapshot.summaries);
            for (const summary of slot.supervisor.snapshot.summaries) knownSessions.add(summary.id);
            if (adopted !== undefined) {
                await requestWorker(slot, "worker.restore");
                await requestWorker(slot, "worker.activate");
            }
            if (closing || slot.closed) throw new Error("Session worker closed during activation");
            await catchUpToolDescriptions(slot);
            if (closing || slot.closed) throw new Error("Session worker closed during description update");
            slot.ready = true;
            slot.lastHeartbeat = performance.now();
            slot.lastInbound = slot.lastHeartbeat;
            if (generation > 1 && adopted === undefined) {
                options.sessionOptions.hostLog({
                    type: "session_process_replaced", slot: slot.id, generation, pid: slot.supervisor.pid,
                });
            }
        } catch (error) {
            if (slot.cleanup !== undefined) {
                try { await slot.cleanup(); } catch { slot.cleanupPending = true; }
            }
            slot.closed = true;
            if (!slot.cleanupPending) {
                slot.inbox.close();
                slot.broker.close();
                routed.router.workerExited(slot.id);
                slot.exited.resolve();
            }
            slot.connected.reject(error);
            throw error;
        } finally {
            slot.starting = false;
            slot.controlReady.resolve();
            slot.started.resolve();
        }
    };
    const resetSlot = (slot: WorkerSlot): void => {
        slot.connected = Promise.withResolvers<ControlPeer>();
        slot.controlReady = Promise.withResolvers<void>();
        slot.controlReadyReceived = false;
        slot.started = Promise.withResolvers<void>();
        slot.exited = Promise.withResolvers<void>();
        void slot.connected.promise.catch(() => {});
        void slot.exited.promise.catch(() => {});
        slot.broker = new ControlReservations(reservations);
        slot.inbox = makeInbox(slot.index, () => slot.connected.promise);
        slot.peer = undefined;
        slot.supervisor = undefined;
        slot.cleanup = undefined;
        slot.cleanupPending = false;
        slot.spawnPid = undefined;
        slot.spawnIdentity = undefined;
        slot.spawnStop = undefined;
        slot.rssBytes = undefined;
        slot.eventLoopLagMs = undefined;
        slot.ready = false;
        slot.starting = true;
        slot.closed = false;
    };
    const retrySlotStage = (slot: WorkerSlot, stage: string, action: () => Promise<void>): Promise<void> =>
        retryWorkerRecoveryStage({
            slot: slot.id, stage, action, isClosing: () => closing, closingSignal: closingController.signal,
            onFailure: () => { slot.reason = `recovery_${stage}_pending`; notifyChanges(); },
            log: options.sessionOptions.hostLog,
            ...(dependencies.recoverySleep === undefined ? {} : { sleep: dependencies.recoverySleep }),
        });
    const cleanupSlot = async (slot: WorkerSlot): Promise<void> => {
        await slot.cleanup?.();
    };
    const replaceSlot = async (slot: WorkerSlot, firstReason: string): Promise<void> => {
        const processWakes = slot.recoverySessions.filter((session) => session.processWake === true);
        let reason = firstReason;
        while (!closing) {
            const now = Date.now();
            slot.failures = slot.failures.filter((at) => now - at < 60_000);
            slot.failures.push(now);
            slot.reason = reason;
            if (reason === "worker_socket_busy" || slot.failures.length >= 3) {
                if (reason !== "worker_socket_busy") slot.reason = "crash_loop";
                slot.starting = false;
                notifyChanges();
                return;
            }
            resetSlot(slot);
            notifyChanges();
            try {
                await startSlot(slot);
                notifyChanges();
                for (const session of processWakes) {
                    if (closing || slot.closed) break;
                    try {
                        await routed.router.resume(session.path);
                    } catch (error) {
                        slot.reason = "process_observation_wake_failed: check the host log for affected sessions and reopen them to receive saved outcomes";
                        notifyChanges();
                        options.sessionOptions.hostLog({
                            type: "process_observation_wake_failed", session_id: session.id,
                            message: error instanceof Error ? error.message : String(error),
                        });
                    }
                }
                return;
            } catch (error) {
                reason = error instanceof Error && error.message.includes("worker_socket_busy")
                    ? "worker_socket_busy" : "startup_failed";
                if (slot.cleanupPending) {
                    await retrySlotStage(slot, "cleanup", () => cleanupSlot(slot));
                    slot.cleanupPending = false;
                    slot.inbox.close();
                    slot.broker.close();
                    routed.router.workerExited(slot.id);
                    slot.exited.resolve();
                }
            }
        }
    };
    const wakeObservationOwner = (slot: WorkerSlot, ownerId: string): void => {
        const existing = slot.recoverySessions.find((session) => session.id === ownerId);
        if (existing !== undefined) {
            existing.processWake = true;
            return;
        }
        const path = routed.router.knownPath(ownerId);
        if (path !== undefined) slot.recoverySessions = [...slot.recoverySessions, { id: ownerId, path, processWake: true }];
    };
    const slotLost = (slot: WorkerSlot, generation: number, reason: string): void => {
        if (closing || slot.generation !== generation || slot.closed) return;
        const wasReady = slot.ready;
        const supervisor = slot.supervisor;
        const observed = supervisor?.exitDetails();
        const aliveAtLoss = supervisor === undefined ? null : (dependencies.processIsAlive ?? processIsAlive)(supervisor.pid);
        const heartbeatAgeMs = performance.now() - slot.lastHeartbeat;
        const eventLoopLagMs = slot.eventLoopLagMs ?? null;
        const sessionIds = [...knownSessions].filter((id) => routed.router.inboxOwner(id) === slot.id);
        slot.closed = true;
        slot.ready = false;
        slot.reason = reason;
        slot.inbox.interrupt();
        if (!slot.starting) slot.recoverySessions = routed.router.workerSessions(slot.id, slot.inbox.heldLabels());
        notifyChanges();
        if (slot.starting) return;
        slot.stopping = (async () => {
            await slot.started.promise;
            try {
                await retrySlotStage(slot, "cleanup", () => cleanupSlot(slot));
            } finally {
                if (wasReady) {
                    const details = supervisor?.exitDetails();
                    const sessions = [...new Set([...sessionIds, ...slot.recoverySessions.map((session) => session.id)])].sort();
                    options.sessionOptions.hostLog({
                        type: "session_process_lost", slot: slot.id, generation,
                        pid: supervisor?.pid ?? slot.spawnPid ?? null, reason,
                        exit_code: details?.code ?? null, signal: details?.signal ?? null,
                        exit_code_at_loss: observed?.code ?? null, signal_at_loss: observed?.signal ?? null,
                        alive_at_loss: aliveAtLoss, heartbeat_age_ms: heartbeatAgeMs, event_loop_lag_ms: eventLoopLagMs,
                        stderr_tail: details?.stderr ?? null, sessions,
                        resident_sessions: slot.recoverySessions.map((session) => session.id).sort(),
                    });
                }
            }
            slot.inbox.close();
            slot.broker.close();
            routed.router.workerExited(slot.id);
            const { runningCommands } = options.host;
            if (supervisor !== undefined && runningCommands !== undefined) {
                const executor = workerExecutor(slot.id, supervisor);
                await retrySlotStage(slot, "commands", lostCommandsStage(() => runningCommands.stopLost(executor)));
            }
            if (supervisor !== undefined && options.host.processObservations !== undefined) {
                await retrySlotStage(slot, "observations", observationInterruptStage({
                    slot: slot.id, executor: workerExecutor(slot.id, supervisor),
                    coordinator: options.host.processObservations,
                    onDelivered: (ownerId) => wakeObservationOwner(slot, ownerId),
                    log: options.sessionOptions.hostLog,
                }));
            }
            slot.exited.resolve();
            notifyChanges();
        })();
        void slot.stopping.catch((error: unknown) => slot.exited.reject(error));
        if (!initializing && !unknownSockets.has(slot.socket)) scheduleReplacement(slot, reason);
    };
    const scheduleReplacement = (slot: WorkerSlot, reason: string): void => {
        if (closing) return;
        if (slot.restarting !== undefined) return;
        const restarting = (async () => {
            await slot.stopping;
            if (slot.cleanupPending) {
                await retrySlotStage(slot, "cleanup", () => cleanupSlot(slot));
                slot.cleanupPending = false;
                slot.inbox.close();
                slot.broker.close();
                routed.router.workerExited(slot.id);
                slot.exited.resolve();
            }
            if (!closing) await replaceSlot(slot, reason);
        })();
        slot.restarting = restarting;
        void restarting.then(() => {
            if (slot.restarting !== restarting) return;
            slot.restarting = undefined;
            if (!closing && slot.closed && slot.reason !== "crash_loop" && slot.reason !== "worker_socket_busy") {
                scheduleReplacement(slot, slot.reason ?? reason);
            }
        }, (error: unknown) => {
            if (slot.restarting === restarting) slot.restarting = undefined;
            if (!closing) options.sessionOptions.hostLog({
                type: "session_process_recovery_failed", slot: slot.id, stage: "restart",
                message: error instanceof Error ? error.message : String(error),
            });
            slot.exited.reject(error);
        });
    };
    const unknownTasks = new Map<string, Promise<void>>();
    const watchUnknown = (socket: WorkerSocket): Promise<void> => {
        const existing = unknownTasks.get(socket.path);
        if (existing !== undefined) return existing;
        unknownSockets.add(socket.path);
        const task = (async () => {
            const slot = slots[socket.index];
            if (slot === undefined) {
                while (!closing && await socketOccupied(socket.path)) await Bun.sleep(100);
                if (!closing) unknownSockets.delete(socket.path);
                return;
            }
            slot.starting = false;
            slot.started.resolve();
            while (!closing) {
                const identity = await requestHostIdentity(socket.path);
                if (slot.ready && slot.supervisor !== undefined) {
                    if (identity?.pid === slot.supervisor.pid && identity.started_at === slot.supervisor.startedAt
                        && identity.role === "worker" && identity.worker_index === slot.index
                        && identity.build_id === options.buildId) {
                        unknownSockets.delete(socket.path);
                        return;
                    }
                    await Bun.sleep(100);
                    continue;
                }
                if (identity === undefined && !await socketOccupied(socket.path)) {
                    await slot.stopping;
                    stoppedIndices.add(slot.index);
                    resetSlot(slot);
                    try {
                        await startSlot(slot);
                        unknownSockets.delete(socket.path);
                        notifyChanges();
                        return;
                    } catch {
                        if (closing) return;
                    }
                } else if (identity !== undefined) {
                    const hello = {
                        id: `w${socket.index}`, index: socket.index, count: identity.worker_count ?? 0,
                        pid: identity.pid, started_at: identity.started_at,
                        build_id: identity.build_id ?? "", socket: socket.path,
                    };
                    if (hello.count === slots.length && verifiedWorkerHello({ ...socket, identity }, hello, options.buildId)) {
                        await slot.stopping;
                        resetSlot(slot);
                        const record: WorkerRecord = {
                            id: hello.id, index: hello.index, pid: hello.pid, started_at: hello.started_at,
                            socket_path: hello.socket, control_path: control!.path, build_id: hello.build_id,
                            host_pid: process.pid, count: hello.count,
                        };
                        adopting.set(slot.index, { record, identity, unrecorded: true });
                        try {
                            await startSlot(slot);
                            adoptedIndices.add(slot.index);
                            unknownSockets.delete(socket.path);
                            notifyChanges();
                            return;
                        } catch {
                            if (slot.supervisor !== undefined) await slot.supervisor.close();
                            await slot.stopping;
                            if (closing) return;
                        }
                    }
                }
                await Bun.sleep(100);
            }
        })();
        unknownTasks.set(socket.path, task);
        void task.finally(() => {
            if (unknownTasks.get(socket.path) === task) unknownTasks.delete(socket.path);
        }).catch(() => {});
        return task;
    };
    const accounted = (socket: WorkerSocket): boolean => {
        const slot = slots[socket.index];
        return slot?.ready === true && slot.supervisor !== undefined && socket.identity?.pid === slot.supervisor.pid
            && socket.identity.started_at === slot.supervisor.startedAt && socket.identity.role === "worker"
            && socket.identity.worker_index === slot.index && socket.identity.build_id === options.buildId;
    };
    let recoveryWork: Promise<void> | undefined;
    let interruptedRecoveryPending = false;
    const finishRecovery = async (): Promise<void> => {
        while (!closing) {
            const sockets = await occupiedWorkerSockets(options.sessionOptions.home, slots.length);
            const unknown = sockets.filter((socket) => !accounted(socket));
            if (unknown.length > 0) {
                await Promise.all(unknown.map((socket) => watchUnknown(socket)));
                continue;
            }
            scanning = true;
            try {
                await routed.router.waitForOpenings();
                const rechecked = await occupiedWorkerSockets(options.sessionOptions.home, slots.length);
                if (rechecked.some((socket) => !accounted(socket))) continue;
                const replacements = slots.filter((slot) => slot.ready && stoppedIndices.has(slot.index));
                if (replacements.length !== stoppedIndices.size) throw new Error("A session process could not be replaced");
                if (replacements.length === 0) return;
                const snapshots = await Promise.all(slots.filter((slot) => slot.ready)
                    .map((slot) => requestWorker<import("./session-endpoint.ts").SessionSnapshot>(slot, "session.snapshot")));
                const residents = snapshots.flatMap((snapshot) => snapshot.residents);
                await Promise.all(replacements.map((slot, index) => slot.peer!.request("worker.recoverUnowned",
                    [residents, index, replacements.length], AbortSignal.timeout(30_000))));
                return;
            } finally {
                scanning = false;
            }
        }
    };
    const recoveryFailure = (error: unknown): void => {
        recoveryFailed = true;
        options.hostOptions.startupLog?.({
            type: "session_process_recovery_failed",
            message: error instanceof Error ? error.message : String(error),
        });
    };
    const deferRecovery = (): void => {
        deferredRecovery = true;
        recoveryWork = finishRecovery().then(() => { deferredRecovery = false; }, recoveryFailure);
    };
    return {
        hostHandlers: routed.hostHandlers,
        removeScratchIfUnowned: routed.removeScratchIfUnowned,
        async recoverCrashedTurns(scanOptions) {
            try {
                return await recoverPoolCrashedTurns({
                    ...scanOptions,
                    workers: slots.map((slot) => ({
                        id: slot.id,
                        ready: () => slot.ready && slot.peer !== undefined,
                        discover: (paths, signal) => slot.peer!.request<readonly CrashSessionPath[]>(
                            "worker.discoverCrashSessions", [paths], signal,
                        ),
                        recover: (session, signal) => slot.peer!.request<"done" | "changed">(
                            "worker.recoverCrashSession", [session], signal,
                        ),
                    })),
                    owner: (id) => routed.router.inboxOwner(id),
                    ledger: options.restartLedger,
                    setRecorder: (record) => {
                        if (record !== undefined && recordCrash !== undefined) throw new Error("Crash recovery is already running.");
                        recordCrash = record;
                    },
                    timeoutMs: Math.max(1, startupDeadline - performance.now()),
                });
            } finally {
                if (interruptedRecoveryPending) {
                    interruptedRecoveryPending = false;
                    if (slots.every((slot) => slot.ready)) {
                        if (unknownSockets.size > 0) deferRecovery();
                        else await finishRecovery().catch(recoveryFailure);
                    }
                }
            }
        },
        async start() {
            startupDeadline = performance.now() + SESSION_WORKER_STARTUP_TIMEOUT_MS;
            control = await (dependencies.startControlServer ?? startWorkerControlServer)(options.sessionOptions.home);
            const recovering = restoring;
            const settled = options.pendingWorkers.length === 0 ? Promise.resolve() : (async () => {
                if (options.settleRecovery === undefined) throw new Error("Session process recovery is unavailable");
                const scan = await options.settleRecovery();
                if (scan.count !== undefined && scan.count !== slots.length) throw new Error("Session processes disagree on the pool size");
                for (const worker of scan.recoverable) {
                    if (adoptedIndices.has(worker.record.index)) continue;
                    adopting.set(worker.record.index, worker);
                    adoptedIndices.add(worker.record.index);
                }
                for (const worker of scan.stopped) stoppedIndices.add(worker.index);
            })();
            void settled.catch(() => {});
            for (const socket of options.unrecordedWorkers) void watchUnknown(socket).catch(() => {});
            const results = await Promise.allSettled(slots.map(async (slot) => {
                if (unknownIndices.has(slot.index)) return;
                if (pendingIndices.has(slot.index)) await settled;
                await startSlot(slot);
            }));
            await settled;
            // A fresh pool with no session process up must fail startup before the host publishes,
            // so the startup check can fall back to one process instead of a host that cannot open sessions.
            if (!recovering && !slots.some((slot) => slot.ready) && !slots.some((slot) => slot.cleanupPending)) {
                const failed = results.find((result) => result.status === "rejected");
                throw failed?.reason ?? new Error("No session process started");
            }
            if (recovering && !options.interruptedScan) {
                for (const [index, result] of results.entries()) {
                    if ((adoptedIndices.has(index) || stoppedIndices.has(index)) && result.status === "rejected"
                        && !slots[index]!.cleanupPending) throw result.reason;
                }
            }
            initializing = false;
            for (const [index, slot] of slots.entries()) {
                if (slot.ready || unknownSockets.has(slot.socket)) continue;
                const result = results[index];
                const error = result?.status === "rejected" ? result.reason : undefined;
                const reason = error instanceof Error && error.message.includes("worker_socket_busy")
                    ? "worker_socket_busy" : slot.reason ?? "startup_failed";
                scheduleReplacement(slot, reason);
            }
            heartbeatTimer = setInterval(() => {
                const now = performance.now();
                for (const slot of slots) {
                    if (!slot.ready || now - slot.lastInbound < deadline) continue;
                    const supervisor = slot.supervisor;
                    slotLost(slot, slot.generation, "heartbeat_timeout");
                    try { supervisor?.kill(); } catch {}
                }
            }, Math.max(1, Math.min(250, Math.floor(deadline / 4))));
            heartbeatTimer.unref();
            if (recovering && options.interruptedScan) {
                interruptedRecoveryPending = true;
                restoring = false;
            } else if (recovering && unknownSockets.size > 0) {
                restoring = false;
                deferRecovery();
            } else if (recovering && slots.some((slot) => !slot.ready)) {
                restoring = false;
                deferRecovery();
            } else if (recovering) {
                await finishRecovery();
                restoring = false;
            }
            routed.snapshots.refresh();
            await routed.snapshots.wait();
        },
        workerHealth: () => slots.map((slot) => ({
            id: slot.id, index: slot.index, generation: slot.generation,
            ...(slot.supervisor === undefined || slot.closed ? {} : { pid: slot.supervisor.pid }),
            state: slot.ready ? slot.reason === undefined ? "ready" as const : "replaced" as const
                : slot.starting ? "starting" as const : "unavailable" as const,
            ...(slot.reason === undefined ? {} : { reason: slot.reason }),
            ...(slot.rssBytes === undefined ? {} : { rss_bytes: slot.rssBytes }),
            ...(slot.eventLoopLagMs === undefined ? {} : { event_loop_lag_ms: slot.eventLoopLagMs }),
        })),
        stopPids: () => slots.flatMap((slot) => {
            const identity = slot.spawnIdentity;
            if (identity === undefined || !processIsAlive(identity.pid)) return [];
            return checkRecordIdentity(identity) === "mismatch" ? [] : [identity.pid];
        }),
        stopSupervising() {
            closing = true;
            closingController.abort();
            if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
        },
        stopMaintenance() {
            for (const slot of slots) if (slot.ready) void requestWorker(slot, "worker.stopMaintenance").catch(() => {});
        },
        async setTurnsHeld(held) {
            turnsHeld = held;
            await Promise.all(slots.map(async (slot) => {
                if (slot.closed && slot.restarting !== undefined) await waitForReplacement(slot, slot.restarting);
                if (slot.starting && !slot.closed) await slot.controlReady.promise;
                if (slot.controlReadyReceived && !slot.closed) await requestWorker(slot, "worker.setTurnsHeld", [held]);
            }));
        },
        async publishStopWait(event) {
            if (event.type === "wait" || event.type === "wait_cleared") {
                stopWaitState = event;
                stopWaitVersion += 1;
            }
            await Promise.all(slots.map(async (slot) => {
                if (!slot.controlReadyReceived || slot.closed) return;
                const peer = slot.peer;
                try {
                    await requestWorker(slot, "worker.stopWaitEvent", [event]);
                } catch (error) {
                    if (!slot.closed && slot.peer === peer) throw error;
                }
            }));
        },
        async waitingOn() {
            const workers = await Promise.all(slots.map(async (slot) => {
                while (true) {
                    if (slot.restarting !== undefined) {
                        await waitForReplacement(slot, slot.restarting);
                        if (recoveryFenced(slot)) return [];
                        continue;
                    }
                    const generation = slot.generation;
                    const exited = slot.exited.promise;
                    if (!slot.controlReadyReceived || slot.closed) {
                        if (slot.starting && !slot.closed) {
                            await slot.controlReady.promise;
                            continue;
                        }
                        if (slot.closed) await waitForReplacement(slot, exited);
                        if (recoveryFenced(slot)) return [];
                        if (slot.restarting !== undefined || slot.generation !== generation) continue;
                        return [];
                    }
                    try {
                        const targets = await slot.endpoint.stopWaitTargets();
                        if (slot.generation !== generation || slot.closed || slot.restarting !== undefined) continue;
                        return targets;
                    } catch (error) {
                        if (slot.generation !== generation) continue;
                        if (!slot.closed) throw error;
                        await waitForReplacement(slot, exited);
                        if (recoveryFenced(slot)) return [];
                        if (slot.restarting !== undefined || slot.generation !== generation) continue;
                        return [];
                    }
                }
            }));
            return [...options.host.registry.stopWaitTargets(), ...workers.flat()];
        },
        async hasSession(id) {
            return (await Promise.all(slots.map(async (slot) => {
                if (slot.ready) {
                    try { return await requestWorker<boolean>(slot, "worker.hasSession", [id]); }
                    catch { if (!slot.closed) return true; }
                }
                if (!slot.closed) return true;
                try { await slot.exited.promise; return false; }
                catch { return true; }
            }))).some(Boolean);
        },
        appendFolderGrants: (id: string, folders: readonly string[]) =>
            routed.router.appendFolderGrants(id, folders),
        revokeFolderGrant: (id: string, folder: string) => routed.router.revokeFolderGrant(id, folder),
        isResident: (id) => routed.router.isResident(id),
        cutSession: (id, reason, stopCause) => routed.router.cut(id, reason, stopCause),
        offerWrapUp: (id, text, transcript) => routed.router.offerWrapUp(id, text, transcript),
        interruptWrapUp: (id, text, transcript, deadlineAt) => routed.router.interruptWrapUp(id, text, transcript, deadlineAt),
        async clearProviderSelection(provider) {
            await Promise.all(slots.filter((slot) => slot.ready)
                .map((slot) => requestWorker<void>(slot, "worker.clearProviderSelection", [provider])));
        },
        notifyModelCatalogChanged() {
            for (const slot of slots) if (slot.ready) void requestWorker(slot, "worker.catalogChanged").catch(() => {});
        },
        notifyToolDescriptionChanged(extensionId, name, description) {
            if (!setCatalogToolDescription(bootstrap.extensionCatalog, extensionId, name, description)) return;
            changedToolDescriptions.set(`${extensionId}\0${name}`, { extensionId, name, description });
            catalogRevision += 1;
            for (const slot of slots) {
                if (slot.ready) {
                    void requestWorker(slot, "worker.setToolDescription", [extensionId, name, description]).catch(() => {});
                }
            }
        },
        async notifyPageServerChanged(url) {
            await Promise.all(slots.filter((slot) => slot.ready)
                .map((slot) => requestWorker(slot, "worker.pageServerChanged", [url])));
        },
        flushStores: () => routed.router.flush(),
        async knowsSession(id) {
            while (true) {
                const owner = routed.router.inboxOwner(id);
                if (owner === "host") return (await options.host.handlers.listAgents()).some((session) => session.id === id);
                const slot = slots.find((candidate) => candidate.id === owner);
                if (slot === undefined) return false;
                if (slot.starting && slot.generation > 1) return knownSessions.has(id) || routed.router.knownPath(id) !== undefined;
                if (slot.starting) await slot.started.promise;
                if (routed.router.inboxOwner(id) !== owner) continue;
                if (!slot.ready) return knownSessions.has(id) || routed.router.knownPath(id) !== undefined;
                try {
                    const sessions = await slot.endpoint.list();
                    for (const session of sessions) knownSessions.add(session.id);
                    return sessions.some((session) => session.id === id) || knownSessions.has(id);
                } catch (error) {
                    if (slot.closed) return knownSessions.has(id) || routed.router.knownPath(id) !== undefined;
                    throw error;
                }
            }
        },
        waitForForwardedShutdowns: () => forwardedShutdowns.wait(),
        async close() {
            closing = true;
            closingController.abort();
            if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
            for (const slot of slots) {
                slot.ready = false;
                if (slot.starting && slot.supervisor === undefined && slot.spawnIdentity !== undefined) {
                    slot.spawnStop ??= stopWorkerProcess(slot.spawnIdentity);
                    void slot.spawnStop.catch(() => {});
                }
            }
            stopSnapshots();
            routed.close();
            await Promise.allSettled([...unknownTasks.values()]);
            await recoveryWork;
            const results = await Promise.allSettled(slots.map(async (slot) => {
                await slot.spawnStop?.catch(() => {});
                if (slot.supervisor === undefined && slot.starting) await slot.started.promise;
                await slot.stopping?.catch(() => {});
                await slot.restarting?.catch(() => {});
                if (slot.cleanup !== undefined) await slot.cleanup();
                else slot.connected.reject(new Error("Session worker was not started"));
                slot.inbox.close();
                slot.broker.close();
            }));
            await control?.close();
            const failure = results.find((result) => result.status === "rejected");
            if (failure?.status === "rejected") throw failure.reason;
        },
    };
}
