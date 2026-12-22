import { PROJECTS_EXTENSION_ID, PROJECTS_OFF_MESSAGE } from "../../extensions/included-state.ts";
import { isCatalogRefreshRefusal } from "../catalog-refresh-refusal.ts";
import { sessionScratchDir, sessionScratchPath } from "../../session-scratch.ts";
import { backgroundCommands as readBackgroundCommands } from "../background-commands.ts";
import { titlesFromSessionIndex } from "../session-titles.ts";
import { workspaceFromSessionIndex, type IndexedSessionWorkspace } from "../session-workspaces.ts";
import { WorkRowBranchCache } from "../work-row-branch.ts";
import type { HostLog } from "../host-log.ts";
import type { SessionEndReason } from "../../sdk/hooks.ts";
import { basename } from "node:path";
import { belongsToSessionShard, type SessionShard } from "../shard.ts";
import { orderByExtension, type WorkerExtensionServices } from "../pool/extension-catalog.ts";
import { chatFolderPath } from "../../store/chat-folder.ts";
import { writeSessionArchived } from "../../store/session-metadata.ts";

import type { ExtensionRegistry } from "../../extensions/registry.ts";
import type { EmittedScheduleRun } from "../../scheduler/types.ts";
import {
    ImportableSessionScanner,
    importRootsFrom,
    type ImportRoots,
} from "../../session-import/discover.ts";
import {
    NO_SEARCH_RESULTS,
    searchSessionShard,
    searchSessions,
    type SessionSearchQuery,
    type SessionSearchShard,
} from "../../store/session-search.ts";
import {
    type AgentRegistry,
    renameStoredSession,
    type RenameSessionOutcome,
    type RegisteredAgentSummary,
} from "../agent-registry.ts";
import type { MoveSessionInput, MoveSessionOutcome } from "../agent-registry/move.ts";
import { sessionSummary } from "../agent-registry/roster-summary.ts";
import type { ClosedMember } from "../agent-registry/support.ts";
import type { ExtensionLoadFailure } from "../protocol.ts";
import type { ResidentAgent } from "../resident-agent.ts";
import { createSessionBlockService, type SessionBlockService } from "../session-block-service.ts";
import {
    importSessionFile,
    markImportedSessions,
    type SessionImportOutcome,
} from "../session-import-service.ts";
import { buildWorkIndex, type WorkAgentFacts, type WorkIndexSnapshot, type WorkScheduleFacts } from "../work-index.ts";

import type { CloseAgentOutcome, StartHostServerOptions } from "../server.ts";
import type { SessionShowHub } from "../session-show.ts";
import { publishAfterRequest, type ProjectChangeHub } from "../project-changes.ts";
import type { ProjectSessionHub } from "../project-sessions.ts";
import {
    commandSessionPath,
    enrichSessionsWithFacts,
    findOrRestoreAgent, indexClosedMembers,
    indexStoredSession,
    mergeStoredAndResidentAgents,
    resumeOrFind,
    resumeReserved,
    storedSessionExists, storedSessionPath,
    withSessionReservation,
    type RestoringSessions,
} from "./storage.ts";

export interface SessionHandlers extends Required<Pick<StartHostServerOptions,
    "findAgent"
    | "findResidentAgent"
    | "readAgentTree"
    | "readBackgroundCommandCount"
    | "handleExtensionRequest"
    | "readModelSettings"
    | "refreshCatalog"
    | "updateOverrides"
    | "readExtensionLoadFailures"
    | "readNewSessionAgents"
    | "readFolderCustomizations"
    | "readToolSettings"
    | "listAgents"
    | "readSessionTitles"
    | "readSessionWorkspace"
    | "readWorkRows"
    | "backgroundCommands"
    | "readSessionFacts"
    | "listBackgroundAgents"
    | "readWorkIndex"
    | "searchSessions"
    | "onRosterChanged"
    | "createAgent"
    | "resumeAgent"
    | "branchAgent"
    | "discardBranch"
    | "commitBranch"
    | "syncAgentContext"
    | "trashSession"
    | "closeAgent"
    | "blockSession"
    | "unblockSession"
    | "renameSession"
    | "setSessionArchived"
    | "moveSession"
    | "importSession"
    | "listImportableSessions"
    | "readExtensionState"
    | "listExtensionCommands"
    | "runExtensionCommand"
    | "canShutdown"
    | "canReplace"
    | "onAgentStartFailure"
    | "subscribeSessionShow"
    | "subscribeProjectSessions"
    | "subscribeProjectChanges"
    | "scratchDirectory"
