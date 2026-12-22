import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";

import type { EmittedScheduleRun } from "../../scheduler/types.ts";
import type { StopNoticeEntry } from "../resident-agent.ts";
import { SessionChangedFileCounts } from "../../store/preimage-stash.ts";
import { readSessionHeader } from "../../store/session-store.ts";
import { readFinalSessionFailure, rememberStoredPeerFacts, sessionPeerMetadata, storedPeerFacts } from "../../store/session-peer-metadata.ts";
import { sessionSummary } from "./roster-summary.ts";
import type { AgentInboxEffect, AgentSendEffect, AppliedToolEffectOutput, ToolOutput } from "../../tools/types.ts";
import { workspaceKey } from "../../workspace-key.ts";
import { MAX_PEER_HOP, MAX_PEER_WAKES_PER_WINDOW, PEER_WAKE_WINDOW_MS, acknowledgeAfterCommit, entryIsLive, entryStatus, entryUpdatedAt, genericInboxResult, gitRosterFacts, normalizeSessionName, participantLabel, toolError, type RegisteredAgentEntry, type RegisteredAgentSummary, type RenameSessionOutcome } from "./support.ts";
import type { PeerCaller, PeerRosterEntry } from "./peer-services.ts";
import { isRecentPeerActivity, isRecentStoredPeerCandidate, storedPeerRoster } from "./stored-peer.ts";
import { recordDeliveryAndNotify } from "../delivery-notifier.ts";
import { UNCOUNTED_INBOX_KINDS, type InboxAdmissionCandidate, type InboxAdmissionDecision } from "../inbox-delivery.ts";
import { PEER_MESSAGE_KIND, RETIRED_PEER_READ_KIND, VERA_INBOX_SOURCE, parsePeerMessage, type PeerMessagePayload } from "../local-participation.ts";
import { EXTENSION_MESSAGE_KIND, extensionMessageFamily, extensionMessagePayload, parseExtensionMessage } from "../extension-messages.ts";
import { durableNoticeText } from "../inbox-notices.ts";
import type { WorkerHandle } from "../worker/handle.ts";
import { MESSAGE_ALL_KIND, messageAllDelivery } from "../message-sessions.ts";
import type { WorkAgentFacts, WorkScheduleFacts } from "../work-index.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import type { ExtensionMessageDelivery } from "../../extensions/host-services.ts";
import { maySuperviseSessions, SESSION_SUPERVISOR_ID, type SessionCaller } from "../../extensions/session-supervisor.ts";
import type { VeraSessionSendOutcome, VeraSessionStopOutcome, VeraSessionTitleOutcome } from "../../sdk/extensions.ts";

export { storedPeerRoster } from "./stored-peer.ts";

interface RosterNotification {
    summaries?: RegisteredAgentSummary[];
    facts?: readonly WorkAgentFacts[];
}

interface PendingSources {
    readonly revision: number;
    readonly sources: readonly string[];
}

const notifications = new WeakMap<AgentRegistry, RosterNotification>();
const pendingSources = new WeakMap<RegisteredAgentEntry["store"], PendingSources>();
const changedFileCounts = new WeakMap<RegisteredAgentEntry, SessionChangedFileCounts>();
const peerWakeQueues = new WeakMap<AgentRegistry, Map<string, Promise<void>>>();
const peerWakeHistory = new WeakMap<AgentRegistry, Map<string, number[]>>();
const MAX_TRACKED_PEER_WAKE_RECIPIENTS = 4096;

function recentPeerWakes(reg: AgentRegistry, id: string, now: number): number[] | undefined {
    let history = peerWakeHistory.get(reg);
    if (history === undefined) {
        history = new Map();
        peerWakeHistory.set(reg, history);
    }
    const queues = peerWakeQueues.get(reg);
    const wakes = (history.get(id) ?? []).filter((at) => now - at < PEER_WAKE_WINDOW_MS);
    if (wakes.length === 0 && !queues?.has(id)) history.delete(id);
    if (!history.has(id) && history.size >= MAX_TRACKED_PEER_WAKE_RECIPIENTS) {
        for (const [key, times] of history) {
            if (!queues?.has(key) && times.every((at) => now - at >= PEER_WAKE_WINDOW_MS)) history.delete(key);
        }
        if (history.size >= MAX_TRACKED_PEER_WAKE_RECIPIENTS) return undefined;
    }
    if (wakes.length > 0 || queues?.has(id)) history.set(id, wakes);
    return wakes;
}

export async function applyAgentRosterEffect(reg: AgentRegistry, callerId: string, details: boolean): Promise<ToolOutput> {
        const caller = reg.agents.get(callerId);
        if (caller === undefined) {
            return {
                kind: "output",
                output: "This session is no longer registered with the host.",
                isError: true,
            };
        }
        const rows = reg.peerSessions === undefined
            ? await localPeerRosterWithStored(reg, callerId, caller.agent.workspace, details)
            : await reg.peerSessions.peerRoster(callerId, caller.agent.workspace, details);
        return {
            kind: "output",
            output: JSON.stringify({ self_participant_id: callerId, participants: rows }),
            isError: false,
        };
    }

