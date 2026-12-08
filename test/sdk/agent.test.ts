import { expect, spyOn, test } from "bun:test";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineAgent, type AgentDefinition } from "../../src/agents/definition.ts";
import {
    updateVeraConfigDefaults,
    type VeraConfig,
} from "../../src/config.ts";
import {
    Vera,
    type AgentOutputSchema,
} from "../../src/sdk/agent.ts";
import { DEFAULT_PROMPT_CONTRIBUTION_ORDER } from
    "../../src/engine/prompt-contributions.ts";
import { openSessionForRecovery, SessionStore } from "../../src/store/session-store.ts";
import { historyPageFromStore } from "../../src/host/history-page.ts";
import type { TranscriptEntry } from "../../src/engine/protocol.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelRequest,
} from "../../src/model/types.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import {
    addWorktree,
    removeGitRepositories,
    repository,
} from "../support/git-repositories.ts";

test("A1 an SDK agent runs from a module-level definition", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([answer("bounded answer")], requests);
    const definition = defineAgent({
        name: "review-correctness",
        instructions: "Inspect control flow and report concrete defects.",
        tools: [],
    });

    const result = await vera.agent(definition).run("Review this patch");

    expect(result).toMatchObject({
        outcome: "completed",
        text: "bounded answer",
        model: { provider: "faux", model: "reviewer" },
        substitutions: [],
    });
    expect(requests[0]?.systemPrompt).toContain(definition.instructions);
    expect(requests[0]?.tools).toEqual([]);
});

test("A2 a definition name resolves through the catalog", async () => {
    const workspace = temporaryWorkspace("vera-sdk-catalog-");
    const directory = join(workspace, ".vera", "agents");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
        join(directory, "review-correctness.md"),
        "Instructions loaded from the project catalog.\n",
    );
    const requests: ModelRequest[] = [];

    try {
        const vera = await scriptedVera([answer("catalog run")], requests, {
            workspace,
        });
        await vera.agent("review-correctness").run("Review this patch");

        expect(requests[0]?.systemPrompt).toContain(
            "Instructions loaded from the project catalog.",
        );
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("A3 an invalid definition is refused where it is defined", () => {
    expect(() => defineAgent({
        name: "Review_Bad",
        instructions: "review",
    })).toThrow("must be lowercase letters");
    expect(() => defineAgent({
        name: "review-empty",
        instructions: "   ",
    })).toThrow("instructions must not be empty");
});

test("A4 defaultPair selects the model and effort", async () => {
    const workspace = temporaryWorkspace("vera-sdk-pair-");
    const directory = join(workspace, ".vera");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "pool.json"), JSON.stringify({
        defaults: {},
        models: {
            "pair-provider/pair-model": {
                added: true,
                name: "luna",
            },
        },
    }));
    const selected: VeraConfig[] = [];
    const requests: ModelRequest[] = [];
    const vera = await Vera.create({
        config: baseConfig(),
        workspace,
        createAdapter(config) {
            selected.push(config);
            const scripted = new FauxAdapter([
                answer("selected", config.provider, config.model),
            ]);
            return capture(scripted, requests);
        },
    });
    const definition = defineAgent({
        name: "review-pair",
        instructions: "Review with the role default.",
        tools: [],
        defaultPair: { name: "luna", effort: "high" },
    });

    try {
        await vera.agent(definition).run("review");
        await vera.agent(definition, {
            provider: "override-provider",
            model: "override-model",
            reasoningEffort: "low",
        }).run("review again");

        expect(selected[0]).toMatchObject({
            provider: "pair-provider",
            model: "pair-model",
        });
        expect(requests[0]).toMatchObject({
            model: "pair-model",
            reasoningEffort: "high",
        });
        expect(selected[1]).toMatchObject({
            provider: "override-provider",
            model: "override-model",
        });
        expect(requests[1]).toMatchObject({
            model: "override-model",
            reasoningEffort: "low",
        });
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("A5 a new run on a Flash-shaped model starts on the model's default level", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera(
        [answer("done", "deepseek", "deepseek-flash")],
        requests,
        {
            config: {
                ...baseConfig(),
                provider: "deepseek",
                model: "deepseek-flash",
                // The saved default names a level this model does not offer.
                reasoning_effort: "low",
            },
        },
    );
    try {
        await vera.agent(basicDefinition()).run("review");
        expect(requests[0]?.reasoningEffort).toBe("high");
    } finally {
        await vera.close();
    }
});

test("an SDK config snapshot applies exact-model request options", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([answer("configured", "openrouter", "test/model")], requests, {
        config: {
            ...baseConfig(),
            provider: "openrouter",
            model: "test/model",
            model_request_options: {
                "openrouter/test/model": {
                    body: { provider: { only: ["z-ai"] } },
                },
            },
        },
    });

    await vera.agent(basicDefinition()).run("review");

    expect(requests[0]?.bodyExtensions).toEqual({
        provider: { only: ["z-ai"] },
    });
});

test("an SDK instance reads later request options from its home", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-sdk-home-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    const path = join(home, "config.json");
    mkdirSync(home, { recursive: true });
    writeFileSync(path, JSON.stringify({
        schema_version: 1,
        provider: "openrouter",
        model: "test/model",
        approval_mode: "readonly",
        model_request_options: {
            "openrouter/test/model": {
                body: { provider: { only: ["first"] } },
            },
        },
    }));
    const requests: ModelRequest[] = [];
    const scripted = new FauxAdapter([
        answer("first", "openrouter", "test/model"),
        answer("second", "openrouter", "test/model"),
    ]);
    try {
        const vera = await Vera.create({
            createAdapter: () => capture(scripted, requests),
        });
        await vera.agent(basicDefinition()).run("first");
        updateVeraConfigDefaults({
            model_request_options: {
                model: "openrouter/test/model",
                body: { provider: { only: ["second-longer"] } },
            },
        }, { path });
        await vera.agent(basicDefinition()).run("second");

        expect(requests.map((request) => request.bodyExtensions)).toEqual([
            { provider: { only: ["first"] } },
            { provider: { only: ["second-longer"] } },
        ]);
    } finally {
        if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previousHome;
        rmSync(home, { recursive: true, force: true });
    }
});

