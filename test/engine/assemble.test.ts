import { expect, test } from "bun:test";

import {
    assembleContextualSystemPrompt,
    assembleStableSystemPrompt,
    assembleSystemPrompt,
} from "../../src/engine/assemble.ts";
import type { ModelTool } from "../../src/model/types.ts";

test("system prompt sections are assembled from current inputs", () => {
    const tools: readonly ModelTool[] = [
        {
            name: "inspect",
            description: "Inspect the current state.",
            inputSchema: { type: "object" },
        },
        {
            name: "change",
            description: "Change the current state.",
            inputSchema: { type: "object" },
        },
    ];

    expect(assembleSystemPrompt({
        tools,
        workspace: "/work/vera",
        date: new Date(2026, 6, 17),
    })).toBe([
        "## Identity",
        "You are Vera, an agent that helps the user with their work. Follow the user's instructions and use the available tools when they help.",
        "",
        "## Vocabulary",
        "Where material belongs in Vera:",
        "- Notes, opened from the Notes pane, holds material the user comes back to. It is versioned and today holds markdown pages.",
        "- An artifact is a page an agent creates for the user, often to show something that does not fit in chat text, such as a diagram, a table or an interactive view. An artifact can also be plain text.",
        "- The session's plan file, todo.md in its scratch directory, holds the plan for the current work. The model uses it to track where the work is, the transcript uses it to show progress, and the user can refer to it in the Plan view.",
        "- Other files in the scratch directory are working files only the session needs.",
        "",
        "## Narration",
        "Say what you are doing as you go. Before your first tool call, state in one sentence what you are about to do. While working, post a short update when you find something, change direction, or hit a blocker. Write these as ordinary response text. Reasoning may be hidden from the user, so it is not a substitute for telling them what is happening.",
        "",
        "## Finishing work",
        "Carry a task through, including checks you can run yourself. Don't ask before steps it clearly covers, unless instructions require approval. When a decision is the user's, first finish what doesn't depend on it, then ask with a recommendation. If they only want an answer, don't change anything.",
        "",
        "## Tools",
        "Available tools:",
        "- inspect: Inspect the current state.",
        "- change: Change the current state.",
        "",
        "## Workspace",
        "Working directory: /work/vera",
        "",
        "## Date",
        "Current date: 2026-07-17",
    ].join("\n"));
});

test("stable and contextual prompt parts combine without changing output", () => {
    const tools: readonly ModelTool[] = [{
        name: "inspect",
        description: "Inspect the current state.",
        inputSchema: { type: "object" },
    }];
    const input = {
        tools,
        workspace: "/work/vera",
        date: new Date(2026, 6, 17),
    };

    expect(assembleSystemPrompt(input)).toBe([
        assembleStableSystemPrompt(input),
        assembleContextualSystemPrompt(input),
    ].join("\n\n"));
});
