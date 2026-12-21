import { dirname, join } from "node:path";
import { readSessionHeader } from "../../store/session-store.ts";

import { defaultHostSocketPath } from "../lockfile.ts";
import { windowsPipeName } from "../windows-pipe.ts";
import type { HostIdentity } from "../protocol.ts";
import type { StopCause } from "../../model/types.ts";
import { startWorkerServer, type HostListener, type StartHostServerOptions } from "../server.ts";
import { startSessionHost, type SessionHost, type StartedSessionHost, type StartSessionHostOptions } from "../session-host.ts";
import { sessionEndpoint } from "../session-host/endpoint.ts";
import type { StopWaitEvent, StopWaitTarget } from "../stop-when-idle.ts";
import type { GuardedScratchDetach } from "../scratch-retention.ts";
import { prepareRoutedHost } from "./routing.ts";
import { isIncludedExtensionOn, PROJECTS_EXTENSION_ID } from "../../extensions/included-state.ts";
import { ForwardedShutdowns, forwardLocalRequest } from "./public-forward.ts";
import { HostInboxBridge, WorkerInboxBridge } from "./inbox.ts";

export function inProcessWorkerSocket(home: string, index = 0, platform: NodeJS.Platform = process.platform): string {
    if (!Number.isSafeInteger(index) || index < 0) throw new Error("Invalid session worker index");
    if (platform === "win32") return windowsPipeName(home, `w${index}`);
    const path = join(dirname(defaultHostSocketPath(home)), `w${index}.sock`);
    if (Buffer.byteLength(path, "utf8") >= 104) {
        throw new Error(`Worker socket path exceeds the 103-byte limit: ${path}`);
    }
    return path;
}

export interface InProcessWorkerOptions {
    readonly host: SessionHost;
    readonly sessionOptions: StartSessionHostOptions;
    readonly hostSocket: string;
    readonly workerSocket: string;
    readonly lockPath: string;
    readonly buildId: string;
    readonly capabilities: readonly string[];
}

export function workerSessionOptions(
    options: StartSessionHostOptions,
    host: Pick<StartedSessionHost, "startupConfig" | "currentConfig">,
): StartSessionHostOptions {
    return { ...options, config: host.startupConfig, currentConfig: host.currentConfig };
}

export function inProcessExtensionBootstrap(
    host: Pick<SessionHost, "extensions" | "pluginWorkerExtensions">,
): Pick<StartSessionHostOptions, "pluginWorkerExtensions" | "availableExtensionIds"> {
    return {
        pluginWorkerExtensions: host.pluginWorkerExtensions,
        availableExtensionIds: host.extensions.extensionIds(),
    };
}

export interface InProcessWorker {
    readonly hostHandlers: Partial<StartHostServerOptions>;
    workerHealth?(): readonly WorkerHealth[];
    stopPids?(): readonly number[];
    start(identity: Pick<HostIdentity, "pid" | "started_at">): Promise<void>;
    stopMaintenance(): void;
    // Ends worker replacement; the host calls it before anything else closes.
    stopSupervising?(): void;
    setTurnsHeld?(held: boolean): Promise<void>;
    publishStopWait?(event: StopWaitEvent): Promise<void>;
    waitingOn(): Promise<readonly StopWaitTarget[]>;
    hasSession(id: string): boolean | Promise<boolean>;
    appendFolderGrants(id: string, folders: readonly string[]): Promise<void>;
    revokeFolderGrant(id: string, folder: string): Promise<number>;
    isResident?(id: string): boolean;
    removeScratchIfUnowned?(id: string, detach: GuardedScratchDetach): Promise<boolean>;
    recoverCrashedTurns?(options: PoolCrashScanOptions): Promise<PoolCrashScanResult>;
    cutSession(id: string, reason: string, stopCause?: StopCause): Promise<boolean>;
    offerWrapUp(id: string, text: string, transcript: string): Promise<boolean>;
    interruptWrapUp(id: string, text: string, transcript: string, deadlineAt: number): Promise<boolean>;
    clearProviderSelection(provider: string): Promise<void>;
    notifyModelCatalogChanged(): void;
    notifyToolDescriptionChanged(extensionId: string, name: string, description: string): void;
    notifyPageServerChanged(url: string | undefined): Promise<void>;
    flushStores(): Promise<void>;
    knowsSession(id: string): Promise<boolean>;
    waitForForwardedShutdowns(): Promise<void>;
    close(): Promise<void>;
}