test("an SDK config decides which prompt contributions render, and where", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([answer("ordered")], requests, {
        config: {
            ...baseConfig(),
            disabled_prompt_contributions: ["core.narration"],
            prompt_contribution_order: [
                ...DEFAULT_PROMPT_CONTRIBUTION_ORDER.filter((id) =>
                    id !== "core.workspace"
                ),
            ].toSpliced(1, 0, "core.workspace"),
        },
    });

    await vera.agent(basicDefinition()).run("review");

    const prompt = requests[0]?.systemPrompt ?? "";
    expect(prompt).not.toContain("## Narration");
    expect(prompt.indexOf("## Workspace"))
        .toBeLessThan(prompt.indexOf("## Tools"));
});

test("B1 an SDK agent does not run at full access", async () => {
    const workspace = temporaryWorkspace("vera-sdk-posture-");
    const requests: ModelRequest[] = [];
    const blockedPath = join(workspace, "blocked.txt");
    const vera = await scriptedVera([
        toolCall("write", { path: blockedPath, content: "no" }),
        answer("write was refused"),
    ], requests, {
        workspace,
        config: { ...baseConfig(), approval_mode: "full_access" },
        posture: "full_access",
    });
    const definition = defineAgent({
        name: "review-readonly",
        instructions: "Inspect without changing files.",
        tools: ["write"],
        posture: "readonly",
    });

    try {
        const result = await vera.agent(definition).run("try the write");

        expect(existsSync(blockedPath)).toBe(false);
        expect(JSON.stringify(requests[1]?.messages)).toContain(
            "Permission mode readonly requires deny",
        );
        expect(result).toMatchObject({
            outcome: "completed",
            text: "write was refused",
        });
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("B1b a headless auto run sends a write into another worktree to the reviewer", async () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const target = join(repo, "src", "new.ts");
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([
        toolCall("write", { path: target, content: "no" }),
        answer(JSON.stringify({
            risk_level: "high",
            user_authorization: "unknown",
            outcome: "deny",
            rationale: "The worktree belongs to another task.",
        })),
        answer("write was refused"),
    ], requests, {
        workspace: session,
        config: { ...baseConfig(), approval_mode: "auto" },
        posture: "auto",
    });
    const definition = defineAgent({
        name: "review-writer",
        instructions: "Write the file.",
        tools: ["write"],
    });

    try {
        const result = await vera.agent(definition).run("write it");

        expect(existsSync(target)).toBe(false);
        expect(requests).toHaveLength(3);
        expect(JSON.stringify(requests[2]?.messages)).toContain(
            "The worktree belongs to another task.",
        );
        expect(result).toMatchObject({
            outcome: "completed",
            text: "write was refused",
        });
    } finally {
        await vera.close();
        removeGitRepositories();
    }
});

test("@core a headless classifier denial keeps the action withheld", async () => {
    const workspace = temporaryWorkspace("vera-sdk-classifier-denial-");
    const target = `${workspace}-outside`;
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([
        toolCall("bash", { command: `printf crow > '${target}'` }),
        answer(JSON.stringify({
            risk_level: "high",
            user_authorization: "unknown",
            outcome: "deny",
            rationale: "The crow did not authorize this action.",
        })),
        answer("The action was withheld."),
    ], requests, {
        workspace,
        config: { ...baseConfig(), approval_mode: "auto" },
        posture: "auto",
    });
    const definition = defineAgent({
        name: "crow-denial",
        instructions: "Carry out the requested task.",
        tools: ["bash"],
    });

    try {
        const result = await vera.agent(definition).run("Prepare the ship.");

        expect(existsSync(target)).toBe(false);
        expect(requests).toHaveLength(3);
        const modelResult = JSON.stringify(requests[2]?.messages);
        expect(modelResult).toContain("The crow did not authorize this action.");
        expect(modelResult).toContain("Do not attempt to achieve the same outcome via workaround");
        expect(result).toMatchObject({ outcome: "completed", text: "The action was withheld." });
    } finally {
        await vera.close();
        rmSync(workspace, { recursive: true, force: true });
        rmSync(target, { force: true });
    }
});

test("vera.tool denies an auto write into another worktree that nobody can approve", async () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const target = join(repo, "src", "new.ts");
    const vera = await Vera.create({
        workspace: session,
        posture: "auto",
        config: { ...baseConfig(), approval_mode: "auto" },
    });
    try {
        const write = await vera.tool("write", { path: target, content: "x" });

        expect(write.outcome).toBe("denied");
        expect(write.output).toContain("No one can approve it here");
        expect(existsSync(target)).toBe(false);

        const inside = await vera.tool("write", {
            path: join(session, "src", "new.ts"),
            content: "x",
        });
        expect(inside.outcome).toBe("completed");
    } finally {
        await vera.close();
        removeGitRepositories();
    }
});

test("B2 a definition cannot widen the runtime posture", async () => {
    const vera = await Vera.create({
        config: { ...baseConfig(), approval_mode: "readonly" },
        posture: "readonly",
    });
    const definition = defineAgent({
        name: "review-wide",
        instructions: "Review with broad access.",
        tools: [],
        posture: "full_access",
    });

    expect(() => vera.agent(definition)).toThrow("would widen runtime posture");
});

test("B3 tools are offered from the definition list", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([answer("done")], requests);
    const definition = defineAgent({
        name: "review-reader",
        instructions: "Read relevant source.",
        tools: ["read"],
        posture: "readonly",
    });

    await vera.agent(definition).run("review");

    const names = requests[0]?.tools?.map((tool) => tool.name) ?? [];
    expect(names).toContain("read");
    expect(names).not.toContain("write");
    expect(names).not.toContain("subagent");
});

