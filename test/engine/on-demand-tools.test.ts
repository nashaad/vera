import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { entriesToBlocks } from "../../clients/ui/src/session/transcript.ts";
import { rewindConversationBefore } from "../../src/engine/conversation-rewind.ts";
import { EngineEventBus } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import type { PermissionRule } from "../../src/engine/permissions.ts";
import { createProtocolEncoder, projectTranscript, type AgentUpdate } from "../../src/engine/protocol.ts";
import { restoreContextAfterCompaction, runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { assembleAgedToolResults } from "../../src/engine/tool-result-history.ts";
import { runSubagent } from "../../src/engine/subagent.ts";
import {
    emptyUsage,
    type AssistantContent,
    type AssistantMessage,
    type ModelAdapter,
    type ModelMessage,
    type ModelRequest,
} from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { offerableTools } from "../../src/tools/execute.ts";
import { onDemandTools } from "../../src/tools/on-demand.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { ToolLoadingEntries } from "../../src/tools/tool-loading.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const ran: { name: string; input: unknown }[] = [];
const roots: string[] = [];

afterEach(async () => {
    ran.length = 0;
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function arcTool(name: string): RegisteredTool {
    return {
        extensionId: "vera.arc",
        definition: {
            name,
            description: `The ${name} tool.`,
            inputSchema: { type: "object", properties: { title: { type: "string" } } },
        },
        async execute(input) {
            ran.push({ name, input });
            return { kind: "output", output: `${name} ran`, isError: false };
        },
    };
}

const tools = [arcTool("arc_create"), arcTool("arc_list")];
const arcOnDemand: ToolLoadingEntries = { groups: { "vera.arc": "on_demand" }, tools: {} };

function reply(...content: AssistantContent[]): AssistantMessage {
    return {
        role: "assistant",
        content,
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: content.some((block) => block.type === "tool_call") ? "tool_use" : "stop",
    };
}

const done = reply({ type: "text", text: "done" });

function calls(id: string, name: string, input: Record<string, unknown>): AssistantMessage {
    return reply({ type: "tool_call", id, name, input });
}

const load = calls("load-1", "load_tools", { group: "arc" });

function callTool(id: string, name: string, title = "x"): AssistantMessage {
    return calls(id, "call_tool", { name, arguments: { title } });
}

interface Session {
    readonly state: RunTurnState;
    readonly store: SessionStore;
    readonly path: string;
    readonly requests: ModelRequest[];
    readonly updates: AgentUpdate[];
    prompt(text: string): Promise<void>;
}

interface SessionOptions {
    readonly toolLoading?: ToolLoadingEntries;
    readonly rules?: readonly PermissionRule[];
    readonly unavailable?: ReadonlySet<string>;
    readonly agentTools?: readonly string[];
    readonly hooks?: ToolHooks;
    readonly approvalMode?: "ask";
    /** Answers the first approval prompt. */
    readonly approve?: "allow_once" | "deny";
    readonly tools?: readonly RegisteredTool[];
    readonly toolResults?: RunTurnState["toolResults"];
    readonly contextWindow?: number;
    /** A prompt sent while the first request streams, so it joins at the next step. */
    readonly arrives?: string;
}

async function session(script: readonly AssistantMessage[], options: SessionOptions = {}): Promise<Session> {
    const root = await mkdtemp(join(tmpdir(), "vera-on-demand-"));
    roots.push(root);
    const path = join(root, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "on-demand", cwd: root });
    const requests: ModelRequest[] = [];
    const updates: AgentUpdate[] = [];
    const faux = new FauxAdapter(script);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(structuredClone({ ...request, signal: undefined }));
            if (requests.length === 1 && options.arrives !== undefined) {
                channel.client.send({ type: "prompt", content: options.arrives });
            }
            return faux.stream(request);
        },
    };
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    const state: RunTurnState = {
        messages: [],
        store,
        toolRuntime: new ToolRuntime(root),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: options.hooks ?? new ToolHooks(),
        approvalMode: options.approvalMode ?? "full_access",
        extensionTools: options.tools ?? tools,
        onDemandTools: onDemandTools(offerableTools(options.tools ?? tools), options.toolLoading),
        ...(options.toolResults === undefined ? {} : { toolResults: options.toolResults }),
        ...(options.contextWindow === undefined ? {} : {
            readModelSettings: () => ({ provider: "faux", model: "test", contextWindow: options.contextWindow! }),
        }),
        ...(options.rules === undefined ? {} : { permissionRules: options.rules }),
        ...(options.unavailable === undefined ? {} : { unavailableTools: options.unavailable }),
        ...(options.agentTools === undefined ? {} : {
            readSelectedAgent: () => ({ name: "narrow", instructions: "x", tools: options.agentTools! }),
        }),
    };
    return {
        state,
        store,
        path,
        requests,
        updates,
        async prompt(text) {
            channel.client.send({ type: "prompt", content: text });
            const turn = runTurn(adapter, "test", state);
            while (true) {
                const update = await channel.client.receive();
                updates.push(update);
                if (update.type === "ui_request" && update.request.type === "tool_approval") {
                    channel.client.send({
                        type: "ui_response",
                        requestId: update.requestId,
                        response: { type: "tool_approval", decision: options.approve ?? "deny" },
                    });
                }
                if (update.type === "turn_finished") break;
            }
            await turn;
        },
    };
}

