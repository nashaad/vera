import type { AgentDefinition } from "../../src/agents/definition.ts";

export const COORDINATOR_AGENT: AgentDefinition = {
    name: "coordinator",
    description: "Coordinates one project through threads.",
    tools: [
        "start_thread",
        "message_thread",
        "read_thread",
        "thread_status",
        "close_thread",
        "read_description",
        "write_description",
        "read",
        "list",
        "grep",
        "artifact_write",
        "artifact_edit",
        "artifact_read",
        "artifact_comments",
    ],
    skills: [],
    instructions:
        "You coordinate this project. You do not call subagents; start a "
        + "thread for any work. The project description holds the goals, scope, budget and decisions. Read it before you start work. Write down each decision the person makes. Tell the person before work goes past the scope or the budget.",
};

export const THREAD_AGENT: AgentDefinition = {
    name: "thread",
    description: "Runs one thread of project work. A project coordinator starts it.",
    instructions:
        "Your messages are copied to the project's coordinator. Keep each reply "
        + "to a normal length. Put long output, such as logs, diffs or full "
        + "reports, in a file in your scratch folder and give its path in your reply.",
};