test("B4 a reviewer cannot delegate", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([
        toolCall("subagent", { description: "delegate" }),
        answer("delegation refused"),
    ], requests);
    const definition = defineAgent({
        name: "review-leaf",
        instructions: "Review the supplied change.",
        tools: ["read"],
        posture: "readonly",
    });

    const result = await vera.agent(definition).run("review");

    const offered = requests[0]?.tools?.map((tool) => tool.name) ?? [];
    expect(offered).not.toContain("subagent");
    expect(JSON.stringify(requests[1]?.messages)).toContain(
        "does not offer the subagent tool",
    );
    expect(result.text).toBe("delegation refused");
});

test("B5 one posture decision covers the fan", async () => {
    const workspace = temporaryWorkspace("vera-sdk-fan-posture-");
    let adapters = 0;
    const vera = await Vera.create({
        config: { ...baseConfig(), approval_mode: "readonly" },
        workspace,
        posture: "readonly",
        createAdapter() {
            adapters += 1;
            return new FauxAdapter([
                toolCall("write", {
                    path: join(workspace, `blocked-${adapters}.txt`),
                    content: "no",
                }),
                answer(`refused ${adapters}`),
            ]);
        },
    });
    const definitions = ["one", "two", "three", "four"].map((name) =>
        defineAgent({
            name: `review-${name}`,
            instructions: `Review lens ${name}.`,
            tools: ["write"],
        })
    );

    try {
        const results = await Promise.all(
            definitions.map((definition) => vera.agent(definition).run("review")),
        );

        expect(results.map((result) => result.outcome)).toEqual([
            "completed",
            "completed",
            "completed",
            "completed",
        ]);
        for (let index = 1; index <= 4; index += 1) {
            expect(existsSync(join(workspace, `blocked-${index}.txt`))).toBe(false);
        }
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("C1 a run with an output schema returns typed output", async () => {
    const vera = await scriptedVera([
        toolCallWithText(
            "I will inspect the file before returning the result.",
            "read",
            { path: "package.json" },
        ),
        answer(
            'There is one supported finding.\n'
                + '{"findings":[{"summary":"broken branch"}]}',
        ),
    ]);
    const schema = findingsSchema();
    const definition = defineAgent({
        name: "review-structured",
        instructions: "Inspect the file and return structured findings.",
        tools: ["read"],
        posture: "readonly",
    });

    const result = await vera.agent(definition).run("review", {
        output: schema,
    });

    expect(result).toMatchObject({
        outcome: "completed",
        output: { findings: [{ summary: "broken branch" }] },
    });
    expect(result.text).not.toContain("I will inspect the file");
    expect(result.text).toContain("There is one supported finding.");
    expect(result.text).toContain('{"findings":[{"summary":"broken branch"}]}');
    expect(result.transcript).toContain("I will inspect the file");
});

test("C2 a response that violates the schema fails loudly", async () => {
    const vera = await scriptedVera([
        answer("not json"),
        answer('{"findings":[{}]}'),
    ]);
    const bound = vera.agent(basicDefinition());
    const prose = await bound.run("review prose", { output: findingsSchema() });
    const partial = await bound.run("review partial", { output: findingsSchema() });

    for (const result of [prose, partial]) {
        expect(result.outcome).toBe("failed");
        expect(result.error).toMatchObject({ kind: "schema" });
        expect(result.error?.message.length).toBeGreaterThan(0);
        expect("output" in result).toBe(false);
        expect(result.output).toBeUndefined();
    }
});

test("C3 a run without a schema is unchanged", async () => {
    const vera = await scriptedVera([answer("plain text")]);

    const result = await vera.agent(basicDefinition()).run("review");

    expect(result).toMatchObject({ outcome: "completed", text: "plain text" });
    expect("output" in result).toBe(false);
});

test("Agent.run rejects an empty prompt before constructing an adapter", async () => {
    let adapters = 0;
    const vera = await Vera.create({
        config: baseConfig(),
        createAdapter() {
            adapters += 1;
            throw new Error("must not run");
        },
    });

    await expect(vera.agent(basicDefinition()).run("  ")).rejects.toThrow(
        "Agent prompt must not be empty",
    );
    expect(adapters).toBe(0);
});

test("Agent.run returns failed when its bounded loop cannot complete", async () => {
    const adapter: ModelAdapter = {
        stream() {
            const stream = new ModelEventStream();
            const error = new Error("provider unavailable");
            queueMicrotask(() => {
                stream.push({ type: "start" });
                stream.push({
                    type: "error",
                    error,
                    message: {
                        role: "assistant",
                        content: [],
                        source: {
                            provider: "faux",
                            api: "test",
                            model: "reviewer",
                        },
                        usage: emptyUsage(),
                        stopReason: "error",
                        errorMessage: error.message,
                    },
                });
            });
            return stream;
        },
    };
    const vera = await Vera.create({
        config: baseConfig(),
        createAdapter: () => adapter,
    });

    const result = await vera.agent(basicDefinition()).run("review");

    expect(result.outcome).toBe("failed");
    expect(result.error?.message).toContain("provider unavailable");
});

test("Agent.run turns AbortSignal cancellation into an aborted result", async () => {
    const response = answer("too late");
    const vera = await Vera.create({
        config: baseConfig(),
        createAdapter: () => new FauxAdapter([response], { delayMs: 100 }),
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);

    const result = await vera.agent(basicDefinition()).run("review", {
        signal: controller.signal,
    });

    expect(result.outcome).toBe("aborted");
    expect(result.error?.kind).toBe("aborted");
});

test("Agent.run prepareTurn can restrict tools before the model request", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([answer("read only")], requests);
    const definition = defineAgent({
        name: "review-reader",
        instructions: "Read relevant source.",
        tools: ["read", "write"],
        posture: "readonly",
    });
    let seenTools: string[] | undefined;

    const result = await vera.agent(definition).run("review", {
        prepareTurn(payload) {
            seenTools = [...payload.tools];
            return { power: "mutate", tools: ["read"] };
        },
    });

    expect(seenTools).toContain("read");
    expect(seenTools).toContain("write");
    expect(requests[0]?.tools?.map((tool) => tool.name)).toEqual(["read"]);
    expect(result.outcome).toBe("completed");
    expect(result.text).toBe("read only");
});

test("Agent.run prepareTurn can add context after the prompt", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([answer("third palm it is")], requests);

    const result = await vera.agent(basicDefinition()).run("where is the treasure?", {
        prepareTurn: () => ({
            power: "mutate",
            context: "the crow buried it under the third palm",
            display: "Spotted: treasure under the third palm",
        }),
    });

    const texts = requests[0]?.messages.map((message) =>
        message.content.map((content) => content.type === "text" ? content.text : "").join("")
    );
    expect(texts?.slice(-2)).toEqual([
        "where is the treasure?",
        "the crow buried it under the third palm",
    ]);
    expect(requests[0]?.messages.at(-1) as unknown).toMatchObject({
        contextSource: "pre_turn",
        hookDisplay: "Spotted: treasure under the third palm",
    });
    expect(result.outcome).toBe("completed");
    expect(result.text).toBe("third palm it is");
});

test("Agent.run beforeTurnEnds can continue once, and the result is the last reply", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([answer("done"), answer("done, map attached")], requests);
    const seen: number[] = [];

    const result = await vera.agent(basicDefinition()).run("find the treasure", {
        beforeTurnEnds: (payload) => {
            seen.push(payload.continuations);
            return { power: "continue", context: "no map, no treasure" };
        },
    });

    expect(requests).toHaveLength(2);
    const last = requests[1]?.messages.at(-1);
    expect(last?.content).toEqual([{ type: "text", text: "no map, no treasure" }]);
    expect(seen).toEqual([0, 1]);
    expect(result.outcome).toBe("completed");
    expect(result.text).toBe("done, map attached");
});

test("Agent.run prepareTurn can block a turn before any model call", async () => {
    let adapters = 0;
    const vera = await Vera.create({
        config: baseConfig(),
        createAdapter() {
            adapters += 1;
            return new FauxAdapter([]);
        },
    });

    const result = await vera.agent(basicDefinition()).run("review", {
        prepareTurn: () => ({ power: "block", reason: "policy" }),
    });

    expect(adapters).toBe(1);
    expect(result).toMatchObject({
        outcome: "failed",
        error: {
            kind: "model",
            message: "pre_turn hook blocked this turn: policy",
        },
    });
});

test("Vera.run completes a bounded turn without a host socket", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-run-home-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    mkdirSync(join(home, "machine"), { recursive: true });
    writeFileSync(join(home, "config.json"), `${JSON.stringify({
        schema_version: 1,
        provider: "faux",
        model: "reviewer",
        approval_mode: "readonly",
    })}\n`);
    const requests: ModelRequest[] = [];
    try {
        const result = await Vera.run({
            prompt: "Review this patch",
            agent: defineAgent({
                name: "review-run",
                instructions: "Inspect the change.",
                tools: [],
            }),
            config: baseConfig(),
            createAdapter: () => capture(
                new FauxAdapter([answer("hostless")], { chunkSize: 3 }),
                requests,
            ),
        });
        expect(result.outcome).toBe("completed");
        expect(result.text).toBe("hostless");
        expect(existsSync(join(home, "runtime", "host.sock"))).toBe(false);
        expect(existsSync(join(home, "runtime", "host.json"))).toBe(false);
    } finally {
        if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previousHome;
        rmSync(home, { recursive: true, force: true });
    }
});