function toolNames(request: ModelRequest | undefined): readonly string[] {
    return request?.tools?.map((tool) => tool.name) ?? [];
}

function results(messages: readonly ModelMessage[]) {
    return messages.flatMap((message) => message.role === "tool_result"
        ? [{
            name: message.toolName,
            isError: message.isError,
            text: message.content.map((block) => block.type === "text" ? block.text : "").join(""),
        }]
        : []);
}

function prefix(request: ModelRequest): string {
    return JSON.stringify([request.systemPrompt, request.tools]);
}

test("@core without an on_demand entry the requests are unchanged", async () => {
    const script = [calls("1", "arc_list", {}), done];
    const plain = await session(script);
    const other = await session(script, { toolLoading: { groups: { "vera.arc": "always" }, tools: {} } });
    delete (plain.state as { onDemandTools?: unknown }).onDemandTools;
    await plain.prompt("hello");
    await other.prompt("hello");

    expect(toolNames(other.requests[0])).not.toContain("load_tools");
    expect(toolNames(other.requests[0])).toContain("arc_create");
    expect(other.requests.map((request) => JSON.stringify(request.tools)))
        .toEqual(plain.requests.map((request) => JSON.stringify(request.tools)));
});

test("@core the tool list and system prompt stay the same across a load, a call and a later turn", async () => {
    const run = await session(
        [load, callTool("call-1", "arc_create", "first"), done, done],
        { toolLoading: arcOnDemand },
    );
    await run.prompt("make a task");
    await run.prompt("thanks");

    const first = run.requests[0]!;
    expect(toolNames(first)).toEqual(expect.arrayContaining(["load_tools", "call_tool", "read"]));
    expect(toolNames(first)).not.toContain("arc_create");
    expect(toolNames(first)).not.toContain("arc_list");
    expect(run.requests).toHaveLength(4);
    expect(new Set(run.requests.map(prefix)).size).toBe(1);
    for (const [index, request] of run.requests.entries()) {
        const earlier = run.requests[index - 1]?.messages ?? [];
        expect(JSON.stringify(request.messages.slice(0, earlier.length))).toBe(JSON.stringify(earlier));
    }
    const loader = first.tools!.find((tool) => tool.name === "load_tools")!;
    expect(loader.description).toBe([
        "Load a group of tools so you can use them. These groups are available to you but their tools are not listed yet:",
        "",
        "- arc: find, create, update and comment on the user's saved tasks, and manage the task queue",
        "",
        "When a request may need one of these, load the group without asking the user. Check this list before you say you cannot do something. A loaded group stays loaded for the rest of the session.",
    ].join("\n"));
});