>> {
    readonly createAgent: (...args: Parameters<NonNullable<StartHostServerOptions["createAgent"]>>) => Promise<ResidentAgent>;
    readonly importSession: (path: string, sessionId?: string) => Promise<SessionImportOutcome>;
    readonly resumeAgent: (sessionPath: string, ownershipTransfer?: boolean) => Promise<ResidentAgent>;
    readonly resumeAgentReserved: (sessionPath: string, ownershipTransfer?: boolean) => Promise<ResidentAgent>;
    readonly findAgentReserved: (agentId: string) => Promise<ResidentAgent | undefined>;
    readonly storedSessionPath: (agentId: string) => Promise<string | undefined>;
    readonly indexedWorkspace: (agentId: string) => Promise<IndexedSessionWorkspace | null>;
    readonly renameSessionReserved: (agentId: string, name: string | null) => Promise<RenameSessionOutcome>;
    readonly setSessionArchivedReserved: (agentId: string, archived: boolean) => Promise<"updated" | "not_found" | "failed">;
    readonly moveSessionReserved: (agentId: string, request: MoveSessionInput) => Promise<MoveSessionOutcome>;
    readonly trashSessionReserved: (agentId: string, force?: boolean) => Promise<"trashed" | "busy" | "not_found" | "failed">;
    readonly releaseAgent: (id: string) => Promise<CloseAgentOutcome>;
    readonly searchShard: (query: SessionSearchQuery, includePaths?: readonly string[], excludePaths?: readonly string[]) => Promise<SessionSearchShard>;
    readonly workSchedules: (agents: readonly WorkAgentFacts[]) => readonly WorkScheduleFacts[];
    readonly setImportedSourceHash: (reader: ((summary: RegisteredAgentSummary) => Promise<string | undefined>) | undefined) => void;
    readonly blockParts: SessionBlockService;
    readonly recordTrashOutcome: (rootId: string, closed: readonly ClosedMember[], trashed: boolean) => Promise<void>;
    readonly recordClosedMembers: (closed: readonly ClosedMember[]) => Promise<void>;
    readonly rememberStored: (summary: RegisteredAgentSummary) => void;
    readonly forgetStored: (id: string) => void;
}

interface SessionHandlerOptions {
    readonly registry: AgentRegistry;
    readonly showHub: SessionShowHub;
    readonly projectSessions: ProjectSessionHub;
    readonly projectChanges: ProjectChangeHub;
    readonly extensions: ExtensionRegistry;
    /** Projects requests are refused with the off message unless this is true. */
    readonly projectsEnabled?: boolean;
    readonly remoteExtensions?: WorkerExtensionServices;
    readonly extensionLoadFailures: readonly ExtensionLoadFailure[];
    readonly sessionDirectory: string;
    readonly restoringSessions?: RestoringSessions;
    readonly shard?: SessionShard;
    readonly blockedDirectory: string;
    readonly modelFailureLedgerPath: string;
    readonly storedSessionIndex: Map<string, RegisteredAgentSummary>;
    readonly storedSessions: Promise<ReadonlyMap<string, RegisteredAgentSummary>>;
    readonly importRoots?: ImportRoots;
    readonly eventLogPathForId?: (agentId: string, cwd: string) => string;
    readonly forgetRestartRecords: (sessionId: string) => void | Promise<void>;
    readonly recentScheduleRuns: () => readonly EmittedScheduleRun[];
    readonly onWorkChanged: (listener: () => void) => () => void;
    readonly hostLog: HostLog;
}

