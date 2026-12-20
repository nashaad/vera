import type { CreateRegisteredAgentOptions, RegisteredAgentSummary, RenameSessionOutcome } from "../agent-registry.ts";
import type { MoveSessionInput, MoveSessionOutcome } from "../agent-registry/move.ts";
import type { PeerSessionServices } from "../agent-registry/peer-services.ts";
import type { SubagentSessionServices } from "../agent-registry/subagent-services.ts";
import type { BranchSyncDelta, BranchSyncInfo, BranchSyncOutcome, BranchSyncPrepared, ProjectContextRequest } from "../agent-registry/context-sync.ts";
import type { BlockSessionRequest, UnblockSessionRequest } from "../protocol.ts";
import type { BlockSessionOutcome, CloseAgentOutcome, UnblockSessionOutcome } from "../server.ts";
import type { StoredSessionTreeRow } from "../session-block.ts";
import type { ExtensionSessionServices } from "../session-host/types.ts";
import type { SessionImportOutcome, ImportableSessionListing } from "../session-import-service.ts";
import type { StopWaitTarget } from "../stop-when-idle.ts";
import type { WorkAgentFacts, WorkScheduleFacts } from "../work-index.ts";
import type { SessionEndReason } from "../../sdk/hooks.ts";
import type { StopCause } from "../../model/types.ts";
import type { SessionFactName } from "../../store/session-facts.ts";
import type { SessionSearchQuery, SessionSearchResults, SessionSearchShard } from "../../store/session-search.ts";
import type { SessionOwner } from "./roster.ts";
import type { ClosedMember } from "../agent-registry/support.ts";
import type { TrashReservation, TrashRestartPlan } from "../agent-registry/trash.ts";
import type { IndexedSessionWorkspace } from "../session-workspaces.ts";
import type { BackgroundCommandRequest, BackgroundCommandResult } from "../background-commands.ts";

export interface RoutedSession {
    readonly id: string;
    readonly workspace: string;
    readonly sessionPath: string;
    readonly parentId?: string;
    readonly closed?: boolean;
    readonly failed?: boolean;
    readonly ephemeral?: boolean;
}

export interface InspectedSession {
    readonly id: string;
    readonly sessionPath: string;
    readonly parentId?: string;
}

export interface OwnedSession {
    readonly owner: SessionOwner;
    readonly session: RoutedSession;
}

export interface SessionSnapshot {
    readonly residents: readonly RoutedSession[];
    readonly summaries: readonly RegisteredAgentSummary[];
    readonly work: readonly WorkAgentFacts[];
    readonly unreadSources: readonly string[];
}

export interface SessionParkFacts {
    readonly id: string;
    readonly parentId?: string;
    readonly idle: boolean;
    readonly starting: boolean;
    readonly updatedAt: string;
    // A side chat is deleted, not parked, when nothing holds it open.
    readonly sidekick?: boolean;
}

export interface CloseTicket {
    readonly id: string;
    readonly token: string;
}

export interface SessionResumeOptions {
    readonly reserved?: boolean;
    readonly ownershipTransfer?: boolean;
}

