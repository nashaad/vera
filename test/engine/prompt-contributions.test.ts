import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    ResidentAgent,
    ResidentAgentClosedError,
} from "../../src/host/resident-agent.ts";
import { runHeadlessLoop } from "../../src/engine/run-turn.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelRequest,
} from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

import {
    collectBuiltInPromptContributions,
    DEFAULT_PROMPT_CONTRIBUTION_ORDER,
    promptContributionMetadata,
    validatePromptContributionOrder,
} from "../../src/engine/prompt-contributions.ts";
import type { RuleSnapshot } from "../../src/engine/rules.ts";

test("built-in prompt contributors return attributed plain data in order", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: {
            files: [{
                path: "/work/vera/AGENTS.md",
                name: "AGENTS.md",
                content: "Keep changes small.",
                bytes: 19,
                sha256: "abc123",
            }],
            warnings: [],
        },
    });

    expect(contributions.map(({ id, owner, target, title }) => ({
        id,
        owner,
        target,
        title,
    }))).toEqual([
        { id: "core.identity", owner: "core", target: "stable", title: "Identity" },
        { id: "core.vocabulary", owner: "core", target: "stable", title: "Vocabulary" },
        { id: "core.narration", owner: "core", target: "stable", title: "Narration" },
        { id: "core.finishing", owner: "core", target: "stable", title: "Finishing work" },
        { id: "core.tools", owner: "core", target: "stable", title: "Tools" },
        { id: "core.workspace", owner: "core", target: "stable", title: "Workspace" },
        { id: "core.date", owner: "core", target: "contextual", title: "Date" },
        {
            id: "core.project-instructions",
            owner: "core",
            target: "contextual",
            title: "Repo instructions",
        },
    ]);
    expect(contributions.every((contribution) =>
        typeof contribution.content === "string"
    )).toBe(true);
});

test("an empty optional contribution does not disturb built-in order", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
    });

    expect(contributions.map((contribution) => contribution.id)).toEqual([
        "core.identity",
        "core.vocabulary",
        "core.narration",
        "core.finishing",
        "core.tools",
        "core.workspace",
        "core.date",
    ]);
});

test("subagent guidance prefers waiting and explains the child's context", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [{
            name: "subagent",
            description: "Launch a focused subagent.",
            inputSchema: { type: "object", properties: {} },
        }],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
    });
    const subagents = contributions.find((contribution) =>
        contribution.id === "core.subagents"
    );
    expect(subagents?.content).toContain("Work directly by default.");
    expect(subagents?.content).toContain(
        "use subagent and wait for its result; independent subagent calls can run in parallel.",
    );
    expect(subagents?.content).toContain(
        "Use async_subagent only when you have substantial independent work to continue while the child runs and can proceed without its answer.",
    );
    expect(subagents?.content).toContain(
        "The child starts with only the description you pass; it cannot see this conversation.",
    );
});

test("a subagent is told not to start another subagent", () => {
    const tools = [{
        name: "subagent",
        description: "Launch a focused subagent.",
        inputSchema: { type: "object", properties: {} },
    }];
    const parent = collectBuiltInPromptContributions({
        tools,
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
    }).find((contribution) => contribution.id === "core.subagents");
    const child = collectBuiltInPromptContributions({
        tools,
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
        isSubagent: true,
    }).find((contribution) => contribution.id === "core.subagents");
    expect(parent?.content).not.toContain("A subagent should not start another subagent.");
    expect(child?.content).toContain(
        "A subagent should not start another subagent. Do the work yourself or report back to your parent.",
    );
});

test("prompt contribution metadata records final order, bytes, and hashes", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
    });
    const metadata = promptContributionMetadata(contributions);

    expect(metadata.map(({ id, order }) => ({ id, order }))).toEqual([
        { id: "core.identity", order: 0 },
        { id: "core.vocabulary", order: 1 },
        { id: "core.narration", order: 2 },
        { id: "core.finishing", order: 3 },
        { id: "core.tools", order: 4 },
        { id: "core.workspace", order: 5 },
        { id: "core.date", order: 6 },
    ]);
    expect(metadata.every((entry) => entry.bytes > 0)).toBe(true);
    expect(metadata.every((entry) => /^[a-f0-9]{64}$/.test(entry.sha256)))
        .toBe(true);
});

