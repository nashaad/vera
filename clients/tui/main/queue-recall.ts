import { randomUUID } from "node:crypto";

import type { AgentUpdate } from "../../../src/engine/protocol.ts";
import { HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED } from "../../../src/host/capabilities.ts";
import type { TuiAgentClient } from "../agent-client.ts";
import { anyOverlayOpen, focusActiveSurface, renderState, reportConnectionError, showStatusNotice } from "../main.ts";
import { focusedAgentClient, focusedAgentState } from "./agents-dials.ts";
import type { TuiRuntime } from "./runtime.ts";
import {
    activeComposerContext,
    composerContextForClient,
    type TuiComposerContext,
} from "./composer-context.ts";

interface RecallOwner {
    readonly target: TuiAgentClient;
    readonly draft: TuiComposerContext;
}
interface RecallPrompt {
    readonly content: string;
    readonly attachmentIds?: readonly string[];
    readonly forwarded?: {
        readonly content: string;
        readonly from: "project_chat";
    };
}
interface PendingRecall extends RecallOwner {
    readonly requestId: string;
    // The connection was lost before a result arrived; only a correlated result may settle it.
    unknown: boolean;
}
interface DeferredRecall extends RecallOwner {
    readonly update: Extract<AgentUpdate, { type: "prompt_withdrawn" }>;
}
const MAX_RECOVERED_RECALLS = 16;
const MAX_PENDING_RECALLS = 32;
const recallTargets = new WeakMap<TuiRuntime, Map<string, PendingRecall>>();
const deferredRecalls = new WeakMap<TuiRuntime, Map<string | TuiAgentClient, DeferredRecall>>();
const recoveredRecalls = new WeakMap<TuiRuntime, Map<string | TuiAgentClient, RecallPrompt[]>>();

function recallMap<T>(maps: WeakMap<TuiRuntime, Map<string | TuiAgentClient, T>>, rt: TuiRuntime): Map<string | TuiAgentClient, T> {
    let map = maps.get(rt);
    if (map === undefined) {
        map = new Map();
        maps.set(rt, map);
    }
    return map;
}

function pendingMap(rt: TuiRuntime): Map<string, PendingRecall> {
    let map = recallTargets.get(rt);
    if (map === undefined) {
        map = new Map();
        recallTargets.set(rt, map);
    }
    return map;
}

// A client object is replaced on reconnect; the session identity survives it.
function recallKey(target: TuiAgentClient): string | TuiAgentClient {
    return target.agentId ?? target;
}

export function hasLiveQueueRecall(rt: TuiRuntime, target: TuiAgentClient): boolean {
    for (const pending of recallTargets.get(rt)?.values() ?? []) {
        if (pending.target === target && !pending.unknown) return true;
    }
    return false;
}

const retainedClients = new WeakMap<TuiRuntime, Map<TuiAgentClient, () => void>>();

export function retainQueueRecall(rt: TuiRuntime, client: TuiAgentClient, release: () => void): boolean {
    const key = recallKey(client);
    const deferred = deferredRecalls.get(rt)?.get(key);
    if (deferred?.target === client) {
        rememberRecoveredRecall(rt, client, deferred.update);
        deferredRecalls.get(rt)?.delete(key);
    }
    if (!hasLiveQueueRecall(rt, client)) return false;
    let retained = retainedClients.get(rt);
    if (!retained) {
        retained = new Map();
        retainedClients.set(rt, retained);
    }
    retained.set(client, release);
    return true;
}

export function isRetainingQueueRecall(rt: TuiRuntime, client: TuiAgentClient): boolean {
    return retainedClients.get(rt)?.has(client) === true;
}

export function finishRetainedQueueRecall(rt: TuiRuntime, client: TuiAgentClient): void {
    const retained = retainedClients.get(rt);
    const release = retained?.get(client);
    if (!retained || !release) return;
    retained.delete(client);
    for (const pending of recallTargets.get(rt)?.values() ?? []) {
        if (pending.target === client) pending.unknown = true;
    }
    release();
}

export function closeRetainedQueueRecalls(rt: TuiRuntime): void {
    for (const client of retainedClients.get(rt)?.keys() ?? []) {
        finishRetainedQueueRecall(rt, client);
        client.close();
    }
}

