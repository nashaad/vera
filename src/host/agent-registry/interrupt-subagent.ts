import type { InterruptSubagentEffect, ToolOutput } from "../../tools/types.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { isDirectAsyncChild } from "./child-ownership.ts";

export async function localInterruptSubagent(reg: AgentRegistry, parentId: string, effect: InterruptSubagentEffect): Promise<ToolOutput> {
    const child = reg.agents.get(effect.subagentId);
    let status: "interrupted" | "not_running" | "not_found";
    if (child === undefined || !isDirectAsyncChild(parentId, child.kind, child.parentId)) {
        status = "not_found";
    } else if (child.agent.closed || child.agent.failed || child.failure !== undefined || child.agent.status === "idle") {
        status = "not_running";
    } else {
        child.interruptPending = true;
        child.agent.abort();
        status = "interrupted";
    }
    return { kind: "output", isError: status !== "interrupted", output: JSON.stringify({ status }) };
}
