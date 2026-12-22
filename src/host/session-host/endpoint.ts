import { randomUUID } from "node:crypto";
import { isSidekickTranscript } from "../../sidekick/branch.ts";
import { offerInterruptingTurnMessage, offerTurnMessage } from "../../engine/turn-message-slot.ts";
import { sessionScratchPath } from "../../session-scratch.ts";

import { isStopCause } from "../../model/types.ts";
import { chatFolderPath } from "../../store/chat-folder.ts";
import { readSessionHeader } from "../../store/session-store.ts";
import type { SessionEndpoint, RoutedSession } from "../pool/router.ts";
import type { SessionHost } from "./types.ts";
import { applyBranchSync, branchSourceReady, branchSyncDelta, branchSyncInfo } from "../agent-registry/context-sync.ts";
import { localMessageSubagent } from "../agent-registry/subagent.ts";
import { localReadSubagent } from "../agent-registry/read-subagent.ts";
import { localAnswerSubagent } from "../agent-registry/child-question-effect.ts";
import { localListSubagents } from "../agent-registry/list-subagents.ts";
import { localInterruptSubagent } from "../agent-registry/interrupt-subagent.ts";
import { localAnswerSubagentApproval } from "../agent-registry/answer-subagent-approval.ts";
import { localPeerRosterWithStored } from "../agent-registry/roster.ts";
import * as subagentEndpoint from "../agent-registry/subagent-endpoint.ts";
import * as lifecycle from "../agent-registry/lifecycle.ts";
import { entryUpdatedAt, type RegisteredAgentEntry } from "../agent-registry/support.ts";
import { canonicalSessionPath } from "./storage.ts";
import { backgroundCommands } from "../background-commands.ts";
import { folderGrantProposals, revokeFolderGrant as revokeStoredFolderGrant } from "../project-coordinator.ts";