export async function localPeerRosterWithStored(
    reg: AgentRegistry, callerId: string, workspace: string, details: boolean,
): Promise<readonly PeerRosterEntry[]> {
    const facts = new Map<string, ReturnType<typeof gitRosterFacts>>();
    const gitFacts = (path: string): ReturnType<typeof gitRosterFacts> => {
        let cached = facts.get(path);
        if (cached === undefined) {
            cached = gitRosterFacts(path);
            facts.set(path, cached);
        }
        return cached;
    };
    return [
        ...localPeerRoster(reg, callerId, workspace, details, gitFacts),
        ...storedPeerRoster(await reg.storedPeers?.list() ?? [], callerId, workspace, details, new Set(reg.agents.keys()), gitFacts),
    ];
}

export function localPeerRoster(
    reg: AgentRegistry, callerId: string, workspace: string, details: boolean,
    gitFacts: (workspace: string) => ReturnType<typeof gitRosterFacts> = gitRosterFacts,
): readonly PeerRosterEntry[] {
        const here = workspaceKey(workspace);
        const rows = [...reg.agents.entries()]
            .filter(([id, entry]) =>
                id !== callerId
                && workspaceKey(entry.agent.workspace) === here
                && entryStatus(entry) !== "closed"
                && entryStatus(entry) !== "failed"
                && entryStatus(entry) !== "completed"
                && (details || entryIsLive(entry))
            )
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([id, entry]) => {
                const unread = entry.inbox?.consumer.unreadStatus({
                    limit: 99,
                    addresses: [id],
                    excludeKinds: UNCOUNTED_INBOX_KINDS,
                }) ?? { count: 0, oldestAgeMs: null };
                const compact = {
                    participant_id: id,
                    name: entry.identity?.name,
                    ...(entry.store.name() === undefined
                        ? {}
                        : { title: entry.store.name() }),
                    status: entryStatus(entry),
                    live: entryIsLive(entry),
                };
                if (!details) return compact;
                return {
                    ...compact,
                    workspace: entry.agent.workspace,
                    workspace_key: workspaceKey(entry.agent.workspace),
                    ...gitFacts(entry.agent.workspace),
                    kind: entry.kind,
                    last_activity: entryUpdatedAt(entry),
                    notice: entry.inbox !== undefined && entry.agent.attached
                        ? "ui"
                        : "none",
                    unread_count: unread.count,
                    oldest_unread_age_ms: unread.oldestAgeMs,
                    session_path: entry.store.path,
                };
            });
        return rows;
    }

export async function applyAgentSendEffect(reg: AgentRegistry, callerId: string, effect: AgentSendEffect): Promise<ToolOutput> {
        const caller = reg.agents.get(callerId);
        const inbox = reg.options.inboxDelivery;
        if (caller === undefined || caller.kind !== "interactive" || caller.inbox === undefined || inbox === undefined) {
            return toolError("Native inbox participation is unavailable in this session.");
        }
        if (effect.to === callerId) {
            return toolError("agent_send cannot send a message to its own session.");
        }
        const participant: PeerCaller = {
            id: callerId,
            workspace: caller.agent.workspace,
            label: participantLabel(caller),
            hop: caller.peerHop,
            readThrough: caller.inbox.consumer.offset(),
        };
        return reg.peerSessions === undefined
            ? await sendToPeer(reg, participant, effect)
            : await reg.peerSessions.peerSend(participant, effect);
    }

export async function sendToPeer(reg: AgentRegistry, caller: PeerCaller, effect: AgentSendEffect): Promise<ToolOutput> {
        const recipient = reg.agents.get(effect.to);
        const inbox = reg.options.inboxDelivery;
        if (inbox === undefined) return toolError("Native inbox participation is unavailable in this session.");
        if (recipient?.kind === "background" && recipient.parentId === caller.id
            && recipient.failure === undefined && !recipient.agent.closed && !recipient.agent.failed) {
            return toolError(`Async subagent ${effect.to} is your child. Use message_subagent to send it more work.`);
        }
        if (recipient === undefined && reg.storedPeers !== undefined) {
            return await sendToStoredPeer(reg, caller, effect);
        }
        return await sendToResidentPeer(reg, caller, effect, recipient);
    }

async function appendPeerMessage(reg: AgentRegistry, caller: PeerCaller, effect: AgentSendEffect): Promise<{
    seq: number;
    replyToApplied: boolean;
}> {
    const inbox = reg.options.inboxDelivery!;
    let replyTo: number | undefined;
    if (effect.replyTo !== undefined) {
        const replied = inbox.entry(effect.replyTo);
        const message = replied === undefined ? undefined : parsePeerMessage(replied);
        if (message !== undefined && message.from === effect.to && message.to === caller.id && caller.readThrough >= effect.replyTo) {
            replyTo = effect.replyTo;
        }
    }
    const payload: PeerMessagePayload = {
        version: 1, from: caller.id, to: effect.to, text: effect.text,
        ...(replyTo === undefined ? {} : { reply_to: replyTo }),
    };
    const stored = await inbox.append({
        source: VERA_INBOX_SOURCE, kind: PEER_MESSAGE_KIND, actor: caller.id,
        session: caller.id, address: effect.to, payload: JSON.stringify(payload),
    });
    return { seq: stored.seq, replyToApplied: replyTo !== undefined };
}

type PeerDelivery = Awaited<ReturnType<AgentRegistry["wakeForPeerMessage"]>>;

