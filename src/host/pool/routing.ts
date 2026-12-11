import { UserFacingError } from "../../user-facing-error.ts";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import type { HostRequest } from "../protocol.ts";
import type { StartHostServerOptions } from "../server.ts";
import type { SessionHost } from "../session-host.ts";
import { sessionEndpoint } from "../session-host/endpoint.ts";
import { withSessionReservation, withSessionReservations, type RestoringSessions } from "../session-host/storage.ts";
import { InteractiveAttachmentCoordinator } from "../attachment-coordinator.ts";
import { HostRouter, SessionTransferReservationsChanged, type RouterWorker } from "./router.ts";
import type { SessionEndpoint } from "./session-endpoint.ts";
import type { SessionOwner } from "./roster.ts";
import { RoutedSnapshots } from "./snapshots.ts";
import { titlesFromSortedSummaries } from "../session-titles.ts";
import { workspaceFromSessionWorkers } from "../session-workspaces.ts";
import type { GuardedScratchDetach } from "../scratch-retention.ts";
import { veraRuntimeDirectoryIn } from "../../profile-paths.ts";
import { ProjectContextCursorStore } from "../../store/project-context-cursors.ts";
import type { ProjectReportCarried } from "../agent-registry/project-thread-wake.ts";
import { ProjectContextFeeder } from "./project-context.ts";
import { ProjectMembershipReader } from "./project-membership.ts";

export interface RoutedHostOptions {
    readonly host: SessionHost;
    readonly worker: SessionEndpoint;
    readonly hostSocket: string;
    readonly workerSocket: string;
    readonly buildId: string;
    readonly workerGeneration: () => number;
    readonly reservations: RestoringSessions;
    readonly workerReady: () => boolean;
    readonly workerPid?: () => number | undefined;
    readonly workerStarting: () => boolean;
    readonly recoveryPending?: () => boolean;
    readonly reportsPending?: () => boolean;
    readonly ownershipUncertain?: () => boolean;
    readonly waitForWorkerStart: () => Promise<void>;
    readonly workerCanShutdown: () => boolean | Promise<boolean>;
    readonly workerCanReplace: () => boolean | Promise<boolean>;
    readonly onWorkerChanged: (listener: () => void) => () => void;
    readonly extraWorkers?: readonly (RouterWorker & {
        readonly canShutdown: () => boolean | Promise<boolean>;
        readonly canReplace: () => boolean | Promise<boolean>;
    })[];
    readonly keepResidentOwner?: boolean;
    readonly projectContextWarning?: (message: string) => void;
    /** Whether the projects extension loads at host start; the context feeder runs only then. */
    readonly projectsEnabled: boolean;
}

