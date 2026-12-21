import type { RegisteredTool } from "./types.ts";

export const agentRosterTool: RegisteredTool = {
    group: "peers",
    placement: "internal",
    parallel: true,
    effectType: "agent_roster",
    permissionOperation: "agent.roster",
    definition: {
        name: "agent_roster",
        description: [
            "Return your own participant ID and list the other vera participants",
            "in the current workspace, including ones parked in the last 10 days",
            "(live: false), which agent_send can still reach. self_participant_id",
            "is always the caller; participants never includes the caller.",
            "The compact default returns the identity and status needed for",
            "messaging. Match what the user calls a conversation against",
            "name and title; if more than one matches, ask the user.",
            "Set details to true only when the full",
            "resident-session and repository diagnostics are needed.",
        ].join(" "),
        inputSchema: {
            type: "object",
            properties: {
                details: {
                    type: "boolean",
                    description: "Include full repository and session diagnostics.",
                },
            },
            additionalProperties: false,
        },
    },
    async execute(input) {
        return {
            kind: "effect",
            effect: { type: "agent_roster", details: input.details === true },
        };
    },
};