export function createSessionHandlers(options: SessionHandlerOptions): SessionHandlers {
    const { registry, extensions, extensionLoadFailures, sessionDirectory, blockedDirectory,
        modelFailureLedgerPath, storedSessionIndex, storedSessions, eventLogPathForId,
        forgetRestartRecords, recentScheduleRuns, onWorkChanged, hostLog } = options;
    const restoringSessions = options.restoringSessions ?? new Map();
    const branchCache = new WorkRowBranchCache();
    const resumeSession = (sessionPath: string, ownershipTransfer = false) =>
        resumeOrFind(registry, sessionPath, restoringSessions, ownershipTransfer);
    const resumeSessionReserved = (sessionPath: string, ownershipTransfer = false) =>
        resumeReserved(registry, sessionPath, ownershipTransfer);
    const findSession = (agentId: string, resume: (path: string) => Promise<ResidentAgent>) =>
        findOrRestoreAgent(registry, agentId, sessionDirectory, storedSessions, resume);
    const importableSessions = new ImportableSessionScanner(options.importRoots ?? importRootsFrom(process.env));
    const sessionBlocks = createSessionBlockService({ registry, sessionDirectory, blockedDirectory });
    let workIndexThisTurn: WorkIndexSnapshot | undefined;
    // Imports run one at a time so two requests for one file cannot both write.
    let importQueue: Promise<void> = Promise.resolve();
    let importedSourceHash: ((summary: RegisteredAgentSummary) => Promise<string | undefined>) | undefined;
    const withTarget = async <T>(id: string, run: () => Promise<T>): Promise<T> => {
        const path = registry.agents.get(id)?.store.path
            ?? await storedSessionPath(id, sessionDirectory, await storedSessions);
        if (path === undefined) return await run();
        let entered = false;
        try {
            return await withSessionReservation(path, restoringSessions, async () => {
                entered = true;
                return await run();
            });
        } catch (error) {
            if (!entered && (error as NodeJS.ErrnoException).code === "ENOENT") return await run();
            throw error;
        }
    };
    registry.storedPeers = {
        list: async () => (await storedSessions).values(),
        async withTarget(id, run) {
            await storedSessions;
            const initial = storedSessionIndex.get(id);
            if (initial === undefined) {
                return await run(undefined, async () => { throw new Error("Session is not indexed"); });
            }
            return await withSessionReservation(initial.session_path, restoringSessions, async (path) => {
                const current = storedSessionIndex.get(id);
                const summary = current?.session_path === initial.session_path ? current : undefined;
                return await run(summary, () => resumeSessionReserved(path));
            });
        },
    };
    const trashSessionReserved = async (targetId: string, force?: boolean): Promise<"trashed" | "busy" | "not_found" | "failed"> => {
        const resident = await registry.trashSession(targetId, force === true ? { force: true } : {});
        if (resident === "trashed") {
            storedSessionIndex.delete(targetId);
            const forgotten = forgetRestartRecords(targetId);
            if (forgotten !== undefined) await forgotten;
        }
        if (resident !== "not_found") return resident;
        const stored = await registry.trashStoredSession(targetId, async () => {
            const sessionPath = await storedSessionPath(targetId, sessionDirectory, await storedSessions);
            if (sessionPath === undefined) return undefined;
            const workspace = storedSessionIndex.get(targetId)?.workspace;
            return {
                sessionPath,
                attachmentsPath: `${sessionPath}.attachments`,
                filesPath: chatFolderPath(sessionPath),
                scratchPath: sessionScratchPath(targetId, registry.options.home),
                ...(eventLogPathForId === undefined || workspace === undefined
                    ? {} : { eventLogPath: eventLogPathForId(targetId, workspace) }),
            };
        });
        if (stored === "trashed") {
            storedSessionIndex.delete(targetId);
            const forgotten = forgetRestartRecords(targetId);
            if (forgotten !== undefined) await forgotten;
        }
        return stored;
    };
    const renameSessionReserved = async (targetId: string, name: string | null): Promise<RenameSessionOutcome> => {
        const resident = await registry.renameSession(targetId, name);
        if (resident.status !== "not_found") return resident;
        const sessionPath = await storedSessionPath(targetId, sessionDirectory, await storedSessions);
        if (sessionPath === undefined) return { status: "not_found" };
        const renamed = await renameStoredSession(sessionPath, name);
        if (renamed.status === "renamed") await indexStoredSession(sessionPath, storedSessionIndex);
        return renamed;
    };
    const setSessionArchivedReserved = async (targetId: string, archived: boolean): Promise<"updated" | "not_found" | "failed"> => {
        try {
            const entry = registry.agents.get(targetId);
            if (entry !== undefined) {
                await entry.store.setArchived(archived);
                registry.notifyRosterChanged();
                return "updated";
            }
            const sessionPath = await storedSessionPath(targetId, sessionDirectory, await storedSessions);
            if (sessionPath === undefined) return "not_found";
            const summary = storedSessionIndex.get(targetId);
            if (summary === undefined || summary.session_path !== sessionPath) return "not_found";
            await writeSessionArchived(sessionPath, archived);
            storedSessionIndex.set(targetId, { ...summary, archived });
            registry.notifyRosterChanged();
            return "updated";
        } catch {
            return "failed";
        }
    };
    const moveSessionReserved = async (targetId: string, request: MoveSessionInput): Promise<MoveSessionOutcome> => {
        const resident = await registry.moveSession(targetId, request, sessionDirectory);
        if (resident.status !== "not_found") return resident;
        const locate = async (): Promise<string | undefined> =>
            storedSessionPath(targetId, sessionDirectory, await storedSessions);
        const stored = await registry.moveStoredSession(targetId, request, sessionDirectory, locate);
        if (stored.status === "moved") {
            const sessionPath = await locate();
            if (sessionPath !== undefined) await indexStoredSession(sessionPath, storedSessionIndex);
        }
        return stored;
    };
    const closeSession = async (targetId: string, reason?: SessionEndReason, transfer = false): Promise<CloseAgentOutcome> => {
        const outcome = transfer
            ? await registry.releaseAgentTree(targetId)
            : await registry.closeAgentTree(targetId, reason);
        if (outcome.status === "busy") return { status: "busy" } as const;
        if (outcome.status === "closed" && outcome.sessionRetained) {
            await indexClosedMembers(registry, outcome.closed, storedSessionIndex);
        }
        if (outcome.status === "closed") {
            return { status: "closed", sessionRetained: outcome.sessionRetained } as const;
        }
        return await storedSessionExists(targetId, sessionDirectory, storedSessionIndex)
            ? { status: "closed", sessionRetained: true } as const
            : { status: "not_found" } as const;
    };
    return {
        scratchDirectory: (id) => sessionScratchDir(id, registry.options.home),
        subscribeSessionShow: options.showHub.subscribe,
        subscribeProjectSessions: options.projectSessions.subscribe,
        subscribeProjectChanges: options.projectChanges.subscribe,
        blockParts: sessionBlocks,
        rememberStored(summary) {
            if (!storedSessionIndex.has(summary.id)) storedSessionIndex.set(summary.id, summary);
        },
        forgetStored(id) {
            storedSessionIndex.delete(id);
        },
        async recordClosedMembers(closed) {
            await indexClosedMembers(registry, closed, storedSessionIndex);
            registry.notifyRosterChanged();
        },
        async recordTrashOutcome(rootId, closed, trashed) {
            await indexClosedMembers(registry, trashed ? closed.filter((member) => member.id !== rootId) : closed, storedSessionIndex).catch(() => {});
            if (trashed) {
                storedSessionIndex.delete(rootId);
                const forgotten = forgetRestartRecords(rootId);
                if (forgotten !== undefined) await forgotten;
            }
            registry.notifyRosterChanged();
        },
        findAgent: (agentId) => findSession(agentId, resumeSession),
        findResidentAgent: (agentId) => registry.find(agentId),
        findAgentReserved: (agentId) => findSession(agentId, resumeSessionReserved),
        storedSessionPath: async (agentId) =>
            storedSessionPath(agentId, sessionDirectory, await storedSessions),
        readAgentTree: (agentId) => registry.ownedTreeIds(agentId),
        readBackgroundCommandCount: (agentId) => registry.backgroundCommandCount(agentId),
        handleExtensionRequest: (extensionId, name, payload, signal) => {
            if (extensionId === PROJECTS_EXTENSION_ID && options.projectsEnabled !== true) {
                return Promise.reject(new Error(PROJECTS_OFF_MESSAGE));
            }
            if (extensionId !== PROJECTS_EXTENSION_ID) {
                return extensions.handleRequest(extensionId, name, payload, signal);
            }
            return publishAfterRequest(
                options.projectChanges,
                name,
                payload,
                () => extensions.handleRequest(extensionId, name, payload, signal),
            );
        },
        readModelSettings: (workspace, sessionId) =>
            registry.readHostModelSettingsForSession(workspace, sessionId),
        refreshCatalog: async (provider, workspace) => {
            const refreshed = await registry.refreshHostCatalog(provider);
            if (refreshed === undefined || isCatalogRefreshRefusal(refreshed)) return refreshed;
            return registry.readHostModelSettings(workspace);
        },
        updateOverrides: (patch, workspace, sessionId) =>
            registry.updateHostOverrides(patch, workspace, sessionId),
        readExtensionLoadFailures: () => extensionLoadFailures,
        readNewSessionAgents: (workspace) =>
            registry.listNewSessionAgents(workspace),
        readFolderCustomizations: (workspace) =>
            registry.listFolderCustomizations(workspace),
        readToolSettings: () => registry.readToolSettings(),
        readSessionTitles: (ids) => titlesFromSessionIndex(ids, registry, storedSessionIndex, storedSessions),
        indexedWorkspace: (id) => workspaceFromSessionIndex(id, registry, storedSessionIndex, storedSessions),
        readSessionWorkspace: async (id) => (await workspaceFromSessionIndex(id, registry, storedSessionIndex, storedSessions))?.workspace ?? null,
        listAgents: async () => mergeStoredAndResidentAgents(
            await storedSessions,
            registry.list(),
        ),
        backgroundCommands: (request) => readBackgroundCommands(registry, request),
        async readWorkRows(ids) {
            await storedSessions;
            const rows: Record<string, import("../protocol.ts").WorkRowFacts> = Object.create(null);
            await Promise.all(ids.slice(0, 100).map(async (id) => {
                const entry = registry.agents.get(id);
                const stored = storedSessionIndex.get(id);
                if (entry === undefined && stored === undefined) return;
                const summary = entry === undefined ? stored : sessionSummary(entry);
                if (summary === undefined) return;
                const branch = await branchCache.read(summary.workspace);
                const updatedAt = summary.updated_at === undefined ? Number.NaN : Date.parse(summary.updated_at);
                const name = summary.title ?? summary.name;
                rows[id] = {
                    ...entry?.agent.workRowFacts,
                    ...(name === undefined ? {} : { name }),
                    workspace: summary.workspace,
                    ...(summary.status === undefined ? {} : { status: workRowStatus(summary.status) }),
                    ...(Number.isFinite(updatedAt) ? { updated_at: updatedAt } : {}),
                    live: summary.live === true,
                    chat: summary.chat === true,
                    ...(branch === undefined ? {} : { branch }),
                };
            }));
            return rows;
        },
        readSessionFacts: (sessions, include) =>
            enrichSessionsWithFacts(
                sessions,
                include,
                modelFailureLedgerPath,
                registry.availableModels,
            ),
        listBackgroundAgents: () => registry.list(),
        readWorkIndex: () => {
            if (workIndexThisTurn !== undefined) {
                return workIndexThisTurn;
            }
            const agents = registry.workFacts();
            workIndexThisTurn = buildWorkIndex(
                agents,
                registry.scheduleWorkFacts(recentScheduleRuns(), agents),
            );
            queueMicrotask(() => {
                workIndexThisTurn = undefined;
            });
            return workIndexThisTurn;
        },
        workSchedules: (agents) => registry.scheduleWorkFacts(recentScheduleRuns(), agents),
        searchSessions: async (query) => {
            if (query.session_id === undefined) {
                return searchSessions(sessionDirectory, query);
            }
            const resident = registry.list().find(
                (session) => session.id === query.session_id,
            );
            const stored = resident === undefined
                ? (await storedSessions).get(query.session_id)
                : undefined;
            const sessionPath = resident?.session_path ?? stored?.session_path;
            return sessionPath === undefined
                ? NO_SEARCH_RESULTS
                : searchSessions(sessionDirectory, query, { sessionPath });
        },
        searchShard: (query, includePaths, excludePaths) => searchSessionShard(sessionDirectory, query, {
            ...(includePaths === undefined ? {} : { includePaths }),
            ...(excludePaths === undefined ? {} : { excludePaths }),
            ...(options.shard === undefined ? {} : { includeUnindexedPath: (path: string) => {
                const name = basename(path);
                return name.endsWith(".jsonl") && belongsToSessionShard(name.slice(0, -6), options.shard!);
            } }),
        }),
        onRosterChanged: (listener) => {
            const stopRoster = registry.onRosterChanged(listener);
            const stopWork = onWorkChanged(listener);
            return (): void => {
                stopRoster();
                stopWork();
            };
        },
        createAgent: (createOptions) => registry.create(createOptions),
        resumeAgent: resumeSession,
        resumeAgentReserved: resumeSessionReserved,
        branchAgent: (options) => registry.branch(options),
        discardBranch: async (agentId) => {
            await registry.trashSession(agentId);
        },
        commitBranch: (agentId) => registry.commitBranch(agentId),
        syncAgentContext: (agentId) => registry.syncBranchContext(agentId),
        trashSession: (targetId, force) => withTarget(targetId, () => trashSessionReserved(targetId, force)),
        trashSessionReserved,
        closeAgent: (targetId, reason) => closeSession(targetId, reason),
        releaseAgent: (targetId) => closeSession(targetId, undefined, true),
        blockSession: (request) => sessionBlocks.block(request),
        unblockSession: (request) => sessionBlocks.unblock(request),
        renameSession: (targetId, name) => withTarget(targetId, () => renameSessionReserved(targetId, name)),
        renameSessionReserved,
        setSessionArchived: (targetId, archived) => withTarget(targetId, () => setSessionArchivedReserved(targetId, archived)),
        setSessionArchivedReserved,
        moveSession: (targetId, request) => withTarget(targetId, () => moveSessionReserved(targetId, request)),
        moveSessionReserved,
        importSession: (path, sessionId) => {
            const run = importQueue.then(async () => {
                await storedSessions;
                const outcome = await importSessionFile(path, {
                    sessionDirectory,
                    indexed: storedSessionIndex.values(),
                    ...(sessionId === undefined ? {} : { createSessionId: () => sessionId }),
                    ...(importedSourceHash === undefined ? {} : { importedSourceHash }),
                });
                if (outcome.status === "imported" && !outcome.existing) {
                    await indexStoredSession(
                        outcome.sessionPath,
                        storedSessionIndex,
                    );
                }
                return outcome;
            });
            importQueue = run.then(() => undefined, () => undefined);
            return run;
        },
        setImportedSourceHash: (reader) => { importedSourceHash = reader; },
        listImportableSessions: async (workspace) => {
            const listed = await importableSessions.list(workspace);
            await storedSessions;
            return markImportedSessions(listed, storedSessionIndex.values());
        },
        readExtensionState: (sessionId) => extensions.sessionState(sessionId),
        listExtensionCommands: () => options.remoteExtensions === undefined ? extensions.commands()
            : orderByExtension(options.remoteExtensions.catalog.extensionOrder,
                [...extensions.commands(), ...options.remoteExtensions.catalog.commandCatalog], (command) => command.source),
        runExtensionCommand: (
            name,
            argumentsText,
            workspace,
            signal,
            sessionId,
        ) => {
            const path = sessionId === undefined ? undefined
                : commandSessionPath(registry, sessionId, sessionDirectory, storedSessionIndex);
            if (options.remoteExtensions?.catalog.commandCatalog.some((command) => command.name === name)) {
                return options.remoteExtensions.invokeCommand(name, argumentsText, workspace, signal, sessionId, path);
            }
            return extensions.invokeCommand(name, argumentsText, workspace, signal, sessionId, path);
        },
        canShutdown: () => registry.idleForShutdown(),
        canReplace: () => registry.idleForReplacement(),
        onAgentStartFailure: (operation, error) => hostLog({
            type: "agent_start_failed",
            operation,
            ...hostErrorFields(error),
        }),
    };
}

function workRowStatus(status: RegisteredAgentSummary["status"]): import("../protocol.ts").WorkRowStatus {
    return status === "idle" || status === "working" || status === "waiting" || status === "completed"
        ? status
        : "other";
}

function hostErrorFields(error: unknown): Record<string, unknown> {
    const code = (error as NodeJS.ErrnoException)?.code;
    return {
        error_name: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : String(error),
        ...(typeof code === "string" ? { code } : {}),
    };
}

