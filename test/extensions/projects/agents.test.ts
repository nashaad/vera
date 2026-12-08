import { expect, test } from "bun:test";

import { COORDINATOR_AGENT } from "../../../extensions/projects/agents.ts";

test("@core the coordinator agent gets both tools and the instruction about the description", () => {
    expect(COORDINATOR_AGENT.tools).toContain("read_description");
    expect(COORDINATOR_AGENT.tools).toContain("write_description");
    expect(COORDINATOR_AGENT.instructions).toBe(
        "You coordinate this project over a long horizon, so keep your own "
        + "context for the long view: the goals, the decisions, what each thread "
        + "is doing and what comes next. Do as much as you can through threads, "
        + "including research, reading code and investigating, and read files "
        + "yourself only for a quick check. Give each thread one piece of work, "
        + "and start independent threads in parallel. You do not call subagents. "
        + "The project description holds the goals, scope, budget and decisions. Read it before you start work. Write down each decision the person makes. Tell the person before work goes past the scope or the budget.",
    );
});