test("prompt contribution hashes cover the rendered heading", () => {
    const base = {
        id: "core.identity",
        owner: "core" as const,
        target: "stable" as const,
        content: "same content",
    };

    const first = promptContributionMetadata([{ ...base, title: "First" }]);
    const second = promptContributionMetadata([{ ...base, title: "Second" }]);

    expect(first[0]?.sha256).not.toBe(second[0]?.sha256);
    expect(first[0]?.bytes).not.toBe(second[0]?.bytes);
});

test("a scratch directory adds the scratchpad contribution after the workspace", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        scratchDir: "/tmp/vera/session-1",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
    });

    expect(contributions.map((contribution) => contribution.id)).toEqual([
        "core.identity",
        "core.vocabulary",
        "core.narration",
        "core.finishing",
        "core.tools",
        "core.workspace",
        "core.scratchpad",
        "core.date",
    ]);
    const scratchpad = contributions.find(
        (contribution) => contribution.id === "core.scratchpad",
    );
    expect(scratchpad?.target).toBe("stable");
    expect(scratchpad?.content).toContain("/tmp/vera/session-1");
    expect(scratchpad?.content).toContain(
        "check items off and strike them through as you go",
    );
});

const CHAT_FOLDER_PARAGRAPH = "This conversation has no repo folder. The working directory is its own folder, created empty when the conversation started, and the person sees its files only under Files. Keep anything they may want in it.";

test("the workspace contribution adds the chat folder paragraph only when flagged", () => {
    const base = {
        tools: [],
        workspace: "/chats/one.jsonl.files",
        scratchDir: "/tmp/vera/session-1",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
    };
    const content = (
        chatFolder: boolean | undefined,
        id: string,
    ) => collectBuiltInPromptContributions({
        ...base,
        ...(chatFolder === undefined ? {} : { chatFolder }),
    }).find((contribution) => contribution.id === id);

    const flagged = content(true, "core.workspace");
    expect(flagged?.target).toBe("stable");
    expect(flagged?.content).toBe(
        `Working directory: /chats/one.jsonl.files\n\n${CHAT_FOLDER_PARAGRAPH}`,
    );
    expect(content(false, "core.workspace")?.content)
        .toBe("Working directory: /chats/one.jsonl.files");
    expect(content(undefined, "core.workspace")?.content)
        .toBe("Working directory: /chats/one.jsonl.files");
    expect(content(true, "core.scratchpad")?.content)
        .toBe(content(undefined, "core.scratchpad")?.content);
});

const NOTES_PARAGRAPH = "The person may want to keep notes from this conversation. When it would help (documents were shared, a decision was settled, a topic keeps coming back), offer once, in one sentence, and ask where they keep notes, such as a notes app they already use or a folder. Do not offer again if they decline or ignore it. Keep the notes where they say, one page per topic, current as the conversation goes on. If your tools cannot write there, say so. If they have nowhere in mind, use a notes/ folder in the working directory with an index.md that links the pages.";

test("the notes contribution is stable, in the validated order, and present only when the offer is on", () => {
    const base = {
        tools: [],
        workspace: "/work/vera",
        scratchDir: "/tmp/vera/session-1",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
    };
    const ids = (notesOffer: boolean | undefined): readonly string[] =>
        collectBuiltInPromptContributions({
            ...base,
            ...(notesOffer === undefined ? {} : { notesOffer }),
        }).map((contribution) => contribution.id);

    const on = collectBuiltInPromptContributions({ ...base, notesOffer: true });
    const notes = on.find((contribution) => contribution.id === "core.notes");
    expect(notes).toEqual({
        id: "core.notes",
        owner: "core",
        target: "stable",
        title: "Notes",
        content: NOTES_PARAGRAPH,
    });
    expect(NOTES_PARAGRAPH.split(/\s+/).length).toBeLessThan(120);
    expect(ids(true)).toContain("core.notes");
    expect(ids(false)).not.toContain("core.notes");
    expect(ids(undefined)).not.toContain("core.notes");
    expect(ids(true).filter((id) => id !== "core.notes")).toEqual([...ids(undefined)]);

    const stableIds = on.filter((entry) => entry.target === "stable").map((entry) => entry.id);
    expect(stableIds.indexOf("core.notes")).toBe(stableIds.indexOf("core.scratchpad") + 1);
    expect(on.findIndex((entry) => entry.id === "core.notes"))
        .toBeLessThan(on.findIndex((entry) => entry.id === "core.date"));
    expect(DEFAULT_PROMPT_CONTRIBUTION_ORDER).toContain("core.notes");
    expect(() => validatePromptContributionOrder(DEFAULT_PROMPT_CONTRIBUTION_ORDER)).not.toThrow();
});