export interface PoolCrashScanOptions {
    readonly lockPath: string;
    readonly sessionDirectory: string;
    readonly recordPath: string;
}

export interface PoolCrashScanResult {
    readonly recorded: readonly string[];
    readonly failures: readonly string[];
}

export interface WorkerHealth {
    readonly id: string;
    readonly index: number;
    readonly generation: number;
    readonly pid?: number;
    readonly state: "starting" | "ready" | "replaced" | "unavailable";
    readonly reason?: string;
    readonly rss_bytes?: number;
    readonly event_loop_lag_ms?: number;
}

export async function prepareInProcessWorker(options: InProcessWorkerOptions): Promise<InProcessWorker> {
    const restoringSessions = options.sessionOptions.restoringSessions ?? new Map();
    const forwardedShutdowns = new ForwardedShutdowns();
    const observations = options.host.processObservations;
    const executor = options.host.observationExecutorId;
    if (observations === undefined || executor === undefined) throw new Error("Process observation host is unavailable");
    const worker = await startSessionHost({
        ...options.sessionOptions,
        restoringSessions,
        sessionWorker: true,
        ...inProcessExtensionBootstrap(options.host),
        processObservations: {
            async onObservationStarted(start) { observations.start(`${executor}:w0`, start); },
            async onObservationSettled(settlement) { await observations.settle(`${executor}:w0`, settlement); },
            async onObservationInterrupted(start) { await observations.interruptObservation(`${executor}:w0`, start); },
            onProcessStarted(pid, startedAt, sessionId, processId) {
                options.host.runningCommands?.started({ processId, executorId: `${executor}:w0`, sessionId, pid, startedAt });
            },
            onProcessSettled(_pid, _sessionId, processId) {
                options.host.runningCommands?.settled(`${executor}:w0`, processId);
            },
        },
    });
    worker.startStorage();
    const workerEndpoint = sessionEndpoint(worker);
    let workerReady = false;
    let workerStarting = true;
    const started = Promise.withResolvers<void>();
    const finishStarting = (): void => { workerStarting = false; started.resolve(); };
    const routed = prepareRoutedHost({
        host: options.host, worker: workerEndpoint, hostSocket: options.hostSocket,
        workerSocket: options.workerSocket, buildId: options.buildId, reservations: restoringSessions,
        workerGeneration: () => 1,
        workerReady: () => workerReady,
        workerStarting: () => workerStarting,
        waitForWorkerStart: () => started.promise,
        workerCanShutdown: () => worker.handlers.canShutdown(),
        workerCanReplace: () => worker.handlers.canReplace(),
        onWorkerChanged: (listener) => worker.handlers.onRosterChanged(listener),
        projectContextWarning: (message) => options.sessionOptions.hostLog({ type: "project_context_cursor_warning", level: "warn", message }),
        projectsEnabled: isIncludedExtensionOn(PROJECTS_EXTENSION_ID, options.sessionOptions.config),
    });
    const { router } = routed;
    const hostInbox: HostInboxBridge = new HostInboxBridge(options.host.inboxDelivery, (method, args, signal): Promise<unknown> =>
        workerInbox.handle(method, args, signal ?? new AbortController().signal), (id) => router.inboxOwner(id) === "w0");
    const workerInbox: WorkerInboxBridge = new WorkerInboxBridge((method, args, signal): Promise<unknown> =>
        hostInbox.handle(method, args, signal));
    worker.inboxDelivery.setSessionBridge(workerInbox);
    worker.setExtensionSessions(router);
    worker.registry.peerSessions = router;
    worker.registry.subagentSessions = router;
    worker.registry.subagentAdmission = router;
    worker.registry.markProjectReportCarried = routed.markReportCarried;
    const opening = new Set<string>();
    worker.registry.openGuard = {
        async beginCreate(id, path, parentId) {
            if (opening.has(id)) throw new Error(`Resident agent ${id} is starting`);
            if (parentId === undefined) return;
            await router.beginWorkerCreate("w0", id, path, parentId);
            opening.add(id);
        },
        async beginResume(path) {
            const { id } = await readSessionHeader(path);
            if (opening.has(id)) throw new Error(`Resident agent ${id} is starting`);
            return id;
        },
        end(id) {
            if (opening.delete(id)) router.endWorkerOpen(id);
        },
    };
    worker.setParkIdle(async () => {});
    worker.inboxDelivery.setExternalPump((seq) => router.pumpInbox("w0", seq));
    worker.handlers.setImportedSourceHash((summary) => router.importedSourceHash(summary));
    let server: HostListener | undefined;
    return {
        hostHandlers: routed.hostHandlers,
        removeScratchIfUnowned: routed.removeScratchIfUnowned,
        async start(identity) {
            workerStarting = true;
            try {
                server = await startWorkerServer({
                    ...worker.handlers,
                    ...routed.common,
                    socketPath: options.workerSocket,
                    home: options.sessionOptions.home,
                    lockPath: options.lockPath,
                    buildId: options.buildId,
                    capabilities: options.capabilities,
                    pid: identity.pid,
                    startedAt: identity.started_at,
                    forwardHostRequest: (request, send, signal) =>
                        forwardedShutdowns.forward(request, () => forwardLocalRequest(options.hostSocket, request, send, signal)),
                    findAgent: async (id) => await routed.reserveAgent(id, async (reserved) => {
                        if (!await router.find("w0", id, reserved)) return undefined;
                        await routed.snapshots.wait();
                        return worker.registry.find(id);
                    }),
                    branchAgent: routed.branch("w0", worker),
                    routeRequest: routed.route("w0"),
                    canShutdown: () => false,
                    canReplace: () => false,
                }, { id: "w0", index: 0, count: 1, generation: 1 });
                workerReady = true;
            } finally {
                finishStarting();
            }
        },
        stopMaintenance: () => worker.stopMaintenance(),
        waitingOn: () => router.stopWaitTargets(),
        hasSession: (id) => worker.registry.agents.has(id)
            || worker.registry.startingIds.has(id) || worker.registry.trashingIds.has(id),
        appendFolderGrants: (id, folders) => router.appendFolderGrants(id, folders),
        revokeFolderGrant: (id, folder) => router.revokeFolderGrant(id, folder),
        isResident: (id) => router.isResident(id),
        cutSession: (id, reason, stopCause) => router.cut(id, reason, stopCause),
        offerWrapUp: (id, text, transcript) => router.offerWrapUp(id, text, transcript),
        interruptWrapUp: (id, text, transcript, deadlineAt) => router.interruptWrapUp(id, text, transcript, deadlineAt),
        clearProviderSelection: (provider) => worker.clearProviderSelection(provider),
        notifyModelCatalogChanged: () => worker.registry.notifyModelCatalogChanged(),
        notifyToolDescriptionChanged: (extensionId, name, description) => {
            worker.extensions.setToolDescription(extensionId, name, description);
        },
        notifyPageServerChanged: async () => {},
        flushStores: () => router.flush(),
        async knowsSession(id) {
            if (workerStarting) await started.promise;
            if (!workerReady) return false;
            const owner = router.inboxOwner(id);
            const sessions = owner === "host" ? await options.host.handlers.listAgents() : await worker.handlers.listAgents();
            return sessions.some((session) => session.id === id);
        },
        waitForForwardedShutdowns: () => forwardedShutdowns.wait(),
        async close() {
            workerReady = false;
            finishStarting();
            routed.close();
            worker.setExtensionSessions(worker.localExtensionSessions);
            worker.registry.peerSessions = undefined;
            worker.registry.subagentSessions = undefined;
            worker.registry.subagentAdmission = undefined;
            worker.registry.markProjectReportCarried = undefined;
            worker.registry.openGuard = undefined;
            worker.inboxDelivery.setExternalPump(undefined);
            worker.handlers.setImportedSourceHash(undefined);
            try { await server?.close(); }
            finally {
                try { await worker.close(); }
                finally {
                    await workerInbox.drain();
                    hostInbox.close();
                }
            }
        },
    };
}