function peerSendOutput(
    effect: AgentSendEffect, stored: { seq: number; replyToApplied: boolean },
    recipientLive: boolean, notice: "ui" | "none", delivery: PeerDelivery,
): ToolOutput {
    return {
        kind: "output",
        output: JSON.stringify({
            message_id: stored.seq, stored: true, recipient_live: recipientLive, notice,
            delivered: delivery.delivered,
            ...(delivery.delivered ? {} : { not_delivered_because: delivery.reason }),
            ...(effect.replyTo === undefined ? {} : { reply_to_applied: stored.replyToApplied }),
        }),
        isError: false,
    };
}

async function sendToResidentPeer(
    reg: AgentRegistry, caller: PeerCaller, effect: AgentSendEffect, recipient: RegisteredAgentEntry | undefined,
): Promise<ToolOutput> {
    if (recipient === undefined || recipient.kind !== "interactive" || recipient.inbox === undefined
        || recipient.agent.closed || recipient.agent.failed || recipient.failure !== undefined) {
        return toolError(`No native Vera participant ${effect.to}.`);
    }
    if (workspaceKey(caller.workspace) !== workspaceKey(recipient.agent.workspace)) {
        return toolError("agent_send recipients must be in the same workspace.");
    }
    const inbox = reg.options.inboxDelivery!;
    const recipientLive = entryIsLive(recipient);
    const notice = recipient.agent.attached ? "ui" as const : "none" as const;
    const stored = await appendPeerMessage(reg, caller, effect);
    const delivery: PeerDelivery = reg.blockRefusalFor(effect.to) !== undefined
        ? { delivered: false, reason: "blocked" }
        : recipient.agent.attached && inbox.hasAdmissionPath()
            ? recipient.inbox.isAdmittedSource("peer")
                ? { delivered: true }
                : { delivered: false, reason: "admission" }
            : await reg.wakeForPeerMessage(caller, recipient, stored.seq);
    return peerSendOutput(effect, stored, recipientLive, notice, delivery);
}

async function sendToStoredPeer(reg: AgentRegistry, caller: PeerCaller, effect: AgentSendEffect): Promise<ToolOutput> {
    return await reg.storedPeers!.withTarget(effect.to, async (summary, resume) => {
        const resident = reg.agents.get(effect.to);
        if (resident !== undefined) return await sendToResidentPeer(reg, caller, effect, resident);
        if (summary === undefined || !isRecentStoredPeerCandidate(summary, caller.workspace)) {
            return toolError(`No native Vera participant ${effect.to}.`);
        }
        let approvalMode;
        try {
            const header = await readSessionHeader(summary.session_path);
            const file = await stat(summary.session_path);
            const metadata = await sessionPeerMetadata(summary, summary.session_path);
            const indexed = storedPeerFacts(summary);
            const currentFacts = summary.size_bytes === file.size
                && Date.parse(summary.updated_at ?? "") === Math.trunc(file.mtimeMs)
                ? indexed : undefined;
            const failed = metadata.failed || (currentFacts?.failed ?? await readFinalSessionFailure(summary.session_path, file.size));
            if (header.id !== effect.to || workspaceKey(header.cwd) !== workspaceKey(caller.workspace)
                || !isRecentPeerActivity(file.mtimeMs) || failed) {
                return toolError(`No native Vera participant ${effect.to}.`);
            }
            const name = currentFacts?.name ?? metadata.name;
            rememberStoredPeerFacts(summary, {
                ...(name === undefined ? {} : { name }),
                failed: false,
            });
            approvalMode = metadata.approvalMode ?? reg.defaultApprovalMode;
        } catch {
            return toolError(`No native Vera participant ${effect.to}.`);
        }
        const stored = await appendPeerMessage(reg, caller, effect);
        let delivery: PeerDelivery;
        if (reg.blockRefusalFor(effect.to) !== undefined) {
            delivery = { delivered: false, reason: "blocked" };
        } else if (approvalMode !== "auto" && approvalMode !== "full_access") {
            delivery = { delivered: false, reason: "approval_mode" };
        } else if (caller.hop + 1 > MAX_PEER_HOP) {
            delivery = { delivered: false, reason: "hop_limit" };
        } else if ((recentPeerWakes(reg, effect.to, Date.now())?.length ?? MAX_PEER_WAKES_PER_WINDOW) >= MAX_PEER_WAKES_PER_WINDOW) {
            delivery = { delivered: false, reason: "rate_limit" };
        } else {
            try {
                await resume();
                const target = reg.agents.get(effect.to);
                delivery = target === undefined
                    ? { delivered: false, reason: "unavailable" }
                    : await reg.wakeForPeerMessage(caller, target, stored.seq);
            } catch {
                delivery = reg.blockRefusalFor(effect.to) !== undefined
                    ? { delivered: false, reason: "blocked" }
                    : { delivered: false, reason: "unavailable" };
            }
        }
        return peerSendOutput(effect, stored, false, "none", delivery);
    });
}

// One wake against the same window a peer message uses, for a wake that no agent_send triggered.
// Returns false when the recipient is at the limit or the tracking table is full.
export function takePeerWakeSlot(reg: AgentRegistry, id: string, now = Date.now()): boolean {
    const wakes = recentPeerWakes(reg, id, now);
    if (wakes === undefined || wakes.length >= MAX_PEER_WAKES_PER_WINDOW) return false;
    const next = [...wakes, now];
    peerWakeHistory.get(reg)!.set(id, next);
    const entry = reg.agents.get(id);
    if (entry !== undefined) entry.peerWakes = next;
    return true;
}