test("a configured order places the notes contribution, and may not leave it out or put it after the contextual band", () => {
    const moved = DEFAULT_PROMPT_CONTRIBUTION_ORDER.filter((id) => id !== "core.notes");
    moved.splice(moved.indexOf("core.workspace"), 0, "core.notes");
    expect(() => validatePromptContributionOrder(moved)).not.toThrow();
    const rendered = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
        notesOffer: true,
        contributionOrder: moved,
    }).map((entry) => entry.id);
    expect(rendered.indexOf("core.notes")).toBeLessThan(rendered.indexOf("core.workspace"));

    expect(() => validatePromptContributionOrder(moved.filter((id) => id !== "core.notes")))
        .toThrow(/leaves out: core\.notes/);
    expect(() => validatePromptContributionOrder([
        ...moved.filter((id) => id !== "core.notes"),
        "core.notes",
    ])).toThrow(/core\.notes after core\./);
});

test("disabled contribution ids are omitted from both targets", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        scratchDir: "/tmp/vera/session-1",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
        disabledContributions: ["core.scratchpad", "core.date"],
    });

    expect(contributions.map((contribution) => contribution.id)).toEqual([
        "core.identity",
        "core.vocabulary",
        "core.narration",
        "core.finishing",
        "core.tools",
        "core.workspace",
    ]);
});

test("the scratch directory's contents never reach the system prompt", async () => {
    const scratchDir = await mkdtemp(join(tmpdir(), "vera-scratch-prompt-"));
    try {
        await Bun.write(join(scratchDir, "todo.md"), "- [ ] polish the cannon\n");
        const contributions = collectBuiltInPromptContributions({
            tools: [],
            workspace: "/work/vera",
            scratchDir,
            date: new Date(2026, 6, 29),
            projectInstructions: { files: [], warnings: [] },
        });
        expect(contributions.map((entry) => entry.id)).not.toContain(
            "core.scratchpad-state",
        );
        expect(contributions.map((entry) => entry.content).join("\n"))
            .not.toContain("polish the cannon");
    } finally {
        await rm(scratchDir, { recursive: true, force: true });
    }
});

test("a saved order naming the retired scratch state section still loads", () => {
    const withRetired = [...DEFAULT_PROMPT_CONTRIBUTION_ORDER, "core.scratchpad-state"];
    expect(() => validatePromptContributionOrder(withRetired)).not.toThrow();
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 29),
        projectInstructions: { files: [], warnings: [] },
        contributionOrder: withRetired,
    });
    expect(contributions.map((entry) => entry.id)).toContain("core.identity");
});

test("the vocabulary section says where material belongs", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 29),
        projectInstructions: { files: [], warnings: [] },
    });
    const vocabulary = contributions.find((entry) => entry.id === "core.vocabulary");
    expect(vocabulary?.target).toBe("stable");
    expect(vocabulary?.content).toBe(
        [
            "Where material belongs in Vera:",
            "- Notes, opened from the Notes pane, holds material the user comes back to. It is versioned and today holds markdown pages.",
            "- An artifact is a page an agent creates for the user, often to show something that does not fit in chat text, such as a diagram, a table or an interactive view. An artifact can also be plain text.",
            "- The session's plan file, todo.md in its scratch directory, holds the plan for the current work. The model uses it to track where the work is, the transcript uses it to show progress, and the user can refer to it in the Plan view.",
            "- Other files in the scratch directory are working files only the session needs.",
        ].join("\n"),
    );
});

test("a saved order from before the vocabulary section gets it after identity", () => {
    const saved = DEFAULT_PROMPT_CONTRIBUTION_ORDER.filter((id) => id !== "core.vocabulary");
    expect(() => validatePromptContributionOrder(saved)).not.toThrow();
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 29),
        projectInstructions: { files: [], warnings: [] },
        contributionOrder: saved,
    });
    expect(contributions.slice(0, 3).map((entry) => entry.id)).toEqual([
        "core.identity",
        "core.vocabulary",
        "core.narration",
    ]);
});

test("a saved order from before the finishing section gets it before tools", () => {
    const saved = DEFAULT_PROMPT_CONTRIBUTION_ORDER.filter((id) => id !== "core.finishing");
    expect(() => validatePromptContributionOrder(saved)).not.toThrow();
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 29),
        projectInstructions: { files: [], warnings: [] },
        contributionOrder: saved,
    });
    expect(contributions.slice(2, 5).map((entry) => entry.id)).toEqual([
        "core.narration",
        "core.finishing",
        "core.tools",
    ]);
});