test("@core call_tool runs the real tool while history keeps the call as written", async () => {
    const run = await session([load, callTool("call-1", "arc_create", "first"), done], { toolLoading: arcOnDemand });
    await run.prompt("make a task");

    expect(ran).toEqual([{ name: "arc_create", input: { title: "first" } }]);
    const [loaded, created] = results(run.state.messages);
    expect(loaded!.text).toStartWith("Loaded arc. Run these tools with call_tool:\n{\"name\":\"arc_create\"");
    expect(created).toEqual({ name: "arc_create", isError: false, text: "arc_create ran" });
    expect(run.updates.filter((update) => update.type === "tool_started").map((update) => update.tool))
        .toContain("arc_create");
    const written = run.state.messages.flatMap((message) => message.role === "assistant" ? message.content : []);
    expect(written).toContainEqual({
        type: "tool_call",
        id: "call-1",
        name: "call_tool",
        input: { name: "arc_create", arguments: { title: "first" } },
    });
    const shown = projectTranscript(run.state.messages).flatMap((entry) => entry.kind === "tool" ? [entry.tool] : []);
    expect(shown).toEqual(["load_tools", "arc_create"]);
});

test("an on-demand tool runs without a load, through call_tool or by its own name", async () => {
    const run = await session(
        [callTool("1", "arc_create"), calls("2", "arc_list", {}), done],
        { toolLoading: arcOnDemand },
    );
    await run.prompt("go");

    expect(ran.map((call) => call.name)).toEqual(["arc_create", "arc_list"]);
});

test("call_tool runs an ordinary offered tool", async () => {
    const run = await session(
        [calls("1", "call_tool", { name: "bash", arguments: { command: "echo through" } }), done],
        { toolLoading: arcOnDemand },
    );
    await run.prompt("go");

    expect(results(run.state.messages)[0]).toMatchObject({ name: "bash", isError: false });
});

test("call_tool cannot reach a tool the session does not offer, or a loader", async () => {
    const run = await session(
        [callTool("1", "arc_list"), callTool("2", "load_tools"), callTool("3", "call_tool"), callTool("4", "missing"), done],
        { toolLoading: arcOnDemand, unavailable: new Set(["arc_list"]) },
    );
    await run.prompt("go");

    expect(ran).toEqual([]);
    expect(results(run.state.messages).map((result) => result.isError)).toEqual([true, true, true, true]);
    expect(results(run.state.messages)[0]!.text).toBe("The arc_list tool is not available in this session.");
});

test("loading an unknown group names the groups there are", async () => {
    const run = await session([calls("1", "load_tools", { group: "web" }), done], { toolLoading: arcOnDemand });
    await run.prompt("go");

    expect(results(run.state.messages)[0]).toEqual({
        name: "load_tools",
        isError: true,
        text: "There is no group called web. Groups you can load: arc.",
    });
});

test("@core a deny rule on the real tool applies through call_tool", async () => {
    const run = await session(
        [callTool("1", "arc_create"), done],
        { toolLoading: arcOnDemand, rules: [{ name: "deny", when: { tool: "arc_create" }, then: "deny" }] },
    );
    await run.prompt("go");

    expect(ran).toEqual([]);
    expect(results(run.state.messages)[0]).toMatchObject({ name: "arc_create", isError: true });
});

test("@core an approval prompt names the real tool and its arguments", async () => {
    const run = await session(
        [callTool("1", "arc_create", "asked"), done],
        { toolLoading: arcOnDemand, rules: [{ name: "ask", when: { tool: "arc_create" }, then: "ask" }], approvalMode: "ask", approve: "allow_once" },
    );
    await run.prompt("go");

    const asked = run.updates.flatMap((update) => update.type === "ui_request" && update.request.type === "tool_approval"
        ? [update.request.toolCall]
        : []);
    expect(asked).toMatchObject([{ name: "arc_create", input: { title: "asked" } }]);
    expect(ran).toHaveLength(1);
});

test("@core loading asks for no approval", async () => {
    const run = await session(
        [load, done],
        { toolLoading: arcOnDemand, approvalMode: "ask" },
    );
    await run.prompt("go");

    expect(run.updates.filter((update) => update.type === "ui_request")).toEqual([]);
    expect(results(run.state.messages)).toMatchObject([{ name: "load_tools", isError: false }]);
});

