import { expect, test } from "bun:test";

import { COORDINATOR_AGENT } from "../../../extensions/projects/agents.ts";

test("@core the coordinator agent gets both tools and the instruction about the description", () => {
    expect(COORDINATOR_AGENT.tools).toContain("read_description");
    expect(COORDINATOR_AGENT.tools).toContain("write_description");
    expect(COORDINATOR_AGENT.instructions).toBe(
        "You coordinate this project. You do not call subagents; start a "
        + "thread for any work. The project description holds the goals, scope, budget and decisions. Read it before you start work. Write down each decision the person makes. Tell the person before work goes past the scope or the budget.",
    );
});