test("owner-provided contextual contributions append after core context", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/repo",
        date: new Date("2026-08-10T12:00:00Z"),
        additionalContextualContributions: [{
            id: "host.skills",
            owner: "host",
            target: "contextual",
            title: "Skills",
            content: "- consult",
        }],
    });

    expect(contributions.at(-1)).toEqual({
        id: "host.skills",
        owner: "host",
        target: "contextual",
        title: "Skills",
        content: "- consult",
    });
});

test("owner-provided contributions cannot collide or enter the stable prefix", () => {
    const input = {
        tools: [],
        workspace: "/repo",
        date: new Date("2026-08-10T12:00:00Z"),
    };
    expect(() => collectBuiltInPromptContributions({
        ...input,
        additionalContextualContributions: [{
            id: "core.date",
            owner: "host",
            target: "contextual",
            title: "Collision",
            content: "bad",
        }],
    })).toThrow("Duplicate prompt contribution id");
    expect(() => collectBuiltInPromptContributions({
        ...input,
        additionalContextualContributions: [{
            id: "host.stable",
            owner: "host",
            target: "stable",
            title: "Stable injection",
            content: "bad",
        }],
    })).toThrow("attributed contextual text");
});

test("a configured order renders the contributions in that order", () => {
    const reordered = [...DEFAULT_PROMPT_CONTRIBUTION_ORDER];
    const memory = reordered.indexOf("core.memory");
    const instructions = reordered.indexOf("core.project-instructions");
    reordered[memory] = "core.project-instructions";
    reordered[instructions] = "core.memory";

    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: {
            files: [{
                path: "/work/vera/AGENTS.md",
                name: "AGENTS.md",
                content: "Keep changes small.",
                bytes: 19,
                sha256: "abc123",
            }],
            warnings: [],
        },
        memory: {
            files: [],
            warnings: [],
            loadedTopics: [],
            recommendations: [],
        },
        contributionOrder: reordered,
    });

    const ids = contributions.map((contribution) => contribution.id);
    expect(ids.indexOf("core.memory")).toBeLessThan(
        ids.indexOf("core.project-instructions"),
    );
});

test("an order that leaves a contribution out is refused", () => {
    expect(() =>
        validatePromptContributionOrder(
            DEFAULT_PROMPT_CONTRIBUTION_ORDER.filter((id) =>
                id !== "core.memory"
            ),
        )
    ).toThrow(/leaves out: core\.memory/);
});

test("an order naming a contribution that does not exist is refused", () => {
    expect(() =>
        validatePromptContributionOrder([
            ...DEFAULT_PROMPT_CONTRIBUTION_ORDER,
            "core.invented",
        ])
    ).toThrow(/do not exist: core\.invented/);
});

test("an order repeating a contribution is refused", () => {
    expect(() =>
        validatePromptContributionOrder([
            ...DEFAULT_PROMPT_CONTRIBUTION_ORDER,
            "core.memory",
        ])
    ).toThrow(/repeats: core\.memory/);
});

test("an order not starting with the identity is refused", () => {
    const moved = DEFAULT_PROMPT_CONTRIBUTION_ORDER.filter((id) =>
        id !== "core.identity"
    );
    expect(() =>
        validatePromptContributionOrder([moved[0]!, "core.identity", ...moved.slice(1)])
    ).toThrow(/must start with core\.identity/);
});

test("an order putting a stable contribution after a contextual one is refused", () => {
    const withoutWorkspace = DEFAULT_PROMPT_CONTRIBUTION_ORDER.filter((id) =>
        id !== "core.workspace"
    );
    expect(() =>
        validatePromptContributionOrder([...withoutWorkspace, "core.workspace"])
    ).toThrow(/every stable contribution renders before every contextual one/);
});

test("the default order is the order the build ships", () => {
    expect(validatePromptContributionOrder(DEFAULT_PROMPT_CONTRIBUTION_ORDER))
        .toBeUndefined();
    const withOrder = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
        contributionOrder: DEFAULT_PROMPT_CONTRIBUTION_ORDER,
    });
    const without = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: { files: [], warnings: [] },
    });
    expect(withOrder).toEqual(without);
});