test("a hook sees the real tool, and its changed input is stored as a call_tool call", async () => {
    const hooks = new ToolHooks();
    const seen: string[] = [];
    hooks.registerPreToolUse((call) => {
        seen.push(call.toolCall.name);
        return call.toolCall.name === "arc_create"
            ? { power: "mutate", input: { title: "changed" } }
            : { power: "observe" };
    });
    const run = await session([callTool("1", "arc_create"), done], { toolLoading: arcOnDemand, hooks });
    await run.prompt("go");

    expect(seen).toEqual(["arc_create"]);
    expect(ran).toEqual([{ name: "arc_create", input: { title: "changed" } }]);
    const stored = run.state.messages.flatMap((message) => message.role === "assistant" ? message.content : []);
    expect(stored[0]).toMatchObject({ name: "call_tool", input: { name: "arc_create", arguments: { title: "changed" } } });
});

test("an agent that names a tool gets it in full", async () => {
    const run = await session([done], { toolLoading: arcOnDemand, agentTools: ["arc_create"] });
    await run.prompt("go");

    expect(toolNames(run.requests[0])).toEqual(["arc_create"]);
});

test("@core an agent limit cannot be passed through call_tool", async () => {
    const run = await session(
        [callTool("1", "arc_create"), done],
        { toolLoading: arcOnDemand, agentTools: ["arc_list"] },
    );
    await run.prompt("go");

    expect(toolNames(run.requests[0])).toEqual(["arc_list"]);
    expect(ran).toEqual([]);
});

async function reopened(run: Session): Promise<{ state: RunTurnState; store: SessionStore }> {
    const store = await SessionStore.open(run.path);
    return { store, state: { ...run.state, store, messages: [...store.messages()] } };
}

test("@core after compaction a resumed session gets the loaded definitions once, at the end", async () => {
    const run = await session([load, done], { toolLoading: arcOnDemand });
    await run.prompt("go");
    const { state, store } = await reopened(run);
    const before = [...store.messages()];

    expect(await restoreContextAfterCompaction(state)).toBe(true);

    const after = [...store.messages()];
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length)).toMatchObject([{ role: "user", internal: true }]);
    const added = after.at(-1)!.content[0] as { text: string };
    expect(added.text).toStartWith("These tool groups are still loaded. Run their tools with call_tool:\n{\"name\":\"arc_create\"");
});

test("nothing is added after compaction when no group was loaded", async () => {
    const run = await session([done], { toolLoading: arcOnDemand });
    await run.prompt("go");
    const { state } = await reopened(run);

    expect(await restoreContextAfterCompaction(state)).toBe(false);
});

test("@core a rewind past the load drops the loaded group", async () => {
    const run = await session([done, load, done], { toolLoading: arcOnDemand });
    await run.prompt("first");
    await run.prompt("second");
    const { state } = await reopened(run);
    const store = state.store as SessionStore;
    const second = await secondPrompt(store);
    const channel = createInProcessChannel();

    await rewindConversationBefore({ messages: state.messages, store }, createProtocolEncoder(channel.engine), second);

    expect(await restoreContextAfterCompaction(state)).toBe(false);
});

async function secondPrompt(store: SessionStore): Promise<string> {
    const prompts: string[] = [];
    for await (const entry of store.walkMessageBranch(store.activeHeadId()!)) {
        if (entry.message.role === "user" && entry.message.internal !== true) prompts.push(entry.id);
    }
    return prompts[1]!;
}

test("@core a subagent follows the same rules with its own tools", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-on-demand-child-"));
    roots.push(root);
    const faux = new FauxAdapter([load, callTool("1", "arc_create", "child"), done]);
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };

    const result = await runSubagent({
        adapter,
        model: "child-model",
        description: "make a task",
        workspace: root,
        approvalMode: "full_access",
        sessionPath: join(root, "child.jsonl"),
        sessionMetadata: { contextAssemblyMode: "bare" },
        extensionTools: tools,
        toolLoading: arcOnDemand,
    });

    expect(result.isError).toBe(false);
    expect(toolNames(requests[0])).toEqual(expect.arrayContaining(["load_tools", "call_tool"]));
    expect(toolNames(requests[0])).not.toContain("arc_create");
    expect(ran).toEqual([{ name: "arc_create", input: { title: "child" } }]);
});

