import type { AnswerSubagentEffect, AskParentEffect, ToolOutput } from "../../tools/types.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { notifyParent } from "./subagent-endpoint.ts";
import { subagentAgentName } from "./subagent.ts";

const QUESTION_TIMEOUT_TEXT = "No answer within five minutes. Continue on a stated assumption, or finish and report the open question. Your parent may still reply later.";

function result(value: object, isError = false): ToolOutput {
    return { kind: "output", isError, output: JSON.stringify(value) };
}

export async function localAskParent(reg: AgentRegistry, childId: string, effect: AskParentEffect, signal: AbortSignal): Promise<ToolOutput> {
    if (typeof effect.question !== "string" || effect.question.trim().length === 0) return result({ error: "invalid_input" }, true);
    const child = reg.agents.get(childId);
    if (child === undefined || child.kind !== "background" || child.parentId === undefined) {
        return result({ error: "not_available" }, true);
    }
    if (reg.childQuestions.has(childId)) return result({ error: "question_already_open" }, true);
    const cancel = new AbortController();
    const wait = reg.childQuestions.start(childId, effect.question, AbortSignal.any([signal, cancel.signal]));
    if (wait === undefined) return result({ error: "not_available" }, true);
    if (signal.aborted) return result({ error: "cancelled" }, true);
    const agentName = subagentAgentName(child.store);
    const delivery = {
        id: `attention:${childId}:${wait.request.requestId}`,
        sourceAgentId: childId,
        kind: "attention" as const,
        content: `Subagent ${childId} asks (request ${wait.request.requestId}): ${effect.question} Use answer_subagent to answer.`,
        ...(agentName === undefined ? {} : { agentName }),
    };
    let published = false;
    try {
        published = reg.subagentSessions === undefined
            ? await notifyParent(reg, child.parentId, delivery)
            : await reg.subagentSessions.notifyParent(child.parentId, delivery);
    } catch {
        published = false;
    }
    if (!published) {
        cancel.abort();
        return result({ error: "parent_unavailable" }, true);
    }
    const outcome = await wait.outcome;
    if (outcome.kind === "answer") return result({ answer: outcome.answer });
    if (outcome.kind === "timeout") return { kind: "output", isError: true, output: QUESTION_TIMEOUT_TEXT };
    return result({ error: "cancelled" }, true);
}

export async function localAnswerSubagent(reg: AgentRegistry, parentId: string, effect: AnswerSubagentEffect): Promise<ToolOutput> {
    if (typeof effect.subagentId !== "string" || typeof effect.requestId !== "string" || typeof effect.answer !== "string") {
        return result({ error: "invalid_input" }, true);
    }
    if (reg.childQuestions.answer(parentId, effect.subagentId, effect.requestId, effect.answer)) {
        return result({ status: "answered" });
    }
    const status = reg.childQuestions.lastStatus(parentId, effect.subagentId, effect.requestId);
    return status === undefined ? result({ error: "not_found" }, true) : result({ status });
}