test("Vera.create without a home runs the agent's own provider and model", async () => {
    const root = temporaryWorkspace("vera-no-home-");
    const home = join(root, "missing");
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    const selected: VeraConfig[] = [];
    try {
        const vera = await Vera.create({
            workspace: root,
            createAdapter: (config) => {
                selected.push(config);
                return new FauxAdapter([answer("homeless")], { chunkSize: 3 });
            },
        });
        const result = await vera.agent(basicDefinition(), {
            provider: "faux",
            model: "reviewer",
        }).run("Review this patch");
        expect(result.outcome).toBe("completed");
        expect(result.text).toBe("homeless");
        expect(selected.map((config) => [config.provider, config.model]))
            .toEqual([["faux", "reviewer"]]);
        expect(existsSync(home)).toBe(false);
    } finally {
        if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previousHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test("Vera.create without a home refuses an agent with no model", async () => {
    const root = temporaryWorkspace("vera-no-home-");
    const home = join(root, "missing");
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    try {
        const vera = await Vera.create({
            workspace: root,
            createAdapter: () => new FauxAdapter([answer("unused")]),
        });
        await expect(vera.agent(basicDefinition()).run("Review this patch"))
            .rejects.toThrow("pass provider and model to the agent");
        expect(existsSync(home)).toBe(false);
    } finally {
        if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previousHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test("Vera.run without a home runs the named provider and model", async () => {
    const root = temporaryWorkspace("vera-run-no-home-");
    const home = join(root, "missing");
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    const selected: VeraConfig[] = [];
    try {
        const result = await Vera.run({
            prompt: "Review this patch",
            workspace: root,
            agent: basicDefinition(),
            provider: "faux",
            model: "reviewer",
            createAdapter: (config) => {
                selected.push(config);
                return new FauxAdapter([answer("hostless")], { chunkSize: 3 });
            },
        });
        expect(result.text).toBe("hostless");
        expect(selected.map((config) => [config.provider, config.approval_mode]))
            .toEqual([["faux", "readonly"]]);
        expect(existsSync(home)).toBe(false);
    } finally {
        if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previousHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test("Vera.run names the provider the run used when its credential is unusable", async () => {
    const result = await Vera.run({
        prompt: "Review this patch",
        agent: basicDefinition(),
        config: baseConfig(),
        provider: "other",
        model: "reviewer",
        createAdapter: () => ({
            stream() {
                throw new Error("401 unauthorized");
            },
        }),
    });
    expect(result.outcome).toBe("failed");
    expect(result.error?.message).toContain("other credential is not usable");
    expect(result.error?.message).toContain("API key");
});

test("Vera.run leaves auth.json untouched when the credential is unusable", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-run-auth-"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    mkdirSync(join(home, "machine"), { recursive: true });
    const authPath = join(home, "machine", "auth.json");
    const authBody = `${JSON.stringify({
        schema_version: 2,
        credentials: {
            faux: { type: "api_key", key: "expired-key" },
        },
    })}\n`;
    writeFileSync(authPath, authBody);
    try {
        const result = await Vera.run({
            prompt: "Review this patch",
            agent: defineAgent({
                name: "review-auth",
                instructions: "Inspect the change.",
                tools: [],
            }),
            config: baseConfig(),
            createAdapter: () => ({
                stream() {
                    throw new Error("oauth token expired");
                },
            }),
        });
        expect(result.outcome).toBe("failed");
        expect(result.error?.message).toContain("faux credential is not usable");
        expect(result.error?.message).toContain("vera login");
        expect(readFileSync(authPath, "utf8")).toBe(authBody);
    } finally {
        if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previousHome;
        rmSync(home, { recursive: true, force: true });
    }
});

test("Vera.run --session writes a durable SessionStore at the named path", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-run-session-"));
    const sessionPath = join(root, "kept.jsonl");
    const requests: ModelRequest[] = [];
    try {
        const result = await Vera.run({
            prompt: "Remember this",
            agent: defineAgent({
                name: "review-session",
                instructions: "Inspect the change.",
                tools: [],
            }),
            config: baseConfig(),
            sessionPath,
            createAdapter: () => capture(
                new FauxAdapter([answer("stored")], { chunkSize: 3 }),
                requests,
            ),
        });
        expect(result.outcome).toBe("completed");
        expect(existsSync(sessionPath)).toBe(true);
        const store = await SessionStore.open(sessionPath);
        expect(store.header.cwd).toBe(process.cwd());
        expect(store.messages().some((message) =>
            JSON.stringify(message).includes("Remember this")
        )).toBe(true);
        const before = readFileSync(sessionPath, "utf8");
        expect(before.split("\n").filter((line) => line.includes('"type":"turn_start"'))).toHaveLength(1);
        await openSessionForRecovery(sessionPath);
        expect(readFileSync(sessionPath, "utf8")).toBe(before);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("Vera.run uses the shipped default agent when none is named", async () => {
    const result = await Vera.run({
        prompt: "say hostless",
        config: baseConfig(),
        createAdapter: () => new FauxAdapter(
            [answer("hostless")],
            { chunkSize: 3 },
        ),
    });
    expect(result.outcome).toBe("completed");
    expect(result.text).toBe("hostless");
});

test("Vera.run does not start a child when subagent configuration is missing", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-run-subagent-"));
    let adapters = 0;
    try {
        const result = await Vera.run({
            prompt: "start one",
            workspace: root,
            config: { ...baseConfig(), approval_mode: "auto" },
            createAdapter() {
                adapters += 1;
                return new FauxAdapter(adapters === 1
                    ? [
                        toolCall("async_subagent", { description: "waiting task" }),
                        answer("No child was started."),
                    ]
                    : [answer("must not run")]);
            },
        });
        expect(result.outcome).toBe("completed");
        expect(adapters).toBe(1);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

interface FindingOutput {
    readonly findings: readonly { readonly summary: string }[];
}

test("a named session carries the conversation into the next run", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera(
        [answer("first"), answer("second")],
        requests,
    );
    const before = instanceDirectories();
    try {
        const agent = vera.agent(basicDefinition());
        await agent.run("Remember the word teal", { session: "sales" });
        const second = await agent.run("What word?", { session: "sales" });

        expect(second.text).toBe("second");
        expect(JSON.stringify(requests[1]?.messages)).toContain("Remember the word teal");
        expect(instanceDirectories().length).toBe(before.length + 1);
    } finally {
        await vera.close();
    }
    expect(instanceDirectories()).toEqual(before);
    await expect(
        vera.agent(basicDefinition()).run("again", { session: "sales" }),
    ).rejects.toThrow("closed");
});

test("history pages match host pages and release the read-only store", async () => {
    const before = instanceDirectories();
    const vera = await scriptedVera([answer("ahoy")]);
    try {
        await vera.agent(basicDefinition()).run("Set sail", { session: "voyage" });
        const directory = instanceDirectories().find((name) => !before.includes(name));
        if (directory === undefined) throw new Error("missing instance directory");
        const path = join(tmpdir(), directory, "sessions", "voyage.jsonl");
        const header = JSON.parse(readFileSync(path, "utf8").split("\n")[0]!);
        const records: object[] = [header];
        for (let number = 0; number < 600; number += 1) {
            records.push({
                type: "message", id: `entry-${number}`,
                parentId: number === 0 ? null : `entry-${number - 1}`,
                timestamp: "2026-11-04T12:00:00.000Z",
                message: { role: "user", content: [{ type: "text", text: `crow ${number}` }] },
            });
        }
        writeFileSync(path, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
        const original = readFileSync(path, "utf8");
        const store = await SessionStore.openReadOnly(path);
        const expected: (readonly TranscriptEntry[])[] = [];
        try {
            let cursor: string | undefined;
            do {
                const page = await historyPageFromStore(store, cursor);
                if (page.kind !== "page") throw new Error(page.kind);
                expected.push(page.entries);
                cursor = page.page.olderBefore;
            } while (cursor !== undefined);
        } finally {
            await store.closeReadOnly();
        }
        const pages: (readonly TranscriptEntry[])[] = [];
        for await (const page of vera.history("voyage")) pages.push(page);
        expect(pages).toEqual(expected);
        expect(pages.length).toBeGreaterThanOrEqual(3);
        expect(pages.slice().reverse().flat().map((entry) => entry.id))
            .toEqual(Array.from({ length: 600 }, (_, number) => `entry-${number}#0`));
        expect(readFileSync(path, "utf8")).toBe(original);
        const close = spyOn(SessionStore.prototype, "closeReadOnly");
        try {
            for await (const page of vera.history("voyage")) {
                expect(page).toEqual(expected[0]!);
                break;
            }
            expect(close).toHaveBeenCalledTimes(1);
        } finally {
            close.mockRestore();
        }
        const interrupted = vera.history("voyage");
        expect((await interrupted.next()).value).toEqual(expected[0]!);
        await vera.close();
        await expect(interrupted.next()).rejects.toThrow("closed");
    } finally {
        await vera.close();
    }
});

test("history validates names and closed instances", async () => {
    const vera = await scriptedVera([answer("unused")]);
    await expect(vera.history("missing").next()).rejects.toThrow("missing");
    await expect(vera.history("../escape").next()).rejects.toThrow("Session name");
    await vera.close();
    await expect(vera.history("missing").next()).rejects.toThrow("closed");
});

test("reading history does not claim a session during a turn", async () => {
    const vera = await Vera.create({
        config: baseConfig(),
        createAdapter: () => new FauxAdapter([answer("ahoy")], { chunkSize: 1, delayMs: 20 }),
    });
    try {
        const agent = vera.agent(basicDefinition());
        await agent.run("first", { session: "voyage" });
        let entered!: () => void;
        let release!: () => void;
        const active = new Promise<void>((resolve) => { entered = resolve; });
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const running = agent.run("second", {
            session: "voyage",
            prepareTurn: async () => {
                entered();
                await gate;
                return { power: "observe" };
            },
        });
        await active;
        try {
            for await (const page of vera.history("voyage")) {
                expect(page.length).toBeGreaterThan(0);
                break;
            }
        } finally {
            release();
        }
        expect((await running).outcome).toBe("completed");
    } finally {
        await vera.close();
    }
});

test("runs without a session name do not share a conversation", async () => {
    const requests: ModelRequest[] = [];
    const vera = await scriptedVera([answer("one"), answer("two")], requests);
    const agent = vera.agent(basicDefinition());
    await agent.run("Remember the word teal");
    await agent.run("What word?");

    expect(JSON.stringify(requests[1]?.messages)).not.toContain("teal");
    await vera.close();
});

test("a session name runs one turn at a time", async () => {
    const vera = await Vera.create({
        config: baseConfig(),
        createAdapter: () => new FauxAdapter([answer("slow")], {
            chunkSize: 1,
            delayMs: 20,
        }),
    });
    try {
        const agent = vera.agent(basicDefinition());
        const first = agent.run("one", { session: "sales" });
        await expect(agent.run("two", { session: "sales" }))
            .rejects.toThrow("Session sales is already running a turn");
        expect((await first).outcome).toBe("completed");
    } finally {
        await vera.close();
    }
});

test("a session name is checked before the run", async () => {
    const vera = await scriptedVera([answer("unused")]);
    const agent = vera.agent(basicDefinition());
    await expect(agent.run("x", { session: "../escape" }))
        .rejects.toThrow("Session name");
    await expect(agent.run("x", { session: "a", sessionPath: "/tmp/a.jsonl" }))
        .rejects.toThrow("Pass session or sessionPath, not both");
    await vera.close();
});

test("agent tools resolve relative paths against the workspace", async () => {
    const workspace = temporaryWorkspace("vera-sdk-relative-");
    const requests: ModelRequest[] = [];
    writeFileSync(join(workspace, "note.txt"), "inside the workspace\n");
    const vera = await scriptedVera([
        toolCall("read", { path: "note.txt" }),
        answer("done"),
    ], requests, { workspace });
    try {
        await vera.agent(defineAgent({
            name: "review-relative",
            instructions: "Read the note.",
            tools: ["read"],
        })).run("read it");

        expect(JSON.stringify(requests[1]?.messages)).toContain("inside the workspace");
    } finally {
        await vera.close();
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("@core a run result lists the tools the agent ran", async () => {
    const workspace = temporaryWorkspace("vera-sdk-tool-list-");
    writeFileSync(join(workspace, "map.txt"), "X marks the crow's nest\n");
    const parallelReads: AssistantMessage = {
        role: "assistant",
        content: [
            { type: "tool_call", id: "call-map", name: "read", input: { path: "map.txt" } },
            { type: "tool_call", id: "call-missing", name: "read", input: { path: "missing.txt" } },
        ],
        source: { provider: "faux", api: "test", model: "reviewer" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const vera = await scriptedVera([parallelReads, answer("found it")], [], { workspace });
    try {
        const result = await vera.agent(defineAgent({
            name: "map-reader",
            instructions: "Read the treasure map.",
            tools: ["read"],
        })).run("read the map");

        expect(result.tools.map((call) => ({
            id: call.id,
            name: call.name,
            args: call.args,
            isError: call.isError,
        }))).toEqual([
            { id: "call-map", name: "read", args: { path: "map.txt" }, isError: false },
            { id: "call-missing", name: "read", args: { path: "missing.txt" }, isError: true },
        ]);
        expect(result.tools[0]?.output).toContain("X marks the crow's nest");
        expect(result.tools[0]?.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
        await vera.close();
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("a continued session reports only this run's usage", async () => {
    const vera = await scriptedVera([answer("first"), answer("second")]);
    try {
        const agent = vera.agent(basicDefinition());
        const first = await agent.run("Count the gulls", { session: "deck" });
        const second = await agent.run("Count them again", { session: "deck" });

        expect(first.usage?.rows[0]).toMatchObject({ calls: 1, totalTokens: 5 });
        expect(second.usage?.rows[0]).toMatchObject({ calls: 1, totalTokens: 5 });
    } finally {
        await vera.close();
    }
});

test("vera.tool runs one tool without calling the model", async () => {
    const workspace = temporaryWorkspace("vera-sdk-tool-");
    writeFileSync(join(workspace, "note.txt"), "tool text\n");
    const vera = await Vera.create({
        workspace,
        config: baseConfig(),
        createAdapter: () => {
            throw new Error("the model adapter must not be built");
        },
    });
    try {
        const read = await vera.tool("read", { path: "note.txt" });
        expect(read.outcome).toBe("completed");
        expect(read.output).toContain("tool text");

        const missing = await vera.tool("read", { path: "absent.txt" });
        expect(missing.outcome).toBe("failed");
        expect(missing.output).toBe("Path not found: absent.txt.");

        const missingList = await vera.tool("read", { path: "absent.txt other.txt" });
        expect(missingList.outcome).toBe("failed");
        expect(missingList.output).toBe(
            "Path not found: absent.txt other.txt. `path` takes one file or folder; call the tool once for each path.",
        );

        const write = await vera.tool("write", { path: "new.txt", content: "x" });
        expect(write.outcome).toBe("denied");
        expect(write.output).toContain("Permission mode readonly requires deny");
        expect(existsSync(join(workspace, "new.txt"))).toBe(false);
    } finally {
        await vera.close();
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("vera.tool writes under a posture that allows it", async () => {
    const workspace = temporaryWorkspace("vera-sdk-tool-write-");
    const vera = await Vera.create({
        workspace,
        posture: "auto",
        config: { ...baseConfig(), approval_mode: "auto" },
    });
    try {
        const write = await vera.tool("write", { path: "new.txt", content: "x" });
        expect(write.outcome).toBe("completed");
        expect(readFileSync(join(workspace, "new.txt"), "utf8")).toBe("x");
    } finally {
        await vera.close();
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("vera.tool denies a call that needs an approval", async () => {
    const workspace = temporaryWorkspace("vera-sdk-tool-ask-");
    const outside = temporaryWorkspace("vera-sdk-tool-outside-");
    const vera = await Vera.create({
        workspace,
        posture: "ask",
        config: { ...baseConfig(), approval_mode: "ask" },
    });
    try {
        const write = await vera.tool("write", {
            path: join(outside, "x.txt"),
            content: "x",
        });
        expect(write.outcome).toBe("denied");
        expect(write.output).toContain("No one can approve it here");
        expect(existsSync(join(outside, "x.txt"))).toBe(false);
    } finally {
        await vera.close();
        rmSync(workspace, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
    }
});

function instanceDirectories(): string[] {
    return readdirSync(tmpdir())
        .filter((name) => name.startsWith("vera-sdk-instance-"))
        .sort();
}

function findingsSchema(): AgentOutputSchema<FindingOutput> {
    return {
        parse(value) {
            if (!isRecord(value) || !Array.isArray(value.findings)) {
                throw new Error("findings must be an array");
            }
            const findings = value.findings.map((finding) => {
                if (!isRecord(finding) || typeof finding.summary !== "string") {
                    throw new Error("finding summary is required");
                }
                return { summary: finding.summary };
            });
            return { findings };
        },
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function basicDefinition(): AgentDefinition {
    return defineAgent({
        name: "review-basic",
        instructions: "Review the supplied input.",
        tools: [],
    });
}

interface ScriptedVeraOptions {
    readonly workspace?: string;
    readonly config?: VeraConfig;
    readonly posture?: string;
}

function scriptedVera(
    responses: readonly AssistantMessage[],
    requests: ModelRequest[] = [],
    options: ScriptedVeraOptions = {},
): Promise<Vera> {
    const scripted = new FauxAdapter(responses, { chunkSize: 3 });
    return Vera.create({
        config: options.config ?? baseConfig(),
        ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
        ...(options.posture === undefined ? {} : { posture: options.posture }),
        createAdapter: () => capture(scripted, requests),
    });
}

function capture(adapter: ModelAdapter, requests: ModelRequest[]): ModelAdapter {
    return {
        stream(request) {
            requests.push(request);
            return adapter.stream(request);
        },
    };
}

function baseConfig(): VeraConfig {
    return {
        schema_version: 1,
        provider: "faux",
        model: "reviewer",
        reasoning_effort: "high",
        approval_mode: "readonly",
    };
}

function temporaryWorkspace(prefix: string): string {
    return mkdtempSync(join(tmpdir(), prefix));
}

function answer(
    text: string,
    provider = "faux",
    model = "reviewer",
): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider, api: "test", model },
        usage: {
            ...emptyUsage(),
            inputTokens: 3,
            outputTokens: 2,
            totalTokens: 5,
        },
        stopReason: "stop",
    };
}

function toolCall(
    name: string,
    input: Readonly<Record<string, unknown>>,
): AssistantMessage {
    return {
        role: "assistant",
        content: [{
            type: "tool_call",
            id: `call-${name}`,
            name,
            input,
        }],
        source: { provider: "faux", api: "test", model: "reviewer" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

function toolCallWithText(
    text: string,
    name: string,
    input: Readonly<Record<string, unknown>>,
): AssistantMessage {
    return {
        role: "assistant",
        content: [
            { type: "text", text },
            {
                type: "tool_call",
                id: `call-${name}`,
                name,
                input,
            },
        ],
        source: { provider: "faux", api: "test", model: "reviewer" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}