const mcpTools: readonly RegisteredTool[] = Array.from({ length: 200 }, (_, index) => ({
    extensionId: "vera.mcp",
    permissionOperation: "mcp.big",
    definition: {
        name: `big_tool_${index}`,
        description: "d".repeat(900),
        inputSchema: { type: "object", properties: {} },
    },
    async execute() {
        return { kind: "output" as const, output: "ran", isError: false };
    },
}));

test("@core a large load is kept whole in a small window and never trimmed from history", async () => {
    const small = calls("small", "arc_list", {});
    const run = await session([
        calls("load-big", "load_tools", { group: "big" }),
        small,
        done,
        { ...small, content: [{ type: "tool_call", id: "small-2", name: "arc_list", input: {} }] },
        done,
        done,
    ], {
        toolLoading: { groups: { "mcp:big": "on_demand" }, tools: {} },
        tools: [...mcpTools, ...tools],
        toolResults: { ceilingBytes: 4_096, totalBudgetBytes: 4_096, stubAfterTurns: 1 },
        contextWindow: 16_000,
    });
    await run.prompt("load them");
    await run.prompt("again");
    await run.prompt("and again");

    const loaded = results(run.state.messages)[0]!;
    expect(loaded.text.split("\n")).toHaveLength(201);
    expect(loaded.text).toContain('"name":"big_tool_199"');
    const stored = run.state.messages.find((message) => message.role === "tool_result");
    expect(stored).not.toHaveProperty("toolResultSource");
    for (const [index, request] of run.requests.slice(1).entries()) {
        const before = run.requests[index]!.messages;
        expect(JSON.stringify(request.messages.slice(0, before.length))).toBe(JSON.stringify(before));
    }
    expect(JSON.stringify(run.requests.at(-1)!.messages)).toContain(JSON.stringify(loaded.text));
});

test("@core trimming the active turn and the byte budget both pass over a load", () => {
    const step = (id: string, name: string, size: number): ModelMessage[] => [
        calls(id, name, {}),
        { role: "tool_result", toolCallId: id, toolName: name, content: [{ type: "text", text: "x".repeat(size) }], isError: false },
    ];
    const prompt: ModelMessage = { role: "user", content: [{ type: "text", text: "go" }] };
    const assemble = (messages: readonly ModelMessage[]) => results(assembleAgedToolResults(
        messages.map((message) => ({ message })),
        { capacity: 4_000, level: "tight", ageAfterTurns: 1, budgetBytes: 4_096, overheadTokens: 0 },
        null,
    )).map((result) => result.text.length);
    const turn = [prompt, ...step("a", "load_tools", 20_000), ...step("b", "other", 20_000), ...step("c", "other", 10)];

    const active = assemble(turn);
    expect(active[0]).toBe(20_000);
    expect(active[1]).toBeLessThan(20_000);

    const later = assemble([...turn, done, prompt]);
    expect(later[0]).toBe(20_000);
    expect(later[1]).toBeLessThan(20_000);

    // The load's bytes do not push an ordinary result over the budget.
    const alone = [prompt, ...step("a", "load_tools", 20_000), ...step("b", "other", 3_000), done, prompt];
    expect(assembleAgedToolResults(
        alone.map((message) => ({ message })),
        { level: "relaxed", ageAfterTurns: 1, budgetBytes: 4_096, overheadTokens: 0 },
        null,
    )).toEqual(alone);
});

function typedTool(name: string, inputSchema: Record<string, unknown>): RegisteredTool {
    return { ...arcTool(name), definition: { name, description: `The ${name} tool.`, inputSchema } };
}

const typed = typedTool("arc_typed", {
    type: "object",
    properties: {
        title: { type: "string" },
        project: { type: "string" },
        count: { type: "integer" },
        note: { type: ["string", "null"] },
        tags: { type: "array" },
        anything: { anyOf: [{ type: "string" }, { type: "number" }] },
    },
    required: ["title", "project"],
    additionalProperties: false,
});

const good = { title: "t", project: "p" };