export function prepareRoutedHost(options: RoutedHostOptions) {
    const hostEndpoint = sessionEndpoint(options.host);
    const workerEndpoint = options.worker;
    const workers: readonly RouterWorker[] = [{
        id: "w0", endpoint: workerEndpoint, socket: options.workerSocket,
        generation: options.workerGeneration, ready: options.workerReady,
        ...(options.workerPid === undefined ? {} : { pid: options.workerPid }),
    }, ...options.extraWorkers ?? []];
    const readyWorkers = (): readonly RouterWorker[] => workers.filter((worker) => worker.ready());
    const router = new HostRouter({
        host: hostEndpoint, worker: workerEndpoint, hostSocket: options.hostSocket,
        workerSocket: options.workerSocket, buildId: options.buildId,
        workerGeneration: options.workerGeneration,
        workerReady: options.workerReady,
        extraWorkers: options.extraWorkers,
        keepResidentOwner: options.keepResidentOwner,
        ownershipUncertain: options.ownershipUncertain,
        sessionPathForId: options.host.registry.options.sessionPathForId,
        storedSessionPath: (id) => options.host.handlers.storedSessionPath(id),
        reserveDelivery: (id, run) => reserveAgent(id, () => run()),
    });
    const attachments = new InteractiveAttachmentCoordinator(
        () => router.attachmentTree(), (id) => router.close(id, "detached"),
    );
    options.host.setExtensionSessions(router);
    options.host.registry.peerSessions = router;
    options.host.registry.subagentSessions = router;
    options.host.registry.subagentAdmission = router;
    options.host.setParkIdle(() => router.parkIdle());
    options.host.registry.openGuard = {
        beginCreate: (id, path, parentId) => router.beginHostCreate(id, path, parentId),
        beginResume: (path) => router.beginHostResume(path),
        end: (id) => router.endHostOpen(id),
    };
    options.host.handlers.setImportedSourceHash((summary) => router.importedSourceHash(summary));
    const snapshots = new RoutedSnapshots(hostEndpoint, workers, () => router.snapshotRevision(), (owner, snapshot, revision) => {
        router.observe(owner, snapshot.residents, revision);
        router.observeStored(owner, snapshot.summaries);
    });
    const stopHostTracking = options.host.handlers.onRosterChanged(() => snapshots.refresh());
    const stopWorkerTracking = options.onWorkerChanged(() => snapshots.refresh());
    snapshots.refresh();
    const projectHome = options.host.registry.options.home;
    const projectCursors = projectHome === undefined || !options.projectsEnabled ? undefined : new ProjectContextCursorStore(
        join(veraRuntimeDirectoryIn(projectHome), "project-context"),
        options.projectContextWarning,
    );
    // The only writer: worker registries ask the host to run this against its cursor store.
    const markReportCarried = projectCursors === undefined
        ? undefined
        : async (carried: ProjectReportCarried): Promise<void> => {
            await projectCursors.markReportCarried(
                carried.coordinatorId, carried.projectId, carried.threadId, carried.reportedAt, carried.addedAt,
            );
        };
    if (markReportCarried !== undefined) options.host.registry.markProjectReportCarried = markReportCarried;
    const projectContext = projectCursors === undefined ? undefined : new ProjectContextFeeder({
        list: () => snapshots.list(),
        onChanged: (listener) => snapshots.onChanged(listener),
        membership: new ProjectMembershipReader((name, payload) => options.host.handlers.handleExtensionRequest(
            "vera.projects", name, payload, AbortSignal.timeout(5_000),
        )),
        transport: router,
        cursors: projectCursors,
    });
    projectContext?.start();

    const route = (from: SessionOwner) => (request: HostRequest): Promise<string | undefined> => {
        const target = sessionTarget(request);
        if (readyWorkers().length === 0 && from === "host") return Promise.resolve(undefined);
        return target === undefined ? Promise.resolve(undefined) : router.socketFor(from, target);
    };
    async function reserveAgent<T>(id: string, run: (reserved: boolean, path?: string) => Promise<T>): Promise<T> {
        let path = options.keepResidentOwner === true ? router.knownPath(id) : undefined;
        if (options.keepResidentOwner === true && path === undefined) path = await options.host.handlers.storedSessionPath(id);
        if (options.keepResidentOwner !== true) {
            const local = await hostEndpoint.resident(id);
            const residents = await Promise.all(readyWorkers().map((worker) => worker.endpoint.resident(id)));
            const rows = await Promise.all(readyWorkers().map((worker) => worker.endpoint.list()));
            path = local?.sessionPath ?? await options.host.handlers.storedSessionPath(id)
                ?? residents.find((resident) => resident !== undefined)?.sessionPath
                ?? rows.flat().find((row) => row.id === id)?.session_path;
        }
        if (path === undefined) return await run(false);
        let entered = false;
        try {
            return await withSessionReservation(path, options.reservations, async (canonicalPath) => {
                entered = true;
                return await run(true, canonicalPath);
            });
        } catch (error) {
            if (!entered && (error as NodeJS.ErrnoException).code === "ENOENT") return await run(false);
            throw error;
        }
    }
    async function requireWorker(waitForStart = true): Promise<void> {
        if (waitForStart && readyWorkers().length === 0 && options.workerStarting()) await options.waitForWorkerStart();
        if (readyWorkers().length === 0) throw new UserFacingError("The session process is unavailable.");
    }
    const resumeSession = async (path: string) => {
        if (options.recoveryPending?.() === true) throw new UserFacingError("The session processes are starting.");
        const name = basename(path);
        const id = name.endsWith(".jsonl") ? name.slice(0, -6) : undefined;
        if (options.ownershipUncertain?.() === true && (id === undefined || !router.isResident(id))) {
            throw new UserFacingError("The session process is unavailable.");
        }
        await requireWorker(false);
        await router.waitForImports();
        while (true) {
            const inspected = await router.inspectForResume(path);
            router.assertResumeAvailable(inspected.id, inspected.parentId);
            const tree = await hostEndpoint.tree(inspected.id);
            const members = await Promise.all(tree.map((id) => hostEndpoint.resident(id)));
            const paths = [inspected.sessionPath, ...members.flatMap((member) =>
                member === undefined ? [] : [member.sessionPath]
            )];
            try {
                return await withSessionReservations(paths, options.reservations, async (canonicalPaths) => {
                    return await router.resume(inspected.sessionPath, new Set(canonicalPaths));
                });
            } catch (error) {
                if (error instanceof SessionTransferReservationsChanged) continue;
                throw error;
            }
        }
    };
    const common = {
        locateAgent: async (id: string) => {
            const cached = router.cachedLocation(id);
            if (cached !== undefined) return cached;
            if (options.recoveryPending?.() === true || options.reportsPending?.() === true) {
                return { type: "agent_location_failed" as const, reason: "starting" as const, message: "The session processes are starting." };
            }
            if (options.ownershipUncertain?.() === true) {
                return { type: "agent_location_failed" as const, reason: "worker_unavailable" as const, message: "The session process is unavailable." };
            }
            const locating = (async () => {
                await router.waitForImports();
                if (readyWorkers().length === 0) {
                    if (await hostEndpoint.resident(id) !== undefined) {
                        return {
                            type: "agent_location" as const, socket_path: options.hostSocket,
                            worker_id: "host", worker_generation: 1, build_id: options.buildId,
                        };
                    }
                    return options.workerStarting()
                        ? { type: "agent_location_failed" as const, reason: "starting" as const, message: "The session processes are starting." }
                        : { type: "agent_location_failed" as const, reason: "worker_unavailable" as const, message: "The session process is unavailable." };
                }
                return await reserveAgent(id, (reserved, path) => router.locate(id, reserved, path));
            })();
            if (options.keepResidentOwner !== true) return await locating;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                return await Promise.race([
                    locating,
                    new Promise<Awaited<ReturnType<HostRouter["locate"]>>>((resolve) => {
                        timer = setTimeout(() => resolve({
                            type: "agent_location_failed", reason: "worker_unavailable",
                            message: "The session process is unavailable.",
                        }), 250);
                    }),
                ]);
            } finally {
                if (timer !== undefined) clearTimeout(timer);
            }
        },
        createAgent: async (request: Parameters<HostRouter["create"]>[0]) => {
            if (options.recoveryPending?.() === true) throw new UserFacingError("The session processes are starting.");
            await requireWorker();
            await router.waitForImports();
            return await router.create(request);
        },
        resumeAgent: resumeSession,
        listAgents: () => options.keepResidentOwner === true
            ? snapshots.refreshAndList()
            : router.list(),
        backgroundCommands: (request: import("../background-commands.ts").BackgroundCommandRequest) => router.backgroundCommands(request),
        readWorkRows: (ids: readonly string[]) => {
            if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
                throw new Error("Invalid work rows request");
            }
            return router.workRows(ids.slice(0, 100));
        },
        listAgentsWithAvailability: () => options.keepResidentOwner === true
            ? snapshots.refreshAndListWithAvailability()
            : router.listWithAvailability(),
        onRosterChanged: (listener: () => void) => snapshots.onChanged(listener),
        listBackgroundAgents: () => snapshots.list(),
        readWorkIndex: () => snapshots.workIndex(),
        attachmentCoordinator: attachments,
        renameSession: (id: string, name: string | null) => reserveAgent(id, (reserved) => router.rename(id, name, reserved)),
        setSessionArchived: (id: string, archived: boolean) => reserveAgent(id, (reserved) => router.setArchived(id, archived, reserved)),
        moveSession: (id: string, request: Parameters<HostRouter["move"]>[1]) => reserveAgent(id, (reserved) => router.move(id, request, reserved)),
        trashSession: (id: string, force?: boolean) => reserveAgent(id, async (reserved) => {
            const outcome = await router.trash(id, reserved, force);
            if (outcome === "trashed") await projectContext?.removeCursor(id);
            return outcome;
        }),
        closeAgent: (id: string, reason?: Parameters<HostRouter["close"]>[1]) => router.close(id, reason),
        blockSession: (request: Parameters<HostRouter["block"]>[0]) => router.block(request),
        unblockSession: (request: Parameters<HostRouter["unblock"]>[0]) => router.unblock(request),
        syncAgentContext: (id: string) => router.sync(id),
        readSessionFacts: (sessions: Parameters<HostRouter["facts"]>[0], include: Parameters<HostRouter["facts"]>[1]) =>
            router.facts(sessions, include),
        searchSessions: (query: Parameters<HostRouter["search"]>[0]) => router.search(query),
        importSession: (path: string) => router.importSession(path),
        listImportableSessions: (workspace: string | undefined) => router.listImportableSessions(workspace),
    };
    const branch = (owner: SessionOwner, host: SessionHost): NonNullable<StartHostServerOptions["branchAgent"]> =>
        async (request) => {
            if (options.recoveryPending?.() === true) throw new UserFacingError("The session processes are starting.");
            if (!await router.beginBranch(owner, request.sourceId)) return undefined;
            const id = request.id ?? randomUUID();
            let opened = false;
            try {
                if (owner !== "host") {
                    const path = request.sessionPath ?? (request.ephemeral === true ? undefined : host.registry.options.sessionPathForId?.(id));
                    await router.beginWorkerCreate(owner, id, path);
                    opened = true;
                }
                return await host.handlers.branchAgent({ ...request, id });
            } finally {
                if (opened) router.endWorkerOpen(id);
                router.endBranch(request.sourceId);
            }
        };
    const hostHandlers: Partial<StartHostServerOptions> = {
        ...common,
        readSessionTitles: async (ids) => {
            await snapshots.wait();
            return titlesFromSortedSummaries(ids, snapshots.list());
        },
        readSessionWorkspace: (id) => workspaceFromSessionWorkers(id, hostEndpoint, workers),
        readWorkersReady: () => readyWorkers().length,
        ...(options.keepResidentOwner === true ? {
            readUnavailableWorkers: () => workers.filter((worker) => !worker.ready()).map((worker) => worker.id),
        } : {}),
        readyLocation: async (id) => {
            const location = await common.locateAgent(id);
            if (location.type === "agent_location_failed") throw new Error(location.message);
            return location;
        },
        findAgent: async (id) => {
            await router.waitForImports();
            if (readyWorkers().length === 0) {
                if (await hostEndpoint.resident(id) !== undefined) return options.host.registry.find(id);
                await requireWorker();
            }
            return await reserveAgent(id, async (reserved) => {
                if (!await router.find("host", id, reserved)) return undefined;
                await snapshots.wait();
                return options.host.registry.find(id);
            });
        },
        branchAgent: branch("host", options.host),
        routeRequest: route("host"),
        canShutdown: async () => options.host.handlers.canShutdown() && await options.workerCanShutdown()
            && (await Promise.all((options.extraWorkers ?? []).map((worker) => worker.canShutdown()))).every(Boolean),
        canReplace: async () => options.host.handlers.canReplace() && await options.workerCanReplace()
            && (await Promise.all((options.extraWorkers ?? []).map((worker) => worker.canReplace()))).every(Boolean),
    };
    return {
        router,
        removeScratchIfUnowned: (id: string, detach: GuardedScratchDetach) => router.removeScratchIfUnowned(id, detach),
        attachments, common, branch, route, reserveAgent, snapshots, hostHandlers, markReportCarried,
        close() {
            projectContext?.close();
            options.host.setExtensionSessions(options.host.localExtensionSessions);
            options.host.registry.peerSessions = undefined;
            options.host.registry.subagentSessions = undefined;
            options.host.registry.subagentAdmission = undefined;
            options.host.registry.openGuard = undefined;
            options.host.registry.markProjectReportCarried = undefined;
            options.host.handlers.setImportedSourceHash(undefined);
            stopHostTracking();
            stopWorkerTracking();
        },
    };
}

