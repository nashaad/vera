import type { ToolApprovalUiRequestUpdate } from "../../engine/protocol.ts";
import { SessionStore, type PendingDelivery } from "../../store/session-store.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { recordDeliveryAndNotify } from "../delivery-notifier.ts";
import type { SessionTotalLimit } from "../../store/session-limits.ts";
import type { LimitCharge } from "../session-limits.ts";
import type { ChildApprovalRelayOutcome, ChildToolApprovalSettlement, ParentDeliveryOutcome } from "./subagent-services.ts";
import { relayChildToolApproval } from "./subagent.ts";
import { isDirectAsyncChild } from "./child-ownership.ts";

export async function notifyParent(reg: AgentRegistry, parentId: string, delivery: PendingDelivery): Promise<boolean> {
    const parent = reg.agents.get(parentId);
    if (parent === undefined || parent.agent.closed || parent.agent.failed) return false;
    await recordDeliveryAndNotify(parent.store, parent.events, delivery);
    parent.agent.triggerDeliveryTurn();
    return true;
}

export async function chargeParent(reg: AgentRegistry, parentId: string, charge: LimitCharge): Promise<SessionTotalLimit | undefined> {
    const parent = reg.agents.get(parentId);
    return parent === undefined || parent.agent.closed ? undefined : parent.limits?.charge(charge);
}

export async function deliverCompletion(reg: AgentRegistry, parentId: string, delivery: PendingDelivery, parentPath?: string): Promise<ParentDeliveryOutcome> {
    const parent = reg.agents.get(parentId);
    if (parent === undefined) {
        if (parentPath === undefined) return "unavailable";
        const store = await SessionStore.open(parentPath);
        return await store.recordDelivery(delivery) ? "recorded" : "duplicate";
    }
    if (reg.closingCompletionRecipients.has(parent.store)) return "suppressed";
    const recorded = await recordDeliveryAndNotify(parent.store, parent.events, delivery);
    if (recorded && !parent.agent.closed && !parent.agent.failed) parent.agent.triggerDeliveryTurn();
    return recorded ? "recorded" : "duplicate";
}

export async function completionFailure(reg: AgentRegistry, parentId: string, delivery: PendingDelivery): Promise<void> {
    const parent = reg.agents.get(parentId);
    if (parent === undefined || parent.agent.closed) return;
    parent.events.emit({
        type: "task_notification", deliveryId: delivery.id, sourceAgentId: delivery.sourceAgentId,
        content: delivery.content, kind: "completion",
    });
}

export async function settleChildToolApproval(reg: AgentRegistry, parentId: string, childId: string, input: ChildToolApprovalSettlement): Promise<boolean> {
    const entry = reg.agents.get(childId);
    if (entry === undefined || entry.agent.closed || entry.agent.failed
        || !isDirectAsyncChild(parentId, entry.kind, entry.parentId)) return false;
    if (entry.workerOwnerRouter?.settleToolApproval(input.requestId, input.result) === true) return true;
    if (entry.worker !== undefined) return entry.worker.settleToolApproval(input);
    return entry.inbound?.settleToolApproval(input.requestId, input.result) ?? false;
}

export async function childApproval(reg: AgentRegistry, parentId: string, update: ToolApprovalUiRequestUpdate, childId: string, task: string, signal?: AbortSignal): Promise<ChildApprovalRelayOutcome> {
    const parent = reg.agents.get(parentId);
    return parent === undefined
        ? { decision: "deny", timedOut: false }
        : relayChildToolApproval(reg, parent, update, childId, task, signal);
}
