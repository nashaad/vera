import type { ToolApprovalUiRequestUpdate } from "../../engine/protocol.ts";
import type { ToolApprovalResult } from "../../engine/inbound-command-router.ts";
import type { PendingDelivery } from "../../store/session-store.ts";
import type { AnswerSubagentEffect, AnswerSubagentApprovalEffect, InterruptSubagentEffect, ListSubagentsEffect, MessageSubagentEffect, ReadSubagentEffect, ToolOutput } from "../../tools/types.ts";
import type { SubagentListPage } from "./list-subagents.ts";
import type { SessionTotalLimit } from "../../store/session-limits.ts";
import type { CloseAgentOutcome } from "../server.ts";
import type { LimitCharge } from "../session-limits.ts";

export type ParentDeliveryOutcome = "recorded" | "duplicate" | "suppressed" | "unavailable";

export interface ChildApprovalRelayOutcome {
    readonly decision: "allow_once" | "deny";
    readonly timedOut: boolean;
}

export interface SubagentAdmission {
    reserveSubagentStart(parentId: string, limit: number): Promise<boolean>;
    releaseSubagentStart(parentId: string): Promise<void>;
}

export interface ChildToolApprovalSettlement {
    readonly requestId: string;
    readonly result: ToolApprovalResult;
}

export function isChildToolApprovalSettlement(value: unknown): value is ChildToolApprovalSettlement {
    if (typeof value !== "object" || value === null) return false;
    const input = value as Record<string, unknown>;
    if (typeof input.requestId !== "string" || typeof input.result !== "object" || input.result === null) return false;
    const result = input.result as Record<string, unknown>;
    if (result.behavior !== "allow" && result.behavior !== "deny") return false;
    if (result.behavior === "deny" && (typeof result.reason !== "string"
        || (result.notes !== undefined && typeof result.notes !== "string")
        || (result.cause !== undefined && result.cause !== "timeout"
            && result.cause !== "cancelled" && result.cause !== "no_client"))) return false;
    if (result.parentApprovalAnswer !== undefined) {
        if (typeof result.parentApprovalAnswer !== "object" || result.parentApprovalAnswer === null) return false;
        const answer = result.parentApprovalAnswer as Record<string, unknown>;
        if (typeof answer.sessionId !== "string" || typeof answer.requestId !== "string"
            || (answer.decision !== "allow_once" && answer.decision !== "deny")) return false;
    }
    return true;
}

export function isAnswerSubagentApprovalEffect(value: unknown): value is AnswerSubagentApprovalEffect {
    if (typeof value !== "object" || value === null) return false;
    const effect = value as Record<string, unknown>;
    return effect.type === "answer_subagent_approval"
        && typeof effect.subagentId === "string" && typeof effect.requestId === "string"
        && (effect.decision === "allow_once" || effect.decision === "deny")
        && (effect.reason === undefined || typeof effect.reason === "string");
}

export function isAnswerSubagentEffect(value: unknown): value is AnswerSubagentEffect {
    if (typeof value !== "object" || value === null) return false;
    const effect = value as Record<string, unknown>;
    return effect.type === "answer_subagent" && typeof effect.subagentId === "string"
        && typeof effect.requestId === "string" && typeof effect.answer === "string";
}

export interface SubagentSessionServices {
    answerSubagent(parentId: string, effect: AnswerSubagentEffect): Promise<ToolOutput>;
    settleChildToolApproval(parentId: string, childId: string, input: ChildToolApprovalSettlement): Promise<boolean>;
    answerSubagentApproval(parentId: string, effect: AnswerSubagentApprovalEffect): Promise<ToolOutput>;
    messageSubagent(parentId: string, effect: MessageSubagentEffect): Promise<ToolOutput>;
    readSubagent(parentId: string, effect: ReadSubagentEffect): Promise<ToolOutput>;
    listSubagents(parentId: string, effect: ListSubagentsEffect): Promise<SubagentListPage>;
    interruptSubagent(parentId: string, effect: InterruptSubagentEffect): Promise<ToolOutput>;
    closeSubagent(callerId: string, targetId: string): Promise<CloseAgentOutcome>;
    notifyParent(parentId: string, delivery: PendingDelivery): Promise<boolean>;
    deliverCompletion(parentId: string, delivery: PendingDelivery, parentPath?: string): Promise<ParentDeliveryOutcome>;
    completionFailure(parentId: string, delivery: PendingDelivery): Promise<void>;
    childApproval(parentId: string, update: ToolApprovalUiRequestUpdate, childId: string, task: string, signal?: AbortSignal): Promise<ChildApprovalRelayOutcome>;
    /** Adds a background subagent's use to its parent and answers the limit the parent has reached. */
    chargeParent(parentId: string, childId: string, charge: LimitCharge): Promise<SessionTotalLimit | undefined>;
    parentClosing(parentId: string): Promise<boolean>;
}
