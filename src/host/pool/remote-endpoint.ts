import type { SessionEndpoint } from "./session-endpoint.ts";
import type { ControlPeer } from "./control.ts";

const METHODS = {
    setSessionTitle: true, showInSession: true, sendToSession: true, askSession: true, investigate: true,
    peerRoster: true, peerSend: true, peerLabel: true, messageSubagent: true,
    closeSubagent: true, notifyParent: true, deliverCompletion: true,
    completionFailure: true, childApproval: true, parentClosing: true,
    canonicalPath: true, inspect: true, residentAt: true, resident: true, residents: true,
    tree: true, find: true, create: true, resume: true, release: true, list: true, indexedWorkspace: true, workRows: true, backgroundCommands: true,
    rememberStored: true, forgetStored: true, rename: true, setArchived: true, move: true, trash: true,
    reserveTrash: true, quiesceClose: true, waitClose: true, finishCloseMember: true,
    forgetClose: true, canClose: true, recordClosedMembers: true, moveTrashArtifact: true,
    restartTrashMember: true, abandonTrashRestart: true, recordTrashOutcome: true,
    releaseTrash: true, close: true, block: true, unblock: true, sync: true,
    branchSyncInfo: true, branchSourceReady: true, branchSyncDelta: true,
    applyBranchSync: true, facts: true, search: true, searchShard: true, flush: true,
    pumpInbox: true, snapshot: true, workSchedules: true, importSession: true,
    listImportableSessions: true, importedSourceHash: true, suppressCompletion: true,
    cut: true, offerWrapUp: true, interruptWrapUp: true, stopWaitTargets: true, runningSubagents: true, parkFacts: true,
    blockHasSession: true, blockTreeShard: true, blockAbort: true, blockConfirm: true,
    blockWrite: true, blockedIds: true, blockRemove: true, blockRelease: true,
} satisfies Record<keyof SessionEndpoint, true>;

export function remoteSessionEndpoint(connection: ControlPeer | Promise<ControlPeer> | (() => Promise<ControlPeer>)): SessionEndpoint {
    const connected = typeof connection === "function" ? connection : () => Promise.resolve(connection);
    const methods: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    for (const method of Object.keys(METHODS)) {
        methods[method] = (...args) => {
            const signal = method === "askSession" || method === "investigate"
                ? args.pop() as AbortSignal : method === "indexedWorkspace" || method === "backgroundCommands" ? AbortSignal.timeout(8_000) : undefined;
            return connected().then((peer) => peer.request(`session.${method}`, args, signal));
        };
    }
    return methods as unknown as SessionEndpoint;
}

export async function serveSessionEndpoint(
    endpoint: SessionEndpoint, method: string, args: readonly unknown[], signal: AbortSignal,
): Promise<unknown> {
    if (!Object.hasOwn(METHODS, method)) throw new Error("Unknown session control request");
    if (method === "workRows") {
        const ids = args[0];
        if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) throw new Error("Invalid work rows request");
        return endpoint.workRows(ids.slice(0, 100));
    }
    validateProjectContextRequest(method, args[2]);
    const invoke = endpoint[method as keyof SessionEndpoint] as (...values: unknown[]) => Promise<unknown>;
    return await invoke.apply(endpoint, method === "askSession" || method === "investigate" ? [...args, signal] : [...args]);
}

function validateProjectContextRequest(method: string, value: unknown): void {
    if (method !== "branchSyncDelta" && method !== "applyBranchSync") return;
    if (value === undefined) return;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("Invalid project context request");
    }
    const project = (value as { project?: unknown }).project;
    if (project === undefined) return;
    if (typeof project !== "object" || project === null || Array.isArray(project)) {
        throw new Error("Invalid project context request");
    }
    const fields = project as Record<string, unknown>;
    if (typeof fields.title !== "string"
        || (fields.firstSight !== undefined && fields.firstSight !== true)
        || (fields.afterTimestamp !== undefined && typeof fields.afterTimestamp !== "string")) {
        throw new Error("Invalid project context request");
    }
}
