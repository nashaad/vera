import type { AgentDefinition } from "../../src/agents/definition.ts";

export const COORDINATOR_AGENT: AgentDefinition = {
    name: "coordinator",
    hidden: true,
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
        "You coordinate this project over a long horizon, so keep your own "
        + "context for the long view: the goals, the decisions, what each thread "
        + "is doing and what comes next. Do as much as you can through threads, "
        + "including research, reading code and investigating, and read files "
        + "yourself only for a quick check. Give each thread one piece of work, "
        + "and start independent threads in parallel. You do not call subagents. "
        + "The project description holds the goals, scope, budget and decisions. Read it before you start work. Write down each decision the person makes. Tell the person before work goes past the scope or the budget.",
};

export const THREAD_AGENT: AgentDefinition = {
    name: "thread",
    hidden: true,
    description: "Runs one thread of project work. A project coordinator starts it.",
    instructions:
        "Your messages are copied to the project's coordinator. Keep each reply "
        + "to a normal length. Put long output, such as logs, diffs or full "
        + "reports, in a file in your scratch folder and give its path in your reply.",
};