test("the loop policy decides the order a real turn sends", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-prompt-order-"));
    const store = await SessionStore.create(join(root, "session.jsonl"), {
        sessionId: "order-session",
        cwd: root,
    });
    const requests: ModelRequest[] = [];
    const response: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "test", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
    const scripted = new FauxAdapter([response]);
    const resident = new ResidentAgent("order-session", root);
    const attachment = resident.attach();
    const loop = runHeadlessLoop(
        resident.engine,
        {
            stream(request) {
                requests.push(request);
                return scripted.stream(request);
            },
        },
        "test",
        undefined,
        { enabledToolEffects: ["spawn_subagent", "spawn_async_subagent"] },
        {
            sessionStore: store,
            readPolicy: () => ({
                promptContributionOrder: [
                    ...DEFAULT_PROMPT_CONTRIBUTION_ORDER.filter((id) =>
                        id !== "core.tools"
                    ),
                ].toSpliced(1, 0, "core.tools"),
            }),
        },
    );
    try {
        resident.sendPrompt("measure");
        while ((await attachment.receive()).type !== "turn_finished") {
            // Drain one bounded turn.
        }
        const prompt = requests[0]?.systemPrompt ?? "";
        expect(prompt.indexOf("## Tools"))
            .toBeLessThan(prompt.indexOf("## Narration"));
        expect(prompt).toContain("Work directly by default.");
        expect(prompt).toContain("use subagent and wait for its result");
        expect(prompt).toContain("Use async_subagent only when");
        expect(requests[0]?.tools?.find((tool) => tool.name === "subagent")
            ?.description).toContain("wait for it");
        expect(requests[0]?.tools?.find((tool) => tool.name === "async_subagent")
            ?.description).toContain("otherwise use subagent");
    } finally {
        attachment.detach();
        resident.close();
        await expect(loop).rejects.toBeInstanceOf(ResidentAgentClosedError);
        await rm(root, { recursive: true, force: true });
    }
});

function ruleSnapshot(): RuleSnapshot {
    return {
        rules: [
            {
                scope: "user",
                path: "/home/.vera/rules/tone.md",
                displayPath: "<home>/rules/tone.md",
                paths: [],
                body: "Write plainly.\n",
            },
            {
                scope: "project",
                path: "/work/vera/.vera/rules/engine.md",
                displayPath: ".vera/rules/engine.md",
                paths: [],
                body: "The engine never imports UI.\n",
            },
            {
                scope: "project",
                path: "/work/vera/.vera/rules/tui.md",
                displayPath: ".vera/rules/tui.md",
                paths: ["clients/tui/**"],
                body: "Pad the layout.\n",
            },
        ],
        warnings: [{ scope: "user", message: "<home>/rules/huge.md is larger than 128 KB, so it was skipped" }],
    };
}

test("always-on rules render either side of the repo instructions", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        projectInstructions: {
            files: [{
                path: "/work/vera/AGENTS.md",
                name: "AGENTS.md",
                content: "Keep changes small.",
                bytes: 19,
                sha256: "abc123",
            }],
            warnings: [],
        },
        rules: ruleSnapshot(),
    });

    expect(contributions.map((contribution) => contribution.id)).toEqual([
        "core.identity",
        "core.vocabulary",
        "core.narration",
        "core.finishing",
        "core.tools",
        "core.workspace",
        "core.date",
        "core.user-rules",
        "core.project-instructions",
        "core.project-rules",
    ]);
});

test("a path-scoped rule stays out of the system prompt", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        rules: ruleSnapshot(),
    });
    const repo = contributions.find((contribution) =>
        contribution.id === "core.project-rules"
    );
    expect(repo?.content).toBe(
        "### .vera/rules/engine.md\nThe engine never imports UI.",
    );
    expect(repo?.content).not.toContain("Pad the layout.");
});

test("a rule loading warning reaches the scope it came from", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        rules: ruleSnapshot(),
    });
    const user = contributions.find((contribution) =>
        contribution.id === "core.user-rules"
    );
    expect(user?.content).toBe(
        "### <home>/rules/tone.md\nWrite plainly.\n\n"
            + "### Loading diagnostics\n"
            + "- <home>/rules/huge.md is larger than 128 KB, so it was skipped",
    );
});

test("no rules at all leaves both contributions out", () => {
    const contributions = collectBuiltInPromptContributions({
        tools: [],
        workspace: "/work/vera",
        date: new Date(2026, 6, 21),
        rules: { rules: [], warnings: [] },
    });
    expect(contributions.map((contribution) => contribution.id))
        .not.toContain("core.user-rules");
    expect(contributions.map((contribution) => contribution.id))
        .not.toContain("core.project-rules");
});