export function blockQueueRecallDeparture(rt: TuiRuntime, clients?: readonly TuiAgentClient[]): boolean {
    for (const [requestId, pending] of recallTargets.get(rt) ?? []) {
        // An unknown outcome has already left its chat; a later result is parked for recovery.
        if (pending.unknown || isRetainingQueueRecall(rt, pending.target)) continue;
        if (!pending.draft.isCurrent()) {
            recallTargets.get(rt)?.delete(requestId);
        } else if (clients === undefined || clients.includes(pending.target)) {
            showStatusNotice(rt, "Wait for the queued prompt to return before switching conversations");
            return true;
        }
    }
    for (const [key, deferred] of deferredRecalls.get(rt) ?? []) {
        if (!deferred.draft.isCurrent()) {
            deferredRecalls.get(rt)?.delete(key);
        } else if (clients === undefined || clients.includes(deferred.target)) {
            showStatusNotice(rt, "Return to the conversation to restore its queued prompt before closing it");
            return true;
        }
    }
    return false;
}

// Takes over Up on an empty composer while a prompt is held; returns false so Up falls back to submitted-text history.
export function recallNewestQueuedPrompt(rt: TuiRuntime): boolean {
    const target = focusedAgentClient(rt);
    const draft = activeComposerContext(rt);
    const held = focusedAgentState(rt).queuedPrompts.some((prompt) => prompt.state === "held");
    if (
        !held
        || hasLiveQueueRecall(rt, target)
        || deferredRecalls.get(rt)?.has(recallKey(target)) === true
        || rt.sessionSwitchPending
        || anyOverlayOpen(rt)
        || draft.pendingImages.length > 0
    ) {
        return false;
    }
    if (target.supportsHostCapability?.(HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED) !== true) {
        showStatusNotice(rt, "Recalling a queued prompt needs the current resident host");
        return true;
    }
    const requestId = randomUUID();
    const pending = pendingMap(rt);
    while (pending.size >= MAX_PENDING_RECALLS) {
        const oldest = pending.entries().next();
        if (oldest.done === true || !oldest.value[1].unknown) break;
        pending.delete(oldest.value[0]);
    }
    if (pending.size >= MAX_PENDING_RECALLS) {
        showStatusNotice(rt, "Previous queued prompts are still being recalled");
        return true;
    }
    pending.set(requestId, { target, draft, requestId, unknown: false });
    const command = { type: "withdraw_queued_prompt" as const, requestId };
    // The reconnecting client rechecks the capability on the attachment that receives the command.
    const send = target.sendIfCapable === undefined
        ? target.send(command).then(() => true)
        : target.sendIfCapable(command, HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED);
    void send.then((sent) => {
        if (sent) return;
        pending.delete(requestId);
        finishRetainedQueueRecall(rt, target);
        if (draft.isCurrent()) showStatusNotice(rt, "Recalling a queued prompt needs the current resident host");
    }).catch((error: unknown) => {
        const owner = pending.get(requestId);
        if (owner === undefined) return;
        // A failed write may still have reached the host; keep the outcome until a result says otherwise.
        owner.unknown = true;
        finishRetainedQueueRecall(rt, target);
        if (draft.isCurrent()) reportConnectionError(rt, error);
    });
    return true;
}

export function settleQueueRecall(rt: TuiRuntime, update: AgentUpdate, source: TuiAgentClient): void {
    const requestId = update.type === "prompt_withdrawn" || update.type === "notice"
        ? update.requestId
        : undefined;
    const owner = requestId === undefined ? undefined : recallTargets.get(rt)?.get(requestId);
    if (owner && recallKey(owner.target) !== recallKey(source)) return;
    if (owner !== undefined && update.type === "notice" && (update.key === "queue_withdraw_empty" || update.key === "queue_withdraw_failed")) {
        recallTargets.get(rt)?.delete(owner.requestId);
    } else if (owner !== undefined && update.type === "prompt_withdrawn") {
        recallTargets.get(rt)?.delete(owner.requestId);
        if (isRetainingQueueRecall(rt, owner.target)) {
            rememberRecoveredRecall(rt, owner.target, update);
            const current = focusedAgentClient(rt);
            if (recallKey(current) === recallKey(owner.target)) flushRecoveredQueueRecalls(rt, current);
        } else settleRecalledPrompt(rt, owner, update, source);
    }
    if (owner && !hasLiveQueueRecall(rt, owner.target)) finishRetainedQueueRecall(rt, owner.target);
    flushRecoveredQueueRecalls(rt, source);
}