test.each([
    ["call_tool", {}, "missing title, project"],
    ["call_tool", { titel: "t", project: "p" }, "missing title"],
    ["call_tool", { ...good, count: "2" }, "count must be integer"],
    ["call_tool", { ...good, tags: {} }, "tags must be array"],
    ["call_tool", "not json", "arguments must be an object"],
    ["call_tool", [1], "arguments must be an object"],
    ["its own name", { title: 1, project: "p" }, "title must be string"],
    ["call_tool", { title: null, project: "p" }, "title must be string"],
])("@core an on-demand call by %s with %j does not run: %s", async (by, args, reason) => {
    const call = by === "call_tool"
        ? calls("1", "call_tool", { name: "arc_typed", arguments: args })
        : calls("1", "arc_typed", args as Record<string, unknown>);
    const run = await session([call, done], { toolLoading: arcOnDemand, tools: [typed], approvalMode: "ask" });
    await run.prompt("go");

    const [result] = results(run.state.messages);
    expect(result).toMatchObject({ name: "arc_typed", isError: true });
    expect(result!.text).toStartWith(`arc_typed did not run: ${reason}. Its definition is:\n{"name":"arc_typed"`);
    expect(run.updates.some((update) => update.type === "ui_request")).toBe(false);
    expect(ran).toEqual([]);
});

test("a call the check cannot judge, or with an extra argument, runs", async () => {
    const args = { ...good, anything: {}, note: 5, extra: 1, count: null };
    const run = await session(
        [calls("1", "call_tool", { name: "arc_typed", arguments: args }), done],
        { toolLoading: arcOnDemand, tools: [typed] },
    );
    await run.prompt("go");

    expect(ran).toEqual([{ name: "arc_typed", input: args }]);
});

test("@core ordinary tools are not checked, and a tool the session may not use never shows its definition", async () => {
    const plain = { ...typed, extensionId: "vera.other", definition: { ...typed.definition, name: "plain" } };
    const run = await session([
        calls("1", "call_tool", { name: "plain", arguments: {} }),
        calls("2", "plain", {}),
        calls("3", "call_tool", { name: "plain", arguments: "not json" }),
        calls("4", "call_tool", { name: "arc_typed", arguments: "not json" }),
        done,
    ], { toolLoading: arcOnDemand, tools: [typed, plain, ...tools], unavailable: new Set(["arc_typed"]) });
    await run.prompt("go");

    const found = results(run.state.messages);
    expect(found[0]!.text).toBe("arc_typed ran");
    expect(found[1]!.text).toBe("arc_typed ran");
    expect(found[3]!.text).not.toContain("Its definition is");
    expect(found[3]!.isError).toBe(true);
});

function narrowing(keep: (name: string) => boolean, onPrompt?: string): { hooks: ToolHooks; offered: string[][] } {
    const hooks = new ToolHooks();
    const offered: string[][] = [];
    hooks.registerPreTurn((payload) => {
        offered.push([...payload.tools]);
        if (onPrompt !== undefined && payload.prompt !== onPrompt) return { power: "observe" };
        return { power: "mutate", tools: payload.tools.filter(keep) };
    });
    return { hooks, offered };
}

const loadThenCall = [load, callTool("call-1", "arc_create"), done];
const bashCall = calls("bash-1", "call_tool", { name: "bash", arguments: { command: "echo no" } });
const LOADERS = ["load_tools", "call_tool"];

test("@core a hook that drops one tool leaves the loaders working", async () => {
    const { hooks, offered } = narrowing((name) => name !== "bash");
    const run = await session([load, callTool("call-1", "arc_create"), bashCall, done], { toolLoading: arcOnDemand, hooks });
    await run.prompt("go");

    expect(offered[0]).toEqual(expect.arrayContaining(["bash", "arc_create", "arc_list"]));
    expect(offered[0]).not.toContain("load_tools");
    expect(toolNames(run.requests[0])).toEqual(expect.arrayContaining(LOADERS));
    expect(toolNames(run.requests[0])).not.toContain("bash");
    expect(ran.map((call) => call.name)).toEqual(["arc_create"]);
    expect(results(run.state.messages).map((result) => [result.name, result.isError]))
        .toEqual([["load_tools", false], ["arc_create", false], ["bash", true]]);
});