export async function wakeForPeerMessage(reg: AgentRegistry, caller: PeerCaller, recipient: RegisteredAgentEntry, seq: number): Promise<{
        readonly delivered: boolean;
        readonly reason?:
            | "approval_mode"
            | "hop_limit"
            | "rate_limit"
            | "unavailable"
            | "admission"
            | "blocked";
    }> {
        let queues = peerWakeQueues.get(reg);
        if (queues === undefined) {
            queues = new Map();
            peerWakeQueues.set(reg, queues);
        }
        const id = recipient.agent.id;
        if (!queues.has(id) && queues.size >= MAX_TRACKED_PEER_WAKE_RECIPIENTS) {
            return { delivered: false, reason: "rate_limit" };
        }
        const previous = queues.get(id) ?? Promise.resolve();
        const wake = previous.then(() => wakePeerOnce(reg, caller, recipient, seq));
        const finished = wake.then(() => undefined, () => undefined);
        queues.set(id, finished);
        try {
            return await wake;
        } finally {
            if (queues.get(id) === finished) {
                queues.delete(id);
                const history = peerWakeHistory.get(reg);
                if (history?.get(id)?.length === 0) history.delete(id);
            }
        }
    }

async function wakePeerOnce(reg: AgentRegistry, caller: PeerCaller, recipient: RegisteredAgentEntry, seq: number): Promise<PeerDelivery> {
    if (reg.blockRefusalFor(recipient.agent.id) !== undefined) return { delivered: false, reason: "blocked" };
    if (recipient.agent.closed || recipient.agent.failed || recipient.failure !== undefined || recipient.inbox === undefined) {
        return { delivered: false, reason: "unavailable" };
    }
    if (recipient.approvalMode !== "auto" && recipient.approvalMode !== "full_access") {
        return { delivered: false, reason: "approval_mode" };
    }
    const hop = caller.hop + 1;
    if (hop > MAX_PEER_HOP) return { delivered: false, reason: "hop_limit" };
    const now = Date.now();
    const tracked = recentPeerWakes(reg, recipient.agent.id, now);
    const local = recipient.peerWakes.filter((at) => now - at < PEER_WAKE_WINDOW_MS);
    const wakes = tracked === undefined ? undefined : tracked.length >= local.length ? tracked : local;
    if (wakes === undefined || wakes.length >= MAX_PEER_WAKES_PER_WINDOW) {
        recipient.peerWakes = wakes ?? [];
        return { delivered: false, reason: "rate_limit" };
    }
    try {
        await recordPeerMessage(reg, recipient, caller.label, seq);
        if (reg.blockRefusalFor(recipient.agent.id) !== undefined) return { delivered: false, reason: "blocked" };
        recipient.agent.triggerDeliveryTurn();
    } catch {
        return reg.blockRefusalFor(recipient.agent.id) !== undefined
            ? { delivered: false, reason: "blocked" }
            : { delivered: false, reason: "unavailable" };
    }
    recipient.peerWakes = [...wakes, now];
    peerWakeHistory.get(reg)!.set(recipient.agent.id, recipient.peerWakes);
    recipient.peerHop = hop;
    return { delivered: true };
}

// The message is delivered whole, so the recipient needs no agent_inbox call to read it.
async function recordPeerMessage(reg: AgentRegistry, recipient: RegisteredAgentEntry, fromLabel: string, seq: number): Promise<boolean> {
        const stored = reg.options.inboxDelivery?.entry(seq);
        const message = stored === undefined ? undefined : parsePeerMessage(stored);
        if (message === undefined) return true;
        const recorded = await recordDeliveryAndNotify(recipient.store, recipient.events, {
            id: `peer:${message.from}:${seq}`,
            sourceAgentId: message.from,
            content: message.text,
            kind: "peer",
            peer: {
                fromLabel,
                messageId: seq,
                ...(message.reply_to === undefined ? {} : { replyTo: message.reply_to }),
            },
        });
        const acknowledged = recipient.inbox?.noteDelivered(seq);
        if (acknowledged !== undefined) await acknowledged;
        return recorded;
    }

export function localPeerLabel(reg: AgentRegistry, id: string): string | undefined {
        const sender = reg.agents.get(id);
        return sender === undefined ? undefined : participantLabel(sender);
    }

async function peerSenderLabel(reg: AgentRegistry, seq: number): Promise<string | undefined> {
        const stored = reg.options.inboxDelivery?.entry(seq);
        const message = stored === undefined ? undefined : parsePeerMessage(stored);
        if (message === undefined) return undefined;
        return localPeerLabel(reg, message.from)
            ?? await reg.peerSessions?.peerLabel(message.from)
            ?? message.from;
    }

