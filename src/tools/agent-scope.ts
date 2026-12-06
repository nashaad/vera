import type { RegisteredTool } from "./types.ts";

// A tool with an `agents` list is offered and run only by those agents.
export function toolOpenToAgent(tool: RegisteredTool, agentName: string | undefined): boolean {
    return tool.agents === undefined || (agentName !== undefined && tool.agents.includes(agentName));
}
