import type { ToolApprovalResult } from "../../engine/inbound-command-router.ts";
import type { AnswerSubagentApprovalEffect, ToolOutput } from "../../tools/types.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { childApprovalRelay } from "./approval-relay.ts";
import { isDirectAsyncChild } from "./child-ownership.ts";
import { settleChildToolApproval } from "./subagent-endpoint.ts";
import { parentMayAllowChildApproval } from "./support.ts";

function output(status: string, isError = false): ToolOutput {
    return { kind: "output", output: JSON.stringify({ status }), isError };
}

export async function localAnswerSubagentApproval(reg: AgentRegistry, parentId: string, effect: AnswerSubagentApprovalEffect): Promise<ToolOutput> {
    if ((effect.decision !== "allow_once" && effect.decision !== "deny")
        || (effect.reason !== undefined && (typeof effect.reason !== "string" || effect.decision !== "deny" || Buffer.byteLength(effect.reason, "utf8") > 4096))) {
        return output("invalid_input", true);
    }
    const parent = reg.agents.get(parentId);
    if (parent === undefined || parent.agent.closed || parent.agent.failed) return output("not_found", true);
    const child = reg.agents.get(effect.subagentId);
    if (child !== undefined && !isDirectAsyncChild(parentId, child.kind, child.parentId)) return output("not_found", true);
    const relay = childApprovalRelay(reg, parentId, effect.subagentId, effect.requestId);
    if (relay === undefined) return output("not_found", true);
    if (!relay.router.ownsUiRequest(relay.parentRequestId)) return output("not_found", true);
    if (effect.decision === "allow_once" && !parentMayAllowChildApproval(parent, relay.request)) return output("forbidden", true);
    const parentApprovalAnswer = { sessionId: parentId, requestId: effect.requestId, decision: effect.decision };
    const result: ToolApprovalResult = effect.decision === "allow_once"
        ? { behavior: "allow", parentApprovalAnswer }
        : { behavior: "deny", reason: effect.reason ?? "", parentApprovalAnswer };
    const settled = reg.subagentSessions !== undefined
        ? await reg.subagentSessions.settleChildToolApproval(parentId, effect.subagentId, { requestId: effect.requestId, result })
        : await settleChildToolApproval(reg, parentId, effect.subagentId, { requestId: effect.requestId, result });
    return settled ? output("answered") : output("not_found", true);
}