// An admitted turn for a peer message needs the notice, or the recipient wakes with nothing new to read.
// A notice that cannot be recorded rejects, so the inbox starts the entry again at its next pump.
export async function startAdmittedInboxTurn(reg: AgentRegistry, recipient: RegisteredAgentEntry, candidate: InboxAdmissionCandidate): Promise<void> {
        if (candidate.kind === MESSAGE_ALL_KIND) {
            const coordinator = reg.options.inboxDelivery;
            const stored = coordinator?.entry(candidate.seq);
            if (stored === undefined || stored.address !== recipient.agent.id
                || coordinator?.isDurablyAdmitted(candidate.seq) !== true) return;
            const delivery = messageAllDelivery(stored);
            if (delivery === undefined) return;
            const recorded = await recordDeliveryAndNotify(recipient.store, recipient.events, delivery);
            const pending = recorded || recipient.store.pendingDeliveries().some((item) => item.id === delivery.id);
            const acknowledged = recipient.inbox?.noteDelivered(candidate.seq);
            if (acknowledged !== undefined) await acknowledged;
            if (!pending) return;
            try {
                recipient.agent.triggerDeliveryTurn();
            } catch {
                // The stored delivery remains pending when the recipient closes.
            }
            return;
        }
        if (candidate.kind === PEER_MESSAGE_KIND) {
            const sender = await peerSenderLabel(reg, candidate.seq);
            // A notice already recorded by a detached wake is not repeated, and its turn is not run twice.
            if (sender !== undefined) {
                const recorded = await recordPeerMessage(reg, recipient, sender, candidate.seq);
                if (!recorded) return;
            }
        }
        if (candidate.kind === EXTENSION_MESSAGE_KIND || reg.options.inboxDelivery?.isDurablyAdmitted(candidate.seq) === true) {
            const recorded = await recordExtensionNotice(reg, recipient, candidate.seq);
            if (!recorded) return;
        }
        // The inbox can reach a supervisor message first, and the user's Stop keeps it from waking.
        if (
            recipient.userStopped === true
            && reg.options.inboxDelivery?.entry(candidate.seq)?.source === SESSION_SUPERVISOR_ID
        ) {
            return;
        }
        try {
            recipient.agent.triggerDeliveryTurn();
        } catch {
            // A recipient closed since admission keeps the entry unread.
        }
    }

export async function sendExtensionMessage(
        reg: AgentRegistry,
        extensionId: string,
        id: string,
        text: string,
        delivery: ExtensionMessageDelivery,
    ): Promise<VeraSessionSendOutcome> {
        const { directory, atNextStep } = delivery;
        const fromSupervisor = directory !== undefined
            && maySuperviseSessions({ extensionId, directory }, reg.options.includedExtensions?.());
        if (atNextStep && !fromSupervisor) {
            throw new Error(`Extension ${extensionId} may not send at the next step`);
        }
        const entry = reg.agents.get(id);
        const coordinator = reg.options.inboxDelivery;
        if (
            entry === undefined
            || entry.ephemeral
            || entry.agent.closed
            || entry.agent.failed
            || entry.inbox === undefined
            || coordinator === undefined
        ) {
            return "not_found";
        }
        if (extensionMessageFamily(extensionId) === undefined) {
            throw new Error(`Extension ${extensionId} cannot message sessions under a host source name`);
        }
        // Only a message sent after the stop returned restarts the session it stopped.
        const userStopped = fromSupervisor && entry.userStopped === true;
        const restarts = fromSupervisor
            && !userStopped
            && entry.stopping !== true
            && stopHold(entry, entry.store) !== undefined;
        // Installing an extension with sessions.send is the user's consent, so its messages skip the prompt.
        const stored = await coordinator.appendAdmitted({
            source: extensionId,
            kind: EXTENSION_MESSAGE_KIND,
            address: id,
            payload: extensionMessagePayload(text, atNextStep, restarts),
        });
        if (userStopped) {
            // Recorded now, so the user's next turn reads it and nothing else starts one.
            await recordExtensionNotice(reg, entry, stored.seq);
            return "queued";
        }
        if (restarts) {
            await recordExtensionNotice(reg, entry, stored.seq);
            entry.agent.triggerDeliveryTurn();
            return "queued";
        }
        // The inbox starts turns only for an attached client, so a running one without it is handed the message here.
        const inboxWakes = entry.kind === "interactive" && entry.agent.attached;
        if (atNextStep && !inboxWakes && entry.agent.status !== "idle") {
            entry.messageAwaitingClient = true;
            await recordExtensionNotice(reg, entry, stored.seq);
        }
        return "queued";
    }

export function wakeForUnreadMessage(entry: RegisteredAgentEntry): void {
        if (entry.messageAwaitingClient !== true || entry.kind !== "interactive") return;
        entry.messageAwaitingClient = false;
        const unread = entry.store.pendingDeliveries().some((delivery) => delivery.deliverDuringTurn === true);
        if (!unread) return;
        if (!entry.agent.closed && !entry.agent.failed) entry.agent.triggerDeliveryTurn();
    }

const SESSION_STOP_DELIVERY_PREFIX = "session-stop:";
const WORKER_STOP_ACK_TIMEOUT_MS = 5_000;

export function isSessionStopNotice(delivery: { readonly id: string }): boolean {
        return delivery.id.startsWith(SESSION_STOP_DELIVERY_PREFIX);
    }

// The rows for stop notices no turn has read, shaped as the history shows them once read.
export function unreadStopNotices(store: RegisteredAgentEntry["store"]): StopNoticeEntry[] {
        return store.pendingDeliveries().filter(isSessionStopNotice).map((delivery) => ({
            kind: "delivery",
            deliveryId: delivery.id,
            sourceAgentId: delivery.sourceAgentId,
            deliveryKind: delivery.kind ?? "completion",
            content: delivery.content,
            ...(delivery.sourceKind === undefined ? {} : { sourceKind: delivery.sourceKind }),
        }));
    }