export function sessionEndpoint(host: SessionHost): SessionEndpoint {
    const closing = new Map<string, RegisteredAgentEntry>();
    const resident = (id: string): RoutedSession | undefined => {
        const entry = host.registry.agents.get(id);
        return entry === undefined ? undefined : {
            id,
            workspace: entry.agent.workspace,
            sessionPath: entry.store.path,
            ...(entry.parentId === undefined ? {} : { parentId: entry.parentId }),
            ...(entry.agent.closed ? { closed: true } : {}),
            ...(entry.agent.failed || entry.failure !== undefined ? { failed: true } : {}),
            ...(entry.ephemeral ? { ephemeral: true } : {}),
        };
    };
    const describe = (id: string): RoutedSession => {
        const session = resident(id);
        if (session === undefined) throw new Error("Session is not resident");
        return session;
    };
    const tree = (id: string): readonly string[] => {
        let root = id;
        const seen = new Set<string>();
        while (!seen.has(root)) {
            seen.add(root);
            const parent = host.registry.agents.get(root)?.parentId;
            if (parent === undefined || !host.registry.agents.has(parent)) break;
            root = parent;
        }
        return host.registry.ownedTreeIds(root);
    };
    return {
        canonicalPath: canonicalSessionPath,
        setSessionTitle: (id, title) => host.localExtensionSessions.setSessionTitle(id, title),
        showInSession: (id, target) => host.localExtensionSessions.showInSession(id, target),
        sendToSession: (extensionId, id, text, delivery) =>
            host.localExtensionSessions.sendToSession(extensionId, id, text, delivery),
        stopSession: (caller, id, reason) => host.localExtensionSessions.stopSession(caller, id, reason),
        askSession: (call, signal) => host.localExtensionSessions.askSession(call, signal),
        investigate: (call, signal) => host.localExtensionSessions.investigate(call, signal),
        peerRoster: (callerId, workspace, details) => localPeerRosterWithStored(host.registry, callerId, workspace, details),
        peerSend: (caller, effect) => host.registry.sendToPeer(caller, effect),
        peerLabel: async (id) => host.registry.localPeerLabel(id),
        messageSubagent: (parentId, effect) => localMessageSubagent(host.registry, parentId, effect),
        readSubagent: (parentId, effect) => localReadSubagent(host.registry, parentId, effect),
        answerSubagent: (parentId, effect) => localAnswerSubagent(host.registry, parentId, effect),
        listSubagents: (parentId, effect) => localListSubagents(host.registry, parentId, effect),
        interruptSubagent: (parentId, effect) => localInterruptSubagent(host.registry, parentId, effect),
        notifyParent: (parentId, delivery) => subagentEndpoint.notifyParent(host.registry, parentId, delivery),
        deliverCompletion: (parentId, delivery, parentPath) => subagentEndpoint.deliverCompletion(host.registry, parentId, delivery, parentPath),
        completionFailure: (parentId, delivery) => subagentEndpoint.completionFailure(host.registry, parentId, delivery),
        childApproval: (parentId, update, childId, task, signal) => subagentEndpoint.childApproval(host.registry, parentId, update, childId, task, signal),
        settleChildToolApproval: (parentId, childId, input) => subagentEndpoint.settleChildToolApproval(host.registry, parentId, childId, input),
        answerSubagentApproval: (parentId, effect) => localAnswerSubagentApproval(host.registry, parentId, effect),
        chargeParent: async (parentId, _childId, charge) => subagentEndpoint.chargeParent(host.registry, parentId, charge),
        closeSubagent: async (callerId, targetId) => {
            const result = await host.registry.closeDescendantTree(callerId, targetId);
            return { status: result.status, sessionRetained: result.sessionRetained };
        },
        parentClosing: async (id) => {
            const entry = host.registry.agents.get(id);
            return entry !== undefined && host.registry.closingCompletionRecipients.has(entry.store);
        },
        async inspect(path) {
            const sessionPath = await canonicalSessionPath(path);
            for (const entry of host.registry.agents.values()) {
                if (!entry.store.isMaterialized()
                    && await canonicalSessionPath(entry.store.path) === sessionPath) {
                    const header = entry.store.header;
                    const parentId = header.delegation?.parentId ?? header.parentId;
                    return { id: header.id, sessionPath, ...(parentId === undefined ? {} : { parentId }) };
                }
            }
            const header = await readSessionHeader(sessionPath);
            const parentId = header.delegation?.parentId ?? header.parentId;
            return { id: header.id, sessionPath, ...(parentId === undefined ? {} : { parentId }) };
        },
        async residentAt(path) {
            const canonical = await canonicalSessionPath(path);
            for (const id of host.registry.agents.keys()) {
                const session = resident(id);
                if (session !== undefined && await canonicalSessionPath(session.sessionPath).catch(() => session.sessionPath) === canonical) return session;
            }
            return undefined;
        },
        resident: async (id) => resident(id),
        residents: async () => [...host.registry.agents.keys()].flatMap((id) => {
            const session = resident(id);
            return session === undefined ? [] : [session];
        }),
        tree: async (id) => tree(id),
        async find(id, reserved) {
            const agent = reserved
                ? await host.handlers.findAgentReserved(id)
                : await host.handlers.findAgent(id);
            return agent === undefined || agent.closed ? undefined : describe(agent.id);
        },
        mintSessionId: async () => host.registry.mintSessionId(),
        async create(options) {
            const agent = await host.registry.create(options);
            return describe(agent.id);
        },
        async resume(path, options) {
            const agent = options?.reserved
                ? await host.handlers.resumeAgentReserved(path, options.ownershipTransfer)
                : await host.handlers.resumeAgent(path, options?.ownershipTransfer);
            return describe(agent.id);
        },
        async release(id) {
            if (host.registry.deliveryTasks.size > 0) {
                return undefined;
            }
            const members = tree(id);
            const stores = [];
            for (const member of members) {
                const entry = host.registry.agents.get(member);
                if (entry === undefined || entry.ephemeral || entry.pendingPublication
                    || entry.pendingAsyncTurns > 0 || entry.pendingCompletionDeliveries > 0
                    || host.registry.startingIds.has(member) || host.registry.trashingIds.has(member)
                    || !lifecycle.entryIdleForPark(host.registry, entry)) {
                    return undefined;
                }
                stores.push(entry.store);
            }
            if (stores.some((store) => !store.isMaterialized())) return undefined;
            const result = await host.handlers.releaseAgent(members[0] ?? id);
            if (result.status !== "closed" && result.status !== "not_found") {
                throw new Error("Session could not be released");
            }
            await Promise.all(stores.map((store) => store.exclusively(async () => {})));
            return members;
        },
        async list() {
            return await host.handlers.listAgents();
        },
        indexedWorkspace: (id) => host.handlers.indexedWorkspace(id),
        workRows: (ids) => host.handlers.readWorkRows(ids.slice(0, 100)),
        backgroundCommands: (request) => backgroundCommands(host.registry, request),
        rememberStored: async (summary) => host.handlers.rememberStored(summary),
        forgetStored: async (id) => host.handlers.forgetStored(id),
        rename: (id, name, reserved) => reserved
            ? host.handlers.renameSessionReserved(id, name)
            : host.handlers.renameSession(id, name),
        setArchived: (id, archived, reserved) => reserved
            ? host.handlers.setSessionArchivedReserved(id, archived)
            : host.handlers.setSessionArchived(id, archived),
        move: (id, request, reserved) => reserved
            ? host.handlers.moveSessionReserved(id, request)
            : host.handlers.moveSession(id, request),
        trash: (id, reserved, force) => reserved
            ? host.handlers.trashSessionReserved(id, force)
            : host.handlers.trashSession(id, force),
        reserveTrash: async (ids, rootId, registeredIds, reservedIds, force) => lifecycle.reserveDistributedTrash(host.registry, ids, rootId, registeredIds, reservedIds, force),
        async quiesceClose(ids) {
            return ids.flatMap((id) => {
                const entry = host.registry.agents.get(id);
                if (entry === undefined) return [];
                const token = randomUUID();
                closing.set(token, entry);
                host.registry.closingCompletionRecipients.add(entry.store);
                entry.agent.close();
                return [{ id, token }];
            });
        },
        async waitClose(tickets) {
            for (const ticket of tickets) await closing.get(ticket.token)?.run;
        },
        async finishCloseMember(ticket, reason) {
            const entry = closing.get(ticket.token);
            if (entry === undefined) return undefined;
            closing.delete(ticket.token);
            return lifecycle.finishDistributedCloseMember(host.registry, ticket.id, entry, reason);
        },
        async forgetClose(tickets) {
            for (const ticket of tickets) closing.delete(ticket.token);
        },
        canClose: async (id) => !host.registry.trashingIds.has(id),
        recordClosedMembers: (closed) => host.handlers.recordClosedMembers(closed),
        async moveTrashArtifact(plan) {
            try {
                await host.registry.trashArtifacts({
                    sessionPath: plan.sessionPath,
                    attachmentsPath: `${plan.sessionPath}.attachments`,
                    filesPath: chatFolderPath(plan.sessionPath),
                    scratchPath: sessionScratchPath(plan.id, host.registry.options.home),
                    eventLogPath: plan.eventLogPath,
                });
                return true;
            } catch {
                return false;
            }
        },
        restartTrashMember: (plan) => lifecycle.restartDistributedTrashMember(host.registry, plan),
        abandonTrashRestart: (id) => lifecycle.abandonDistributedTrashRestart(host.registry, id),
        recordTrashOutcome: (rootId, closed, trashed) => host.handlers.recordTrashOutcome(rootId, closed, trashed),
        releaseTrash: async (ids) => lifecycle.releaseDistributedTrash(host.registry, ids),
        close: (id, reason) => host.handlers.closeAgent(id, reason),
        block: (request) => host.handlers.blockSession(request),
        unblock: (request) => host.handlers.unblockSession(request),
        sync: (id) => host.handlers.syncAgentContext(id),
        branchSyncInfo: async (id) => branchSyncInfo(host.registry, id),
        branchSourceReady: async (id) => branchSourceReady(host.registry, id),
        branchSyncDelta: (id, cursor, request) => branchSyncDelta(host.registry, id, cursor, request),
        applyBranchSync: (id, delta, request) => applyBranchSync(host.registry, id, delta, request),
        facts: (sessions, include) => host.handlers.readSessionFacts(sessions, include),
        async appendFolderGrants(id, folders) {
            const entry = host.registry.agents.get(id);
            if (entry === undefined) throw new Error("Session is not resident");
            await entry.store.appendPermissionGrants(folderGrantProposals(folders));
        },
        async revokeFolderGrant(id, folder) {
            const entry = host.registry.agents.get(id);
            if (entry === undefined) throw new Error("Session is not resident");
            return await revokeStoredFolderGrant(entry.store, folder);
        },
        search: (query) => host.handlers.searchSessions(query),
        searchShard: (query, includePaths, excludePaths) => host.handlers.searchShard(query, includePaths, excludePaths),
        async flush() {
            await Promise.all([...host.registry.agents.values()].map((entry) => entry.store.exclusively(async () => {})));
        },
        pumpInbox: (admittedSeq) => host.inboxDelivery.pumpLocal(admittedSeq),
        async snapshot() {
            return {
                residents: [...host.registry.agents.keys()].flatMap((id) => {
                    const session = resident(id);
                    return session === undefined ? [] : [session];
                }),
                summaries: await host.handlers.listAgents(),
                work: host.registry.workFacts(),
                unreadSources: host.registry.unreadResultSources(),
            };
        },
        workSchedules: async (agents) => host.handlers.workSchedules(agents),
        importSession: (path, sessionId) => host.handlers.importSession(path, sessionId),
        listImportableSessions: (workspace) => host.handlers.listImportableSessions(workspace),
        async importedSourceHash(id, path) {
            const entry = host.registry.agents.get(id);
            const header = entry === undefined ? await readSessionHeader(path) : entry.store.header;
            return header.id === id ? header.importedFrom?.sourceSha256 : undefined;
        },
        async suppressCompletion(id, suppress) {
            const entry = host.registry.agents.get(id);
            if (entry === undefined) return;
            if (suppress) host.registry.suppressedCompletionDeliveries.add(entry);
            else host.registry.suppressedCompletionDeliveries.delete(entry);
        },
        cut: (id, reason, stopCause) => host.registry.cutSessionForStop(
            id,
            reason,
            isStopCause(stopCause) ? stopCause : undefined,
        ),
        offerWrapUp: async (id, text, transcript) => {
            const entry = host.registry.agents.get(id);
            if (entry?.blockHeld?.() === true) return false;
            if (entry?.worker !== undefined) {
                return await entry.worker.offerTurnMessage?.({ text, transcript }, 2_000) ?? false;
            }
            return entry?.inbound === undefined ? false : offerTurnMessage(entry.inbound, { text, transcript });
        },
        interruptWrapUp: async (id, text, transcript, deadlineAt) => {
            const entry = host.registry.agents.get(id);
            if (entry?.worker !== undefined) {
                return await entry.worker.interruptTurnMessage?.({ text, transcript, deadlineAt }, 2_000) ?? false;
            }
            return entry?.inbound === undefined ? false : offerInterruptingTurnMessage(entry.inbound, { text, transcript }, deadlineAt);
        },
        stopWaitTargets: async () => host.registry.stopWaitTargets(),
        runningSubagents: async (parentId) => [...host.registry.agents.values()].filter((entry) =>
            entry.kind === "background" && entry.parentId === parentId && entry.failure === undefined
            && !entry.agent.failed && !entry.agent.closed && entry.pendingAsyncTurns > 0).length,
        parkFacts: async () => [...host.registry.agents.values()].map((entry) => ({
            id: entry.agent.id,
            ...(entry.parentId === undefined ? {} : { parentId: entry.parentId }),
            idle: lifecycle.entryIdleForPark(host.registry, entry),
            starting: host.registry.startingIds.has(entry.agent.id),
            updatedAt: new Date(lifecycle.entryIdleSince(entry)).toISOString(),
            sidekick: isSidekickTranscript(entry.store.messages()),
        })),
        blockHasSession: async (id) => host.handlers.blockParts.hasSession(id),
        blockTreeShard: (include, exclude) => host.handlers.blockParts.treeShard(include, exclude),
        blockAbort: (ids) => host.handlers.blockParts.abort(ids),
        blockConfirm: (ids) => host.handlers.blockParts.confirm(ids),
        blockWrite: (request, ids) => host.handlers.blockParts.write(request, ids),
        blockedIds: (ids) => host.handlers.blockParts.blocked(ids),
        blockRemove: (ids) => host.handlers.blockParts.remove(ids),
        blockRelease: (ids) => host.handlers.blockParts.release(ids),
    };
}