export interface SessionEndpoint extends ExtensionSessionServices, PeerSessionServices, SubagentSessionServices {
    canonicalPath(path: string): Promise<string>;
    inspect(path: string): Promise<InspectedSession>;
    residentAt(path: string): Promise<RoutedSession | undefined>;
    resident(id: string): Promise<RoutedSession | undefined>;
    residents(): Promise<readonly RoutedSession[]>;
    tree(id: string): Promise<readonly string[]>;
    find(id: string, reserved?: boolean): Promise<RoutedSession | undefined>;
    /** An id for a session this worker is about to create; nothing is reserved. */
    mintSessionId(): Promise<string>;
    create(options: Pick<CreateRegisteredAgentOptions,
        "id" | "hostMintedId" | "workspace" | "approvalMode" | "ephemeral" | "startupProfile" | "notesOffer" | "writeRoots" | "readRoots" | "agentName" | "title" | "projectRole" | "model" | "effort" | "unattended" | "limits">): Promise<RoutedSession>;
    resume(path: string, options?: SessionResumeOptions): Promise<RoutedSession>;
    release(id: string): Promise<readonly string[] | undefined>;
    list(): Promise<readonly RegisteredAgentSummary[]>;
    indexedWorkspace(id: string): Promise<IndexedSessionWorkspace | null>;
    workRows(ids: readonly string[]): Promise<Readonly<Record<string, import("../protocol.ts").WorkRowFacts>>>;
    backgroundCommands?(request: BackgroundCommandRequest): Promise<BackgroundCommandResult>;
    rememberStored(summary: RegisteredAgentSummary): Promise<void>;
    forgetStored(id: string): Promise<void>;
    rename(id: string, name: string | null, reserved?: boolean): Promise<RenameSessionOutcome>;
    setArchived(id: string, archived: boolean, reserved?: boolean): Promise<"updated" | "not_found" | "failed">;
    move(id: string, request: MoveSessionInput, reserved?: boolean): Promise<MoveSessionOutcome>;
    trash(id: string, reserved?: boolean, force?: boolean): Promise<"trashed" | "busy" | "not_found" | "failed">;
    reserveTrash(ids: readonly string[], rootId: string, registeredIds: readonly string[], reservedIds: readonly string[], force?: boolean): Promise<TrashReservation>;
    quiesceClose(ids: readonly string[]): Promise<readonly CloseTicket[]>;
    waitClose(tickets: readonly CloseTicket[]): Promise<void>;
    finishCloseMember(ticket: CloseTicket, reason: SessionEndReason): Promise<ClosedMember | undefined>;
    forgetClose(tickets: readonly CloseTicket[]): Promise<void>;
    canClose(id: string): Promise<boolean>;
    recordClosedMembers(closed: readonly ClosedMember[]): Promise<void>;
    moveTrashArtifact(plan: TrashRestartPlan): Promise<boolean>;
    restartTrashMember(plan: TrashRestartPlan): Promise<boolean>;
    abandonTrashRestart(id: string): Promise<void>;
    recordTrashOutcome(rootId: string, closed: readonly ClosedMember[], trashed: boolean): Promise<void>;
    releaseTrash(ids: readonly string[]): Promise<void>;
    close(id: string, reason?: SessionEndReason): Promise<CloseAgentOutcome>;
    block(request: BlockSessionRequest): Promise<BlockSessionOutcome>;
    unblock(request: UnblockSessionRequest): Promise<UnblockSessionOutcome>;
    sync(id: string): Promise<BranchSyncOutcome>;
    branchSyncInfo(id: string): Promise<BranchSyncInfo | undefined>;
    branchSourceReady(id: string): Promise<boolean | undefined>;
    branchSyncDelta(id: string, cursor: string | null, request?: ProjectContextRequest): Promise<BranchSyncPrepared>;
    applyBranchSync(id: string, delta: BranchSyncDelta, request?: ProjectContextRequest): Promise<BranchSyncOutcome>;
    facts(sessions: readonly RegisteredAgentSummary[], include: readonly SessionFactName[]): Promise<readonly RegisteredAgentSummary[]>;
    appendFolderGrants(id: string, folders: readonly string[]): Promise<void>;
    revokeFolderGrant(id: string, folder: string): Promise<number>;
    search(query: SessionSearchQuery): Promise<SessionSearchResults>;
    searchShard(query: SessionSearchQuery, includePaths?: readonly string[], excludePaths?: readonly string[]): Promise<SessionSearchShard>;
    flush(): Promise<void>;
    pumpInbox(admittedSeq?: number): Promise<void>;
    snapshot(): Promise<SessionSnapshot>;
    workSchedules(agents: readonly WorkAgentFacts[]): Promise<readonly WorkScheduleFacts[]>;
    importSession(path: string, sessionId?: string): Promise<SessionImportOutcome>;
    listImportableSessions(workspace: string | undefined): Promise<ImportableSessionListing>;
    importedSourceHash(id: string, path: string): Promise<string | undefined>;
    suppressCompletion(id: string, suppress: boolean): Promise<void>;
    cut(id: string, reason: string, stopCause?: StopCause): Promise<boolean>;
    offerWrapUp(id: string, text: string, transcript: string): Promise<boolean>;
    interruptWrapUp(id: string, text: string, transcript: string, deadlineAt: number): Promise<boolean>;
    stopWaitTargets(): Promise<readonly StopWaitTarget[]>;
    runningSubagents(parentId: string): Promise<number>;
    parkFacts(): Promise<readonly SessionParkFacts[]>;
    blockHasSession(id: string): Promise<boolean>;
    blockTreeShard(includePaths?: readonly string[], excludePaths?: readonly string[]): Promise<readonly StoredSessionTreeRow[]>;
    blockAbort(ids: readonly string[]): Promise<void>;
    blockConfirm(ids: readonly string[]): Promise<void>;
    blockWrite(request: BlockSessionRequest, ids: readonly string[]): Promise<boolean>;
    blockedIds(ids: readonly string[]): Promise<readonly string[]>;
    blockRemove(ids: readonly string[]): Promise<readonly string[]>;
    blockRelease(ids: readonly string[]): Promise<readonly string[]>;
}