// "restarting" is a stopped session that the supervisor has since sent a message to.
export function stopHold(
        entry: RegisteredAgentEntry | undefined,
        store: RegisteredAgentEntry["store"],
    ): "held" | "restarting" | undefined {
        if (entry?.stopping === true) return "held";
        const pending = store.pendingDeliveries();
        const stop = pending.findLastIndex(isSessionStopNotice);
        if (stop < 0 || pending[stop]!.id === entry?.liftedStopNotice) return undefined;
        const restarts = entry?.userStopped !== true
            && pending.slice(stop + 1).some((delivery) => delivery.restartsStopped === true);
        return restarts ? "restarting" : "held";
    }

export async function stopSessionForExtension(
        reg: AgentRegistry,
        caller: SessionCaller,
        id: string,
        reason: string,
    ): Promise<VeraSessionStopOutcome> {
        requireSupervisor(reg, caller, "stop a session");
        const entry = reg.agents.get(id);
        if (
            entry === undefined
            || entry.ephemeral
            || entry.agent.closed
            || entry.agent.failed
        ) {
            return "not_found";
        }
        if (entry.stopInProgress === true) return "idle";
        entry.stopInProgress = true;
        let stopped = false;
        try {
            stopped = await stopTurnAndRecordReason(entry, caller, reason);
        } finally {
            entry.stopInProgress = false;
        }
        return stopped ? "stopped" : "idle";
    }

/** False when no turn was running. */
async function stopTurnAndRecordReason(
        entry: RegisteredAgentEntry,
        caller: SessionCaller,
        reason: string,
    ): Promise<boolean> {
        entry.userActedSinceStop = false;
        if (entry.worker === undefined) {
            if (entry.inbound?.abortRunningTurn() !== true) return false;
            entry.stopping = true;
        } else if (!await stopWorkerTurn(entry, entry.worker)) {
            return false;
        }
        entry.messageAwaitingClient = false;
        // Not marked for the running turn, so the model reads it at the start of the next one.
        const noticeId = `${SESSION_STOP_DELIVERY_PREFIX}${randomUUID()}`;
        try {
            await recordDeliveryAndNotify(entry.store, entry.events, {
                id: noticeId,
                sourceAgentId: caller.extensionId,
                content: `${caller.extensionId} stopped this turn: ${reason}`,
                kind: "attention",
                sourceKind: "extension",
            });
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`Stopped the turn, but could not record the reason: ${detail}`, { cause: error });
        }
        entry.stopping = false;
        // The cast undoes narrowing: a prompt may have arrived during the awaits.
        if (entry.userActedSinceStop as boolean) entry.liftedStopNotice = noticeId;
        return true;
    }

// The hold starts before the request: the worker's turn can end before its answer is read here.
async function stopWorkerTurn(entry: RegisteredAgentEntry, worker: WorkerHandle): Promise<boolean> {
        const held = entry.stopping === true;
        entry.stopping = true;
        let stopped = false;
        try {
            stopped = await worker.stopTurn(worker.turnsFinished, WORKER_STOP_ACK_TIMEOUT_MS);
        } catch (error) {
            const id = entry.agent.id;
            throw new Error(`Session ${id} did not answer, so it is unknown whether the turn stopped`, { cause: error });
        } finally {
            // A user prompt that arrived meanwhile has lifted the hold, and it stays lifted.
            if (!stopped) entry.stopping &&= held;
        }
        return stopped;
    }

function requireSupervisor(reg: AgentRegistry, caller: SessionCaller, action: string): void {
        if (!maySuperviseSessions(caller, reg.options.includedExtensions?.())) {
            throw new Error(`Extension ${caller.extensionId} may not ${action}`);
        }
    }

// The extension's own text is the notice.
async function recordExtensionNotice(reg: AgentRegistry, recipient: RegisteredAgentEntry, seq: number): Promise<boolean> {
        const stored = reg.options.inboxDelivery?.entry(seq);
        const message = stored === undefined ? undefined : parseExtensionMessage(stored);
        const text = stored === undefined ? undefined
            : message?.text ?? (reg.options.inboxDelivery?.isDurablyAdmitted(seq) === true
                ? durableNoticeText(stored) : undefined);
        if (stored === undefined || text === undefined) return true;
        const fromSupervisor = stored.source === SESSION_SUPERVISOR_ID;
        const recorded = await recordDeliveryAndNotify(recipient.store, recipient.events, {
            id: `inbox:${seq}`,
            sourceAgentId: stored.source,
            content: text,
            kind: "attention",
            sourceKind: "extension",
            ...(fromSupervisor && message?.atNextStep === true ? { deliverDuringTurn: true } : {}),
            ...(fromSupervisor && message?.restartsStopped === true ? { restartsStopped: true } : {}),
        });
        const acknowledged = recipient.inbox?.noteDelivered(seq);
        if (acknowledged !== undefined) await acknowledged;
        return recorded;
    }

