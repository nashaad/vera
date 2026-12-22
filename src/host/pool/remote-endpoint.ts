import { isAbsolute } from "node:path";

import {
    PROJECT_CONTEXT_DELTA_BYTES,
    PROJECT_CONTEXT_DELTA_MESSAGES,
    projectContextMessageFits,
} from "../agent-registry/project-context-text.ts";
import type { SessionEndpoint } from "./session-endpoint.ts";
import type { ControlPeer } from "./control.ts";
import { isAnswerSubagentEffect, isAnswerSubagentApprovalEffect, isChildToolApprovalSettlement } from "../agent-registry/subagent-services.ts";

const METHODS = {
    setSessionTitle: true, showInSession: true, sendToSession: true, stopSession: true, askSession: true, investigate: true,
    peerRoster: true, peerSend: true, peerLabel: true, messageSubagent: true, answerSubagent: true, readSubagent: true, listSubagents: true, interruptSubagent: true, answerSubagentApproval: true,
    closeSubagent: true, notifyParent: true, deliverCompletion: true,
    completionFailure: true, childApproval: true, chargeParent: true, settleChildToolApproval: true, parentClosing: true,
    canonicalPath: true, inspect: true, residentAt: true, resident: true, residents: true,
    tree: true, find: true, mintSessionId: true, create: true, resume: true, release: true, list: true, indexedWorkspace: true, workRows: true, backgroundCommands: true,
    rememberStored: true, forgetStored: true, rename: true, setArchived: true, move: true, trash: true,
    reserveTrash: true, quiesceClose: true, waitClose: true, finishCloseMember: true,
    forgetClose: true, canClose: true, recordClosedMembers: true, moveTrashArtifact: true,
    restartTrashMember: true, abandonTrashRestart: true, recordTrashOutcome: true,
    releaseTrash: true, close: true, block: true, unblock: true, sync: true,
    branchSyncInfo: true, branchSourceReady: true, branchSyncDelta: true,
    applyBranchSync: true, facts: true, appendFolderGrants: true, revokeFolderGrant: true,
    search: true, searchShard: true, flush: true,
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
            const signal = method === "askSession" || method === "investigate" || method === "childApproval"
                ? args.pop() as AbortSignal
                : method === "indexedWorkspace" || method === "backgroundCommands"
                    ? AbortSignal.timeout(8_000)
                    : undefined;
            return connected().then((peer) => peer.request(`session.${method}`, args, signal));
        };
    }
    return methods as unknown as SessionEndpoint;
}

export async function serveSessionEndpoint(
    endpoint: SessionEndpoint, method: string, args: readonly unknown[], signal: AbortSignal,
): Promise<unknown> {
    if (!Object.hasOwn(METHODS, method)) throw new Error("Unknown session control request");
    if (method === "settleChildToolApproval" && (typeof args[0] !== "string" || typeof args[1] !== "string" || !isChildToolApprovalSettlement(args[2]))) {
        throw new Error("Invalid approval settlement request");
    }
    if (method === "answerSubagent" && (typeof args[0] !== "string" || !isAnswerSubagentEffect(args[1]))) {
        throw new Error("Invalid child question answer request");
    }
    if (method === "answerSubagentApproval" && (typeof args[0] !== "string" || !isAnswerSubagentApprovalEffect(args[1]))) {
        throw new Error("Invalid child approval answer request");
    }
    if (method === "workRows") {
        const ids = args[0];
        if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) throw new Error("Invalid work rows request");
        return endpoint.workRows(ids.slice(0, 100));
    }
    if (method === "appendFolderGrants") {
        const id = args[0];
        const folders = args[1];
        // Projects list at most 32 folders.
        if (typeof id !== "string" || !Array.isArray(folders) || folders.length === 0 || folders.length > 32
            || !folders.every(isFolderGrantPath)) {
            throw new Error("Invalid folder grants request");
        }
        return await endpoint.appendFolderGrants(id, folders);
    }
    if (method === "revokeFolderGrant") {
        const id = args[0];
        const folder = args[1];
        if (typeof id !== "string" || !isFolderGrantPath(folder)) {
            throw new Error("Invalid folder grant revoke request");
        }
        return await endpoint.revokeFolderGrant(id, folder);
    }
    validateProjectContextRequest(method, args[2]);
    if (method === "applyBranchSync") validateProjectContextDelta(args[1]);
    const invoke = endpoint[method as keyof SessionEndpoint] as (...values: unknown[]) => Promise<unknown>;
    return await invoke.apply(endpoint, method === "askSession" || method === "investigate" || method === "childApproval" ? [...args, signal] : [...args]);
}

function isFolderGrantPath(value: unknown): value is string {
    // Grant paths are exact, not patterns, and project folders are limited to 4 KiB.
    return typeof value === "string"
        && value.length > 0
        && Buffer.byteLength(value, "utf8") <= 4_096
        && isAbsolute(value)
        && !value.includes("\0")
        && !value.includes("*");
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

function validateProjectContextDelta(value: unknown): void {
    if (value === undefined) return;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("Invalid project context delta");
    }
    const delta = value as Record<string, unknown>;
    const project = delta.project;
    if (project === undefined) return;
    if (typeof project !== "object" || project === null || Array.isArray(project)) {
        throw new Error("Invalid project context delta");
    }
    const fields = project as Record<string, unknown>;
    if (typeof fields.title !== "string") {
        throw new Error("Invalid project context delta");
    }
    if (delta.status !== "ready"
        || (delta.cursor !== null && typeof delta.cursor !== "string")
        || typeof delta.nextCursor !== "string"
        || (delta.nextTimestamp !== undefined && typeof delta.nextTimestamp !== "string")
        || !Number.isSafeInteger(delta.turns) || (delta.turns as number) < 0
        || (delta.reports !== undefined
            && (!Number.isSafeInteger(delta.reports) || (delta.reports as number) < 0))
        || !Array.isArray(delta.messages) || delta.messages.length > PROJECT_CONTEXT_DELTA_MESSAGES) {
        throw new Error("Invalid project context delta");
    }
    if (Array.isArray(delta.attachments) && delta.attachments.length > 0) {
        throw new Error("Invalid project context delta");
    }
    let pageBytes = 0;
    for (const message of delta.messages) {
        if (typeof message !== "object" || message === null || Array.isArray(message)) {
            throw new Error("Invalid project context delta");
        }
        const entry = message as Record<string, unknown>;
        if (entry.role !== "user" || entry.internal !== true
            || !Array.isArray(entry.content) || entry.content.length === 0) {
            throw new Error("Invalid project context delta");
        }
        let text = "";
        for (const part of entry.content) {
            if (typeof part !== "object" || part === null || Array.isArray(part)
                || (part as Record<string, unknown>).type !== "text"
                || typeof (part as Record<string, unknown>).text !== "string") {
                throw new Error("Invalid project context delta");
            }
            text += (part as { readonly text: string }).text;
        }
        if (!projectContextMessageFits(text, fields.title)) throw new Error("Invalid project context delta");
        pageBytes += Buffer.byteLength(text, "utf8");
    }
    if (pageBytes > PROJECT_CONTEXT_DELTA_BYTES) throw new Error("Invalid project context delta");
}