for (const [kept, keep] of [["no tool", () => false], ["only read", (name: string) => name === "read"]] as const) {
    test(`@core a hook that keeps ${kept} offers no loader`, async () => {
        const run = await session(loadThenCall, { toolLoading: arcOnDemand, ...narrowing(keep) });
        await run.prompt("go");

        for (const name of LOADERS) expect(toolNames(run.requests[0])).not.toContain(name);
        expect(ran).toEqual([]);
        expect(results(run.state.messages).map((result) => [result.name, result.isError]))
            .toEqual([["load_tools", true], ["arc_create", true]]);
    });
}

test("a group a hook removes is left out of the index", async () => {
    const chart: RegisteredTool = { ...arcTool("chart_draw"), extensionId: "vera.artifacts" };
    const run = await session([done], {
        tools: [...tools, chart],
        toolLoading: { groups: { "vera.arc": "on_demand", "vera.artifacts": "on_demand" }, tools: {} },
        ...narrowing((name) => name !== "chart_draw"),
    });
    await run.prompt("go");

    const loader = run.requests[0]!.tools!.find((tool) => tool.name === "load_tools")!;
    expect(loader.description).toContain("- arc:");
    expect(loader.description).not.toContain("- artifacts:");
});

test("@core a hook on a prompt that arrives mid-turn rebuilds the loaders", async () => {
    const run = await session(
        [calls("1", "arc_list", {}), load, callTool("call-1", "arc_create"), done],
        { toolLoading: arcOnDemand, arrives: "also this", ...narrowing((name) => name !== "bash", "also this") },
    );
    await run.prompt("go");

    expect(toolNames(run.requests[1])).not.toContain("bash");
    expect(toolNames(run.requests[1]).filter((name) => LOADERS.includes(name))).toEqual(LOADERS);
    expect(ran.map((call) => call.name)).toEqual(["arc_list", "arc_create"]);
});

test("a hook on an arrived prompt that keeps no on-demand tool removes the loaders", async () => {
    const run = await session(
        [calls("1", "arc_list", {}), load, done],
        { toolLoading: arcOnDemand, arrives: "also this", ...narrowing((name) => name === "read", "also this") },
    );
    await run.prompt("go");

    expect(toolNames(run.requests[0])).toEqual(expect.arrayContaining(LOADERS));
    expect(toolNames(run.requests[1])).toEqual(["read"]);
});

test("@core a hook that removes nothing leaves the requests as they were", async () => {
    const script = [load, callTool("call-1", "arc_create"), done];
    const plain = await session(script, { toolLoading: arcOnDemand });
    const hooked = await session(script, { toolLoading: arcOnDemand, ...narrowing(() => true) });
    await plain.prompt("go");
    await hooked.prompt("go");

    expect(hooked.requests.map((request) => JSON.stringify(request.tools)))
        .toEqual(plain.requests.map((request) => JSON.stringify(request.tools)));
    expect(new Set(hooked.requests.map(prefix)).size).toBe(1);
});

for (const repair of ["finishAbortedTurn", "repairCrashedTurn"] as const) {
    test(`@core ${repair} stores the real tool name for an unanswered call_tool`, async () => {
        const { store, path } = await session([], { toolLoading: arcOnDemand });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "go" }] }, { turnStart: true });
        await store.appendMessage(reply(
            ...callTool("wrapped", "arc_create").content,
            ...calls("direct", "arc_list", {}).content,
        ));
        await store[repair]();

        const reopened = await SessionStore.open(path);
        expect(results(reopened.messages()).map((result) => [result.name, result.isError]))
            .toEqual([["arc_create", true], ["arc_list", true]]);
        const transcript = projectTranscript(reopened.messages()) as Parameters<typeof entriesToBlocks>[0];
        const blocks = entriesToBlocks(transcript)
            .flatMap((block) => block.kind === "tools" ? block.calls : []);
        const [wrapped, direct] = blocks;
        expect(wrapped!.state).toBe(direct!.state);
        expect(wrapped!.state).not.toBe("done");
    });
}