export async function applyAgentInboxEffect(reg: AgentRegistry, callerId: string, effect: AgentInboxEffect): Promise<AppliedToolEffectOutput> {
        const caller = reg.agents.get(callerId);
        const coordinator = reg.options.inboxDelivery;
        if (caller === undefined || caller.kind !== "interactive" || caller.inbox === undefined || coordinator === undefined) {
            return toolError("Native inbox participation is unavailable in this session.");
        }
        const entry = caller.inbox.consumer.read({
            limit: 1,
            addresses: [callerId],
            excludeKinds: [RETIRED_PEER_READ_KIND],
        })[0];
        if (entry === undefined) {
            return {
                kind: "output",
                output: JSON.stringify({ unread: false }),
                isError: false,
            };
        }
        if (effect.messageId !== undefined && effect.messageId !== entry.seq) {
            return toolError(
                `Message ${effect.messageId} is not next; read message ${entry.seq} first.`,
            );
        }
        const message = parsePeerMessage(entry);
        if (message === undefined) {
            return {
                kind: "output",
                output: JSON.stringify(genericInboxResult(entry)),
                isError: false,
                afterCommit: acknowledgeAfterCommit(entry.seq),
            };
        }

        const envelope = {
            message_id: entry.seq,
            kind: PEER_MESSAGE_KIND,
            from: message.from,
            to: message.to,
            text: message.text,
            ...(message.reply_to === undefined
                ? {}
                : { reply_to: message.reply_to }),
        };
        return {
            kind: "output",
            output: JSON.stringify({ ...envelope, complete: true }),
            isError: false,
            afterCommit: acknowledgeAfterCommit(entry.seq),
        };
    }

export async function renameSession(reg: AgentRegistry, targetId: string, name: string | null): Promise<RenameSessionOutcome> {
        const requested = normalizeSessionName(name);
        if (requested === undefined) {
            return { status: "invalid" };
        }
        const entry = reg.agents.get(targetId);
        if (entry === undefined || entry.agent.closed || entry.agent.failed) {
            return { status: "not_found" };
        }
        if (entry.agent.attached) {
            return { status: "busy" };
        }
        try {
            const result = await reg.updateSessionName(targetId, requested);
            return result === undefined
                ? { status: "not_found" }
                : { status: "renamed", name: result };
        } catch {
            return { status: "failed" };
        }
    }

export async function updateSessionName(reg: AgentRegistry, id: string, name: string | null): Promise<string | null | undefined> {
        const entry = reg.agents.get(id);
        if (entry === undefined || entry.agent.closed || entry.agent.failed) {
            return undefined;
        }
        await entry.store.appendName(name);
        reg.notifyRosterChanged();
        reg.announceSessionUpdated(entry);
        return entry.store.name() ?? null;
    }

// A name the user set, or cleared, always beats a suggested one.
export async function setTitleIfUnnamed(reg: AgentRegistry, id: string, title: string): Promise<VeraSessionTitleOutcome> {
        const entry = reg.agents.get(id);
        if (entry === undefined || entry.ephemeral || entry.agent.closed || entry.agent.failed) {
            return "not_found";
        }
        const written = await entry.store.appendFirstName(title);
        if (written === undefined) {
            return "named";
        }
        reg.notifyRosterChanged();
        reg.announceSessionUpdated(entry);
        return "set";
    }

export function onRosterChanged(reg: AgentRegistry, listener: () => void): () => void {
        reg.rosterListeners.add(listener);
        return (): void => {
            reg.rosterListeners.delete(listener);
        };
    }

export function notifyRosterChanged(reg: AgentRegistry): void {
        const previous = notifications.get(reg);
        notifications.set(reg, {});
        try {
            for (const listener of [...reg.rosterListeners]) {
                try {
                    listener();
                } catch {
                    // One client's failure must not stop the others being told.
                }
            }
        } finally {
            if (previous === undefined) notifications.delete(reg);
            else {
                delete previous.summaries;
                delete previous.facts;
                notifications.set(reg, previous);
            }
        }
    }

export function list(reg: AgentRegistry): RegisteredAgentSummary[] {
        const notification = notifications.get(reg);
        if (notification?.summaries !== undefined) return notification.summaries;
        const summaries = [...reg.agents.values()]
            .filter((entry) => !entry.ephemeral && !entry.pendingPublication)
            .map(sessionSummary)
            .sort((left, right) => left.id.localeCompare(right.id));
        if (notification !== undefined) notification.summaries = summaries;
        return summaries;
    }

export function workFacts(reg: AgentRegistry): readonly WorkAgentFacts[] {
        const notification = notifications.get(reg);
        if (notification?.facts !== undefined) return notification.facts;
        const unreadResults = new Set(unreadResultSources(reg));
        const facts = reg.list().flatMap((summary) => {
            const entry = reg.agents.get(summary.id);
            if (entry === undefined) return [];
            const failure = entry.store.agentFailure()?.detail;
            const activeTool = entry.agent.activeTool;
            const changed = summary.status === "working"
                    || summary.status === "waiting"
                ? 0
                : changedFiles(entry);
            return [{
                id: summary.id,
                session_path: summary.session_path,
                title: summary.title ?? summary.name ?? summary.id,
                workspace: summary.workspace,
                kind: summary.kind,
                status: summary.status,
                live: summary.live,
                updated_at: summary.updated_at
                    ?? entry.store.header.timestamp,
                ...(summary.parent_id === undefined
                    ? {}
                    : { parent_id: summary.parent_id }),
                ...(entry.agent.pendingRequests[0] === undefined
                    ? {}
                    : { pending_request: entry.agent.pendingRequests[0] }),
                ...(activeTool === undefined ? {} : { active_tool: activeTool }),
                ...(unreadResults.has(summary.id) ? { unread_result: true } : {}),
                ...(changed === 0 ? {} : { changed_files: changed }),
                ...(failure === undefined ? {} : { failure }),
            }];
        });
        if (notification !== undefined) notification.facts = facts;
        return facts;
    }

