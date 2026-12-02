import { randomUUID } from "node:crypto";

import type { AgentUpdate } from "../../../src/engine/protocol.ts";
import { HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW } from "../../../src/host/capabilities.ts";
import type { TuiAgentClient } from "../agent-client.ts";
import { anyOverlayOpen, focusActiveSurface, renderState, reportConnectionError, showStatusNotice } from "../main.ts";
import { focusedAgentClient, focusedAgentState } from "./agents-dials.ts";
import type { TuiRuntime } from "./runtime.ts";
import { activeComposerContext, type TuiComposerContext } from "./composer-context.ts";

interface RecallOwner {
    readonly target: TuiAgentClient;
    readonly draft: TuiComposerContext;
}
const recallTargets = new WeakMap<TuiRuntime, RecallOwner>();
const deferredRecalls = new WeakMap<TuiRuntime, RecallOwner & { update: Extract<AgentUpdate, { type: "prompt_withdrawn" }> }>();

export function blockQueueRecallDeparture(rt: TuiRuntime, clients?: readonly TuiAgentClient[]): boolean {
    let pending = recallTargets.get(rt);
    let deferred = deferredRecalls.get(rt);
    if (pending !== undefined && !pending.draft.isCurrent()) {
        recallTargets.delete(rt);
        rt.pendingQueueRecall = undefined;
        pending = undefined;
    }
    if (deferred !== undefined && !deferred.draft.isCurrent()) {
        deferredRecalls.delete(rt);
        deferred = undefined;
    }
    if ((pending === undefined || (clients !== undefined && !clients.includes(pending.target)))
        && (deferred === undefined || (clients !== undefined && !clients.includes(deferred.target)))) return false;
    showStatusNotice(rt, deferred === undefined
        ? "Wait for the queued prompt to return before switching conversations"
        : "Return to the conversation to restore its queued prompt before closing it");
    return true;
}

// Takes over Up on an empty composer while a prompt is held; returns false so Up falls back to submitted-text history.
export function recallNewestQueuedPrompt(rt: TuiRuntime): boolean {
    const held = focusedAgentState(rt).queuedPrompts.some((prompt) => prompt.state === "held");
    if (
        !held
        || rt.pendingQueueRecall !== undefined
        || deferredRecalls.has(rt)
        || rt.sessionSwitchPending
        || anyOverlayOpen(rt)
        || rt.pendingImages.length > 0
    ) {
        return false;
    }
    const target = focusedAgentClient(rt);
    if (target.supportsHostCapability?.(HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW) === false) {
        showStatusNotice(rt, "Recalling a queued prompt needs the current resident host");
        return true;
    }
    const requestId = randomUUID();
    rt.pendingQueueRecall = requestId;
    recallTargets.set(rt, { target, draft: activeComposerContext(rt) });
    void target.send({ type: "withdraw_queued_prompt", requestId }).catch((error: unknown) => {
        if (rt.pendingQueueRecall !== requestId) return;
        rt.pendingQueueRecall = undefined;
        recallTargets.delete(rt);
        reportConnectionError(rt, error);
    });
    return true;
}

export function settleQueueRecall(rt: TuiRuntime, update: AgentUpdate, source: TuiAgentClient): void {
    const owner = recallTargets.get(rt);
    if (owner?.target !== source || rt.pendingQueueRecall === undefined) return;
    if (update.type === "notice" && (update.key === "queue_withdraw_empty" || update.key === "queue_withdraw_failed")) {
        rt.pendingQueueRecall = undefined;
        recallTargets.delete(rt);
        return;
    }
    if (update.type !== "prompt_withdrawn" || update.requestId !== rt.pendingQueueRecall) return;
    rt.pendingQueueRecall = undefined;
    recallTargets.delete(rt);
    if (!owner.draft.isCurrent()) return;
    if (focusedAgentClient(rt) !== source || activeComposerContext(rt) !== owner.draft) {
        deferredRecalls.set(rt, { ...owner, update });
        return;
    }
    restoreRecalledPrompt(rt, owner.draft, update);
}

export function cancelPendingQueueRecall(rt: TuiRuntime): void {
    rt.pendingQueueRecall = undefined;
    recallTargets.delete(rt);
}

export function flushDeferredQueueRecall(rt: TuiRuntime, target: TuiAgentClient): void {
    const deferred = deferredRecalls.get(rt);
    if (deferred === undefined || deferred.target !== target) return;
    if (!deferred.draft.isCurrent()) {
        deferredRecalls.delete(rt);
        return;
    }
    if (activeComposerContext(rt) !== deferred.draft) return;
    deferredRecalls.delete(rt);
    restoreRecalledPrompt(rt, deferred.draft, deferred.update);
}

function restoreRecalledPrompt(rt: TuiRuntime, draft: TuiComposerContext, update: Extract<AgentUpdate, { type: "prompt_withdrawn" }>): void {
    const composer = draft.composer;
    if (composer.plainText.length === 0) {
        composer.setComposerText(update.content);
    } else if (update.content.length > 0) {
        composer.cursorOffset = 0;
        composer.insertComposerText(`${update.content}\n`);
    }
    composer.cursorOffset = composer.plainText.length;
    for (const id of update.attachmentIds ?? []) {
        const requestId = randomUUID();
        draft.pendingImages.push({ requestId, id });
        composer.attachImageChip(requestId);
    }
    focusActiveSurface(rt);
    renderState(rt);
}