// Keeps withdrawals that were in flight when the host connection dropped; a later result can still settle them.
export function markPendingQueueRecallsUnknown(rt: TuiRuntime): void {
    for (const pending of recallTargets.get(rt)?.values() ?? []) {
        if (!isRetainingQueueRecall(rt, pending.target)) pending.unknown = true;
    }
    const deferred = deferredRecalls.get(rt);
    if (deferred === undefined) return;
    for (const item of deferred.values()) rememberRecoveredRecall(rt, item.target, item.update);
    deferred.clear();
}

export function cancelPendingQueueRecall(rt: TuiRuntime): void {
    recallTargets.delete(rt);
}

export function flushDeferredQueueRecall(rt: TuiRuntime, target: TuiAgentClient): void {
    if (rt.sessionSwitchPending) return;
    const pending = deferredRecalls.get(rt);
    const key = recallKey(target);
    const deferred = pending?.get(key);
    if (deferred === undefined) return;
    if (!deferred.draft.isCurrent()) {
        pending?.delete(key);
        return;
    }
    if (activeComposerContext(rt) !== deferred.draft) return;
    pending?.delete(key);
    restoreRecalledPrompt(rt, deferred.draft, deferred.update);
}

function settleRecalledPrompt(
    rt: TuiRuntime,
    owner: PendingRecall,
    update: Extract<AgentUpdate, { type: "prompt_withdrawn" }>,
    source: TuiAgentClient,
): void {
    if (!owner.draft.isCurrent()) {
        if (owner.unknown) rememberRecoveredRecall(rt, owner.target, update);
        return;
    }
    if (rt.sessionSwitchPending || focusedAgentClient(rt) !== source || activeComposerContext(rt) !== owner.draft) {
        recallMap(deferredRecalls, rt).set(recallKey(owner.target), { target: owner.target, draft: owner.draft, update });
        return;
    }
    restoreRecalledPrompt(rt, owner.draft, update);
}

// Delivers a settled withdrawal once its reopened chat exists again.
function flushRecoveredQueueRecalls(rt: TuiRuntime, source: TuiAgentClient): void {
    const map = recoveredRecalls.get(rt);
    const key = recallKey(source);
    const recovered = map?.get(key);
    if (map === undefined || recovered === undefined || recovered.length === 0) return;
    const draft = composerContextForClient(rt, source);
    if (draft === undefined) return;
    map.delete(key);
    for (const prompt of recovered) restoreRecalledPrompt(rt, draft, prompt);
}

function rememberRecoveredRecall(
    rt: TuiRuntime,
    target: TuiAgentClient,
    prompt: RecallPrompt,
): void {
    const map = recallMap(recoveredRecalls, rt);
    const key = recallKey(target);
    const prompts = map.get(key) ?? [];
    prompts.push(prompt);
    map.set(key, prompts);
    while (countRecovered(map) > MAX_RECOVERED_RECALLS) {
        const oldest = map.entries().next();
        if (oldest.done === true) break;
        const [oldestKey, oldestPrompts] = oldest.value;
        oldestPrompts.shift();
        if (oldestPrompts.length === 0) map.delete(oldestKey);
    }
}

function countRecovered(map: Map<string | TuiAgentClient, RecallPrompt[]>): number {
    let count = 0;
    for (const prompts of map.values()) count += prompts.length;
    return count;
}

function restoreRecalledPrompt(rt: TuiRuntime, draft: TuiComposerContext, prompt: RecallPrompt): void {
    const composer = draft.composer;
    if (composer.plainText.length === 0) {
        composer.setComposerText(prompt.content);
    } else if (prompt.content.length > 0) {
        composer.cursorOffset = 0;
        composer.insertComposerText(`${prompt.content}\n`);
    }
    composer.cursorOffset = composer.plainText.length;
    for (const id of prompt.attachmentIds ?? []) {
        const requestId = randomUUID();
        draft.pendingImages.push({ requestId, id });
        composer.attachImageChip(requestId);
    }
    focusActiveSurface(rt);
    renderState(rt);
}