export function unreadResultSources(reg: AgentRegistry): readonly string[] {
        const sources = new Set<string>();
        for (const entry of reg.agents.values()) {
            for (const source of unreadSources(entry)) sources.add(source);
        }
        return [...sources];
    }

function unreadSources(entry: RegisteredAgentEntry): readonly string[] {
    const revision = entry.store.appendedLineCount();
    const cached = pendingSources.get(entry.store);
    if (cached?.revision === revision) return cached.sources;
    const sources = entry.store.pendingDeliveries()
        .filter((delivery) => delivery.kind !== "attention")
        .map((delivery) => delivery.sourceAgentId);
    pendingSources.set(entry.store, { revision, sources });
    return sources;
}

function changedFiles(entry: RegisteredAgentEntry): number {
    let counts = changedFileCounts.get(entry);
    if (counts === undefined) {
        counts = new SessionChangedFileCounts();
        changedFileCounts.set(entry, counts);
    }
    return counts.read(entry.agent.id);
}

export function scheduleWorkFacts(_reg: AgentRegistry, runs: readonly EmittedScheduleRun[], agents: readonly WorkAgentFacts[]): readonly WorkScheduleFacts[] {
        const listed = new Map(agents.map((agent) => [agent.id, agent]));
        return runs.flatMap((run) => {
            const agent = listed.get(run.address);
            return agent === undefined ? [] : [{
                schedule_id: run.scheduleId,
                session_id: agent.id,
                session_path: agent.session_path,
                title: agent.title,
                workspace: agent.workspace,
                completed_at: run.emittedAt,
            }];
        });
    }

async function readyOrAborted(ready: Promise<void>, signal: AbortSignal): Promise<void> {
        if (signal.aborted) return;
        const aborted = Promise.withResolvers<void>();
        const onAbort = (): void => aborted.resolve();
        signal.addEventListener("abort", onAbort, { once: true });
        try {
            await Promise.race([ready, aborted.promise]);
        } finally {
            signal.removeEventListener("abort", onAbort);
        }
    }

export async function requestInboxAdmission(reg: AgentRegistry, entry: RegisteredAgentEntry, candidate: InboxAdmissionCandidate, signal: AbortSignal): Promise<InboxAdmissionDecision | undefined> {
        // A question raised before the loop listens is lost, and a dismissal would drop it, so wait.
        await readyOrAborted(entry.loopReady, signal);
        // A worker's own router lives in the worker, so the host asks through the one it keeps for host-owned questions.
        const inbound = entry.workerOwnerRouter ?? entry.inbound;
        if (signal.aborted || inbound === undefined || !entry.agent.attached) return undefined;

        const sender = candidate.kind === PEER_MESSAGE_KIND
            ? peerSenderLabel(reg, candidate.seq)
            : undefined;
        const result = await inbound.requestUserQuestion(sender !== undefined ? {
            question:
                `${sender} wants to message this conversation.\n`
                + "Let messages from other conversations start a turn here?",
            choices: [
                {
                    id: "once",
                    label: "Just this one",
                    description: "Later messages wait until you read them.",
                },
                {
                    id: "session",
                    label: "This conversation",
                    description: "Until you leave it.",
                },
                {
                    id: "always",
                    label: "Always",
                    description: "Then pick User or Repo.",
                },
            ],
        } : {
            question:
                `Inbox source ${candidate.sourceFamily}: ${candidate.kind} `
                + `from ${candidate.source} (${candidate.ts})\n`
                + "Admit this source?",
            choices: [
                {
                    id: "once",
                    label: "Once",
                    description: "Admit this entry and hold future entries.",
                },
                {
                    id: "session",
                    label: "This session",
                    description: "Admit this source family until disconnect.",
                },
                {
                    id: "always",
                    label: "Always",
                    description: "Remember this source family after choosing a scope.",
                },
            ],
        }, { signal, outOfBand: true });
        if (result.outcome !== "selected") return undefined;
        if (result.choice.id === "once") return { mode: "once" };
        if (result.choice.id === "session") return { mode: "session" };
        if (result.choice.id !== "always") return undefined;

        const scopeResult = await inbound.requestUserQuestion({
            question: `Where should ${candidate.sourceFamily} be admitted?`,
            choices: [
                {
                    id: "user",
                    label: "User",
                    description: "Apply this admission across your Vera sessions.",
                },
                {
                    id: "project",
                    label: "Repo",
                    description: "Apply this admission in this workspace.",
                },
            ],
        }, { signal, outOfBand: true });
        if (scopeResult.outcome !== "selected") return undefined;
        if (scopeResult.choice.id === "user") {
            return { mode: "always", scope: "user" };
        }
        if (
            scopeResult.choice.id === "project"
        ) {
            return { mode: "always", scope: "project" };
        }
        return undefined;
    }