export function sessionTarget(request: HostRequest): string | undefined {
    switch (request.type) {
        case "attach":
        case "get_context_report": return request.agent_id;
        case "branch_agent": return request.source_agent_id;
        default: return undefined;
    }
}

// Decodes the worker's report-carried control request; a shape it cannot read is refused.
// The ids become cursor-file keys, so __proto__ is refused as well as anything outside the pattern.
const REPORT_ID = /^[A-Za-z0-9._-]{1,256}$/;
const REPORT_TIME_LIMIT_MS = 24 * 60 * 60 * 1000;

export function projectReportCarried(value: unknown): ProjectReportCarried | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const input = value as Record<string, unknown>;
    const id = (candidate: unknown): candidate is string =>
        typeof candidate === "string" && candidate !== "__proto__" && REPORT_ID.test(candidate);
    const latest = Date.now() + REPORT_TIME_LIMIT_MS;
    const stamp = (candidate: unknown): candidate is number =>
        typeof candidate === "number" && Number.isFinite(candidate)
        && candidate > 0 && candidate <= latest;
    if (!id(input.projectId) || !id(input.coordinatorId) || !id(input.threadId)
        || !stamp(input.reportedAt)
        || (input.addedAt !== undefined && !stamp(input.addedAt))) {
        return undefined;
    }
    return {
        projectId: input.projectId,
        coordinatorId: input.coordinatorId,
        threadId: input.threadId,
        reportedAt: input.reportedAt,
        ...(input.addedAt === undefined ? {} : { addedAt: input.addedAt }),
    };
}
