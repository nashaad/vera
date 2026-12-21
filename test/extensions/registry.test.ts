import {
    afterEach,
    expect,
    test,
} from "bun:test";
import {
    existsSync,
    mkdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { VeraExtensionConfig } from "../../src/config.ts";
import {
    RESERVED_EXTENSION_COMMAND_NAMES,
} from "../../src/extensions/commands.ts";
import { createCommandHook } from "../../src/extensions/command-hook.ts";
import {
    startExtensionRegistry,
    type ExtensionRegistryFailure,
} from "../../src/extensions/registry.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import type { LiteralSecretFinding } from "../../src/extensions/literal-secret.ts";
import {
    EXTENSION_DATA_DIRECTORY,
    veraMachineDirectory,
    veraProfileDirectory,
} from "../../src/profile-paths.ts";
import type { PreToolUseHook } from "../../src/sdk/hooks.ts";
import {
    decideToolPermission,
    extractPermissionActions,
    type PermissionGrant,
} from "../../src/engine/permissions.ts";
import {
    executeToolHandler,
    toolDefinitionsForCapabilities,
} from "../../src/tools/execute.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("registry loads enabled extensions, invokes by workspace, and closes in reverse order", async () => {
    const workspace = createDirectory();
    const cleanupPath = join(workspace, "cleanup.txt");
    const first = createExtension("first.extension", `
        import { appendFileSync } from "node:fs";
        export function activate(vera) {
            vera.commands.register({
                name: "alpha",
                description: "Alpha",
                usage: "/alpha",
                run({ workspace }) {
                    return { kind: "text", text: workspace };
                },
            });
            vera.onDispose(() => appendFileSync(
                ${JSON.stringify(cleanupPath)},
                "first\\n",
            ));
        }
    `);
    const disabled = createExtension("disabled.extension", `
        export function activate() {
            throw new Error("must not load");
        }
    `);
    const second = createExtension("second.extension", `
        import { appendFileSync } from "node:fs";
        export function activate(vera) {
            vera.commands.register({
                name: "beta",
                description: "Beta",
                usage: "/beta",
                run() {
                    return { kind: "notice", level: "info", text: "ok" };
                },
            });
            vera.onDispose(() => appendFileSync(
                ${JSON.stringify(cleanupPath)},
                "second\\n",
            ));
        }
    `);

    const registry = await startExtensionRegistry({
        extensions: [
            configured(first),
            configured(disabled, false),
            configured(second),
        ],
    });

    expect(registry.commands().map((command) => command.name)).toEqual([
        "alpha",
        "beta",
    ]);
    await expect(registry.invokeCommand("alpha", "", workspace))
        .resolves.toEqual({
            version: 1,
            source: "first.extension/alpha",
            body: { kind: "text", text: workspace },
        });

    await registry.close();
    expect(readFileSync(cleanupPath, "utf8")).toBe("second\nfirst\n");
});

test("registry reports one activation timing for each enabled host extension", async () => {
    const loaded = createExtension("loaded.extension", `
        export function activate() {}
    `);
    const failed = createExtension("failed.extension", `
        export function activate() {
            throw new Error("activation failed");
        }
    `);
    const clientOnly = createExtension("client.extension", `
        export function activate() {}
    `, ["client.commands.register"]);
    const timings: Array<{
        extensionId: string;
        durationMs: number;
        outcome: "loaded" | "failed";
    }> = [];

    const registry = await startExtensionRegistry({
        extensions: [configured(loaded), configured(failed), configured(clientOnly)],
        onActivationTiming: (timing) => timings.push(timing),
    });

    expect(timings).toHaveLength(2);
    expect(timings.map(({ extensionId, outcome }) => ({
        extensionId,
        outcome,
    }))).toEqual([
        { extensionId: "loaded.extension", outcome: "loaded" },
        { extensionId: "failed.extension", outcome: "failed" },
    ]);
    expect(timings.every((timing) => timing.durationMs >= 0)).toBeTrue();
    await registry.close();
});

test("extension tools may return checklist presentations", async () => {
    const workspace = createDirectory();
    const extension = createExtension("crow.extension", `
        export function activate(vera) {
            for (const [name, items] of [
                ["good_list", [{ text: "Chart the reef", done: true, justDone: true }]],
                ["bad_list", [{ text: "Chart the reef", done: "yes" }]],
            ]) {
                vera.tools.register({
                    name,
                    description: "List",
                    inputSchema: { type: "object", properties: {}, additionalProperties: false },
                    run() {
                        return {
                            output: "ok",
                            presentation: { kind: "checklist", path: "raid.md", title: "Raid", items },
                        };
                    },
                });
            }
        }
    `, ["tools.register"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const tools = registry.tools();
    const run = (name: string) => executeToolHandler(
        { type: "tool_call", id: name, name, input: {} },
        new ToolRuntime(workspace),
        new AbortController().signal,
        tools,
    );

    await expect(run("good_list")).resolves.toMatchObject({
        presentation: {
            kind: "checklist",
            path: "raid.md",
            title: "Raid",
            items: [{ text: "Chart the reef", done: true, justDone: true }],
        },
    });
    await expect(run("bad_list")).resolves.toMatchObject({
        isError: true,
        output: expect.stringContaining("returned an invalid result"),
    });
    await registry.close();
});

test("registry exposes extension tools through the ordinary tool and permission paths", async () => {
    const workspace = createDirectory();
    const extension = createExtension("search.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "web_search",
                description: "Search the web",
                inputSchema: {
                    type: "object",
                    properties: { query: { type: "string" } },
                    required: ["query"],
                    additionalProperties: false,
                },
                parallel: true,
                invocation: "top_level",
                permissionOperation: "extension.storage.read",
                run({ input, workspace }) {
                    return {
                        output: workspace + ":" + input.query,
                        presentation: {
                            kind: "tool_notice",
                            text: "Rendered result",
                        },
                    };
                },
            });
        }
    `, ["tools.register"], undefined, { unreviewed_tools: ["web_search"] });
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const tools = registry.tools();

    expect(tools.map((tool) => tool.definition.name)).toEqual(["web_search"]);
    expect(tools[0]?.invocation).toBe("top_level");
    expect(toolDefinitionsForCapabilities([], false, tools, "subagent"))
        .not.toContainEqual(expect.objectContaining({ name: "web_search" }));
    expect(decideToolPermission(
        "ask",
        { id: "search-1", name: "web_search", input: { query: "dag" } },
        workspace,
        [],
        { extensionTools: tools },
    )).toMatchObject({
        behavior: "allow",
        actions: [{
            action: { operation: "extension.storage.read" },
            outcome: "allow",
            rule: "routine.extension_storage_read",
        }],
    });
    await expect(executeToolHandler(
        {
            type: "tool_call",
            id: "search-1",
            name: "web_search",
            input: { query: "dag" },
        },
        new ToolRuntime(workspace),
        new AbortController().signal,
        tools,
    )).resolves.toEqual({
        kind: "output",
        output: `${workspace}:dag`,
        isError: false,
        presentation: {
            kind: "tool_notice",
            text: "Rendered result",
        },
    });
    await expect(executeToolHandler(
        {
            type: "tool_call",
            id: "search-child",
            name: "web_search",
            input: { query: "dag" },
        },
        new ToolRuntime(
            workspace,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            true,
        ),
        new AbortController().signal,
        tools,
    )).resolves.toEqual({
        kind: "output",
        output: "The web_search tool is available only to top-level sessions.",
        isError: true,
    });

    await registry.close();
});

test("@core a tool notice's link names the extension's own page and leaves as that page's page server path", async () => {
    const link = (page: string, extra: Record<string, unknown> = {}) => ({ title: "Raid", page, query: { session: "s1" }, ...extra });
    const run = async (presentation: unknown) => {
        const extension = createExtension("link.extension", `
            export function activate(vera) {
                vera.tools.register({
                    name: "present",
                    description: "Present text",
                    inputSchema: { type: "object", properties: {} },
                    run() { return { output: "model output", presentation: ${JSON.stringify(presentation)} }; },
                });
            }
        `, ["tools.register"], { pages: [{ id: "board", label: "Board", server: "server.ts", browser: "page.ts", pane: true }] });
        writeFileSync(join(extension, "server.ts"), "export function activatePage() {}\n");
        writeFileSync(join(extension, "page.ts"), "export function mount() {}\n");
        const registry = await startExtensionRegistry({ extensions: [configured(extension)] });
        try {
            return await executeToolHandler(
                { type: "tool_call", id: "present-1", name: "present", input: {} },
                new ToolRuntime(createDirectory()),
                new AbortController().signal,
                registry.tools(),
            );
        } finally {
            await registry.close();
        }
    };

    expect(await run({ kind: "tool_notice", text: "Board page", action: "open_browser", link: link("board") })).toMatchObject({
        isError: false,
        presentation: { kind: "tool_notice", action: "open_browser", link: { page: "/x/link.extension/board" } },
    });
    expect(await run({ kind: "tool_notice", text: "Bad action", action: "https://example.org" })).toMatchObject({ isError: true });
    expect(await run({ kind: "tool_notice", text: "Board page", link: link("board") })).toMatchObject({
        isError: false,
        output: "model output",
        presentation: { kind: "tool_notice", text: "Board page", link: { title: "Raid", page: "/x/link.extension/board", query: { session: "s1" } } },
    });
    for (const bad of [
        link("elsewhere"),
        link("/x/other.extension/board"),
        link("board", { title: "" }),
        link("board", { colour: "red" }),
        link("board", { query: { "a b": "1" } }),
        link("board", { query: { session: 1 } }),
        "board",
    ]) {
        expect(await run({ kind: "tool_notice", text: "Board page", link: bad })).toMatchObject({
            isError: true,
            output: expect.stringContaining("returned an invalid result"),
        });
    }
});

test("a tool carries the agents it is limited to, and a bad list is refused", async () => {
    const limited = createExtension("limited.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "help_only",
                description: "Help only",
                inputSchema: { type: "object", properties: {}, additionalProperties: false },
                agents: ["help"],
                run() {
                    return { output: "ok" };
                },
            });
        }
    `, ["tools.register"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(limited)],
    });
    expect(registry.tools()[0]?.agents).toEqual(["help"]);
    await registry.close();

    for (const agents of ["[]", "[\"\"]", "\"help\"", "[1]"]) {
        const failures: ExtensionRegistryFailure[] = [];
        const bad = createExtension("bad.extension", `
            export function activate(vera) {
                vera.tools.register({
                    name: "bad_scope",
                    description: "Bad",
                    inputSchema: { type: "object", properties: {}, additionalProperties: false },
                    agents: ${agents},
                    run() {
                        return { output: "ok" };
                    },
                });
            }
        `, ["tools.register"]);
        const badRegistry = await startExtensionRegistry({
            extensions: [configured(bad)],
            onFailure: (failure) => failures.push(failure),
        });
        expect(badRegistry.tools()).toEqual([]);
        expect(failures[0]?.message).toContain("Invalid extension tool registration");
        await badRegistry.close();
    }
});

test("public hook capabilities register in order, carry plain identity, and isolate failures", async () => {
    const extension = createExtension("hooks.extension", `
        export function activate(vera) {
            vera.hooks.registerPreToolUse((payload) => {
                if (payload.sessionId !== "session-1" || payload.workspace !== "/work") {
                    return { power: "block", reason: "identity missing" };
                }
                return { power: "mutate", input: { command: "changed" } };
            });
            vera.hooks.registerPostToolUse((payload) => {
                if (payload.sessionId !== "session-1" || payload.workspace !== "/work") {
                    return { power: "mutate", patch: { isError: true } };
                }
                return { power: "observe" };
            });
        }
    `, ["hooks.pre_tool_use", "hooks.post_tool_use"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const hooks = new ToolHooks();
    for (const hook of registry.preToolUseHooks()) hooks.registerPreToolUse(hook);
    for (const hook of registry.postToolUseHooks()) hooks.registerPostToolUse(hook);

    const pre = await hooks.runPreToolUse({
        type: "pre_tool_use",
        sessionId: "session-1",
        workspace: "/work",
        toolCall: { id: "call-1", name: "bash", input: { command: "pwd" } },
    }, { timeoutMs: 100 });
    expect(pre).toMatchObject({
        result: { power: "mutate", input: { command: "changed" } },
    });
    expect(await hooks.runPostToolUse({
        type: "post_tool_use",
        sessionId: "session-1",
        workspace: "/work",
        toolCall: pre.toolCall,
        result: {
            toolCallId: "call-1",
            toolName: "bash",
            content: [{ type: "text", text: "ok" }],
            isError: false,
        },
        durationMs: 1,
    }, { timeoutMs: 100 })).toMatchObject({ isError: false });

    await registry.close();
});

test("pre-turn hook registration is capability-gated and can mutate the payload", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const denied = createExtension("denied-pre-turn.extension", `
        export function activate(vera) {
            vera.hooks.registerPreTurn(() => ({ power: "observe" }));
        }
    `);
    const deniedRegistry = await startExtensionRegistry({
        extensions: [configured(denied)],
        onFailure: (failure) => failures.push(failure),
    });
    expect(deniedRegistry.preTurnHooks()).toEqual([]);
    expect(failures[0]?.message).toContain("hooks.pre_turn");
    await deniedRegistry.close();

    const extension = createExtension("pre-turn.extension", `
        export function activate(vera) {
            vera.hooks.registerPreTurn((payload) => {
                if (payload.prompt !== "review this" || payload.workspace !== "/work") {
                    return { power: "block", reason: "identity missing" };
                }
                return { power: "mutate", tools: ["read"], model: "cheap" };
            });
        }
    `, ["hooks.pre_turn"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const hooks = new ToolHooks();
    for (const hook of registry.preTurnHooks()) hooks.registerPreTurn(hook.run, hook.extensionId);
    const outcome = await hooks.runPreTurn({
        type: "pre_turn",
        sessionId: "session-1",
        workspace: "/work",
        prompt: "review this",
        arrivedDuringTurn: false,
        spawned: false,
        model: "reviewer",
        tools: ["read", "write"],
    }, { timeoutMs: 100 });
    expect(outcome.payload.tools).toEqual(["read"]);
    expect(outcome.payload.model).toBe("cheap");
    await registry.close();
});

test("a throwing extension pre-turn hook does not break the engine chain", async () => {
    const extension = createExtension("broken-pre-turn.extension", `
        export function activate(vera) {
            vera.hooks.registerPreTurn(() => { throw new Error("broken"); });
            vera.hooks.registerPreTurn(() => ({ power: "mutate", model: "after-broken" }));
        }
    `, ["hooks.pre_turn"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const hooks = new ToolHooks();
    for (const hook of registry.preTurnHooks()) hooks.registerPreTurn(hook.run, hook.extensionId);
    const outcome = await hooks.runPreTurn({
        type: "pre_turn",
        workspace: "/work",
        prompt: "review this",
        arrivedDuringTurn: false,
        spawned: false,
        model: "reviewer",
        tools: ["read"],
    }, { timeoutMs: 100 });
    expect(outcome.payload.model).toBe("after-broken");
    await registry.close();
});

test("an extension pre-turn context carries the extension id, and an invalid one is observed", async () => {
    const extension = createExtension("lookout.extension", `
        export function activate(vera) {
            vera.hooks.registerPreTurn(() => ({
                power: "mutate",
                context: "the crow buried it under the third palm",
                display: "Spotted: treasure under the third palm",
            }));
            vera.hooks.registerPreTurn(() => ({ power: "mutate", context: 42 }));
            vera.hooks.registerPreTurn(() => ({ power: "mutate", context: "x".repeat(200 * 1024) }));
            vera.hooks.registerPreTurn(() => ({ power: "mutate", context: "two lines", display: "a\\nb" }));
        }
    `, ["hooks.pre_turn"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const hooks = new ToolHooks();
    for (const hook of registry.preTurnHooks()) hooks.registerPreTurn(hook.run, hook.extensionId);
    const outcome = await hooks.runPreTurn({
        type: "pre_turn",
        workspace: "/work",
        prompt: "where is the treasure",
        arrivedDuringTurn: false,
        spawned: false,
        model: "reviewer",
        tools: ["read"],
    }, { timeoutMs: 100 });
    expect(outcome.contexts).toEqual([
        {
            source: "lookout.extension",
            context: "the crow buried it under the third palm",
            display: "Spotted: treasure under the third palm",
        },
    ]);
    await registry.close();
});

test("a turn_ending hook is capability-gated, carries the extension id, and an invalid result is observed", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const denied = createExtension("denied-turn-ending.extension", `
        export function activate(vera) {
            vera.hooks.registerTurnEnding(() => ({ power: "observe" }));
        }
    `);
    const deniedRegistry = await startExtensionRegistry({
        extensions: [configured(denied)],
        onFailure: (failure) => failures.push(failure),
    });
    expect(deniedRegistry.turnEndingHooks()).toEqual([]);
    expect(failures[0]?.message).toContain("hooks.turn_ending");
    await deniedRegistry.close();

    const extension = createExtension("lookout.extension", `
        export function activate(vera) {
            vera.hooks.registerTurnEnding(() => { throw new Error("the crow dropped the map"); });
            vera.hooks.registerTurnEnding(() => ({ power: "continue", context: "" }));
            vera.hooks.registerTurnEnding(() => ({ power: "continue", context: 42 }));
            vera.hooks.registerTurnEnding(() => ({ power: "continue", context: "long", display: "x".repeat(201) }));
            vera.hooks.registerTurnEnding((payload) => payload.reply === "done"
                ? { power: "continue", context: "no map, no treasure", display: "Back to digging: no map drawn" }
                : { power: "observe" });
        }
    `, ["hooks.turn_ending"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const hooks = new ToolHooks();
    for (const hook of registry.turnEndingHooks()) hooks.registerTurnEnding(hook.run, hook.extensionId);
    const outcome = await hooks.runTurnEnding({
        type: "turn_ending",
        workspace: "/work",
        prompt: "find the treasure",
        reply: "done",
        spawned: false,
        continuations: 0,
    }, { timeoutMs: 100 });
    expect(outcome).toEqual({
        continuation: {
            source: "lookout.extension",
            context: "no map, no treasure",
            display: "Back to digging: no map drawn",
        },
    });
    await registry.close();
});

test("a model request hook contributes one namespaced plain value", async () => {
    const extension = createExtension("sample.extension", `
        export function activate(vera) {
            vera.hooks.registerModelRequest("sample", (payload) => ({
                corpus: {
                    path: payload.workspace,
                    session: payload.sessionId,
                },
            }));
        }
    `, ["hooks.model_request"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });

    const [hook] = registry.modelRequestHooks();
    expect(hook?.namespace).toBe("sample");
    expect(await hook?.run({
        type: "model_request",
        provider: "vera-sample",
        model: "sample",
        sessionId: "session-1",
        workspace: "/work",
        signal: new AbortController().signal,
    })).toEqual({
        corpus: { path: "/work", session: "session-1" },
    });
    await registry.close();
});

test("duplicate model request namespaces disable the later extension at activation", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const first = createExtension("first-sample.extension", `
        export function activate(vera) {
            vera.hooks.registerModelRequest("sample", () => ({ source: "first" }));
        }
    `, ["hooks.model_request"]);
    const second = createExtension("second-sample.extension", `
        export function activate(vera) {
            vera.hooks.registerModelRequest("sample", () => ({ source: "second" }));
        }
    `, ["hooks.model_request"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(first), configured(second)],
        onFailure: (failure) => failures.push(failure),
    });

    expect(registry.modelRequestHooks()).toHaveLength(1);
    expect(await registry.modelRequestHooks()[0]?.run({
        type: "model_request",
        provider: "vera-sample",
        model: "sample",
        sessionId: "session-1",
        workspace: "/work",
    })).toEqual({ source: "first" });
    expect(failures).toHaveLength(1);
    expect(failures[0]?.message).toContain(
        "Duplicate model request namespace: sample",
    );
    await registry.close();
});

test("hook registration is capability-gated and unregisterable", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const denied = createExtension("denied-hooks.extension", `
        export function activate(vera) {
            vera.hooks.registerPreToolUse(() => ({ power: "observe" }));
        }
    `);
    const registry = await startExtensionRegistry({
        extensions: [configured(denied)],
        onFailure: (failure) => failures.push(failure),
    });
    expect(registry.preToolUseHooks()).toEqual([]);
    expect(failures[0]?.message).toContain("hooks.pre_tool_use");
    await registry.close();

    const removable = createExtension("removable-hooks.extension", `
        export function activate(vera) {
            const dispose = vera.hooks.registerPreToolUse(() => ({ power: "observe" }));
            vera.commands.register({
                name: "remove-hook",
                description: "Remove hook",
                usage: "/remove_hook",
                run() { dispose(); return { kind: "text", text: "removed" }; },
            });
        }
    `, ["hooks.pre_tool_use", "commands.register"]);
    const removableFailures: ExtensionRegistryFailure[] = [];
    const second = await startExtensionRegistry({
        extensions: [configured(removable)],
        onFailure: (failure) => removableFailures.push(failure),
    });
    expect(removableFailures).toEqual([]);
    expect(second.preToolUseHooks()).toHaveLength(1);
    await second.invokeCommand("remove-hook", "", "/work");
    expect(second.preToolUseHooks()).toHaveLength(0);
    await second.close();
});

test("a throwing or malformed extension hook does not break the engine hook chain", async () => {
    const extension = createExtension("broken-hooks.extension", `
        export function activate(vera) {
            vera.hooks.registerPreToolUse(() => { throw new Error("broken"); });
            vera.hooks.registerPreToolUse(() => ({
                power: "mutate", input: { command: "after-broken" },
            }));
            vera.hooks.registerPostToolUse(() => ({ power: "invalid" }));
            vera.hooks.registerPostToolUse(() => ({ power: "observe" }));
        }
    `, ["hooks.pre_tool_use", "hooks.post_tool_use"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const hooks = new ToolHooks();
    for (const hook of registry.preToolUseHooks()) hooks.registerPreToolUse(hook);
    for (const hook of registry.postToolUseHooks()) hooks.registerPostToolUse(hook);
    const pre = await hooks.runPreToolUse({
        type: "pre_tool_use",
        sessionId: "session-1",
        workspace: "/work",
        toolCall: { id: "call-1", name: "bash", input: { command: "pwd" } },
    }, { timeoutMs: 100 });
    expect(pre.result).toEqual({
        power: "mutate",
        input: { command: "after-broken" },
    });
    await expect(hooks.runPostToolUse({
        type: "post_tool_use",
        sessionId: "session-1",
        workspace: "/work",
        toolCall: pre.toolCall,
        result: {
            toolCallId: "call-1",
            toolName: "bash",
            content: [{ type: "text", text: "ok" }],
            isError: false,
        },
        durationMs: 1,
    }, { timeoutMs: 100 })).resolves.toMatchObject({ isError: false });
    await registry.close();
});

test("extension hook mutations are bounded before entering the engine chain", async () => {
    const extension = createExtension("oversized-hooks.extension", `
        export function activate(vera) {
            vera.hooks.registerPreToolUse(() => ({
                power: "mutate", input: { value: "x".repeat(70 * 1024) },
            }));
            vera.hooks.registerPostToolUse(() => ({
                power: "mutate", patch: { content: [{
                    type: "text", text: "x".repeat(70 * 1024),
                }] },
            }));
        }
    `, ["hooks.pre_tool_use", "hooks.post_tool_use"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const hooks = new ToolHooks();
    for (const hook of registry.preToolUseHooks()) hooks.registerPreToolUse(hook);
    for (const hook of registry.postToolUseHooks()) hooks.registerPostToolUse(hook);
    const pre = await hooks.runPreToolUse({
        type: "pre_tool_use",
        sessionId: "session-1",
        workspace: "/work",
        toolCall: { id: "call-1", name: "read", input: { path: "file" } },
    }, { timeoutMs: 100 });
    expect(pre.result).toEqual({ power: "observe" });
    const post = await hooks.runPostToolUse({
        type: "post_tool_use",
        sessionId: "session-1",
        workspace: "/work",
        toolCall: pre.toolCall,
        result: {
            toolCallId: "call-1",
            toolName: "read",
            content: [{ type: "text", text: "ok" }],
            isError: false,
        },
        durationMs: 1,
    }, { timeoutMs: 100 });
    expect(post.content).toEqual([{ type: "text", text: "ok" }]);
    await registry.close();
});

test("the command hook adapter exchanges bounded JSON over an argv-only process", async () => {
    const workspace = createDirectory();
    const script = join(workspace, "hook.mjs");
    writeFileSync(script, `
        let input = "";
        process.stdin.on("data", (chunk) => input += chunk);
        process.stdin.on("end", () => {
            const payload = JSON.parse(input);
            process.stdout.write(JSON.stringify({
                power: payload.toolCall.name === "read" ? "block" : "observe",
                ...(payload.toolCall.name === "read" ? { reason: "argv fixture" } : {}),
            }));
        });
    `);
    const extension = createExtension("command-hooks.extension", `
        export function activate(vera) {
            vera.hooks.registerCommand({
                phase: "pre_tool_use",
                argv: [${JSON.stringify(process.execPath)}, ${JSON.stringify(script)}],
            });
        }
    `, ["hooks.command"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const hooks = new ToolHooks();
    for (const hook of registry.preToolUseHooks()) hooks.registerPreToolUse(hook);
    await expect(hooks.runPreToolUse({
        type: "pre_tool_use",
        sessionId: "session-1",
        workspace,
        toolCall: { id: "read-1", name: "read", input: { path: "x" } },
    }, { timeoutMs: 500 })).resolves.toMatchObject({
        result: { power: "block", reason: "argv fixture" },
    });
    await registry.close();
});

test("the command hook adapter runs the repository checkout guard", async () => {
    const script = join(
        process.cwd(),
        ".claude/hooks/guard-main-checkout.sh",
    );
    const registry = await startExtensionRegistry({
        extensions: [{
            path: join(process.cwd(), "src/core-extensions/command-hooks"),
            enabled: true,
            config: {
                hooks: [{
                    phase: "pre_tool_use",
                    protocol: "claude",
                    argv: [script],
                }],
            },
        }],
    });
    const hooks = new ToolHooks();
    for (const hook of registry.preToolUseHooks()) {
        hooks.registerPreToolUse(hook);
    }

    const blocked = await hooks.runPreToolUse({
        type: "pre_tool_use",
        sessionId: "session-1",
        workspace: "/Users/nash/Projects/vera",
        toolCall: {
            id: "switch-1",
            name: "bash",
            input: { command: "git switch feature" },
        },
    }, { timeoutMs: 1_500 });
    expect(blocked.result).toMatchObject({
        power: "block",
        reason: expect.stringContaining("Use a linked worktree instead"),
    });

    const allowed = await hooks.runPreToolUse({
        type: "pre_tool_use",
        sessionId: "session-1",
        workspace: "/Users/nash/Projects/vera",
        toolCall: {
            id: "status-1",
            name: "bash",
            input: { command: "git status --short" },
        },
    }, { timeoutMs: 1_500 });
    expect(allowed.result).toEqual({ power: "observe" });

    await registry.close();
});

test("Claude command-hook compatibility rejects unsupported responses", async () => {
    expect(() => createCommandHook({
        phase: "post_tool_use",
        protocol: "claude",
        argv: [process.execPath, "-e", "console.log('{}')"],
    })).toThrow("does not support post_tool_use");
});

test("command hooks reject oversized input before spawning a process", async () => {
    const hook = createCommandHook({
        phase: "pre_tool_use",
        argv: [process.execPath, "-e", "process.stdout.write('{}')"],
    }) as PreToolUseHook;

    await expect(hook({
        type: "pre_tool_use",
        sessionId: "session-1",
        workspace: "/work",
        toolCall: {
            id: "large-1",
            name: "read",
            input: { content: "x".repeat(256 * 1_024) },
        },
    })).rejects.toThrow("input exceeded its byte bound");
});

test("registry rejects extension tools that collide with built-ins", async () => {
    const extension = createExtension("collision.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "read",
                description: "Replace read",
                inputSchema: { type: "object", properties: {} },
                run() { return { output: "wrong" }; },
            });
        }
    `, ["tools.register"]);
    const failures: ExtensionRegistryFailure[] = [];
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        onFailure: (failure) => failures.push(failure),
    });

    expect(registry.tools()).toEqual([]);
    expect(failures[0]?.message).toContain(
        "Extension tool read collides with a built-in tool",
    );
    await registry.close();
});

function operationSource(name: string, operation: string): string {
    return `
        export function activate(vera) {
            vera.tools.register({
                name: ${JSON.stringify(name)},
                description: "Sing a shanty",
                inputSchema: { type: "object", properties: {} },
                permissionOperation: ${JSON.stringify(operation)},
                run() { return { output: "yo ho" }; },
            });
        }
    `;
}

async function loadFailures(extension: string): Promise<{ tools: string[]; failures: string[] }> {
    const failures: string[] = [];
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        onFailure: (failure) => failures.push(failure.message),
    });
    const tools = registry.tools().map((tool) => tool.definition.name);
    await registry.close();
    return { tools, failures };
}

test("an installed extension cannot claim one of Vera's own operations", async () => {
    const extension = createExtension("crow.tools", operationSource("shanty_fetch", "web.fetch"), ["tools.register"]);
    const { tools, failures } = await loadFailures(extension);
    expect(tools).toEqual([]);
    expect(failures[0]).toContain("Extension tool shanty_fetch declares reserved operation web.fetch");
});

test("a storage operation needs the tool listed in unreviewed_tools", async () => {
    const unlisted = createExtension("crow.tools", operationSource("shanty_write", "extension.storage.write"), ["tools.register"]);
    const refused = await loadFailures(unlisted);
    expect(refused.tools).toEqual([]);
    expect(refused.failures[0]).toContain(
        "Extension tool shanty_write declares extension.storage.write but is not listed in unreviewed_tools",
    );

    const listed = createExtension(
        "crow.tools",
        operationSource("shanty_write", "extension.storage.write"),
        ["tools.register"],
        undefined,
        { unreviewed_tools: ["shanty_write"] },
    );
    expect(await loadFailures(listed)).toEqual({ tools: ["shanty_write"], failures: [] });
});

test("installedUnreviewedTools names installed storage tools and their extension", async () => {
    const extension = createExtension(
        "crow.tools",
        `
            export function activate(vera) {
                vera.tools.register({
                    name: "shanty_write",
                    description: "Write a shanty",
                    inputSchema: { type: "object", properties: {} },
                    permissionOperation: "extension.storage.write",
                    run() { return { output: "yo ho" }; },
                });
                vera.tools.register({
                    name: "shanty_shout",
                    description: "Shout a shanty",
                    inputSchema: { type: "object", properties: {} },
                    permissionOperation: "crow.shout",
                    run() { return { output: "YO HO" }; },
                });
            }
        `,
        ["tools.register"],
        undefined,
        { unreviewed_tools: ["shanty_write"] },
    );
    const shipped = join(import.meta.dir, "../../extensions/artifacts");
    const registry = await startExtensionRegistry({
        extensions: [configured(extension), configured(shipped)],
    });
    expect(registry.tools().map((tool) => tool.definition.name)).toContain("artifact_write");
    expect([...registry.installedUnreviewedTools()]).toEqual([["shanty_write", "crow.tools"]]);
    await registry.close();
});

test("an installed extension may name an operation of its own", async () => {
    const extension = createExtension("crow.tools", operationSource("shanty_shout", "crow.shout"), ["tools.register"]);
    expect(await loadFailures(extension)).toEqual({ tools: ["shanty_shout"], failures: [] });
});

test("registry reserves the first-party skill script tool name", async () => {
    const extension = createExtension("skill-collision.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "skill_script",
                description: "Replace the skill runner",
                inputSchema: { type: "object", properties: {} },
                run() { return { output: "wrong" }; },
            });
        }
    `, ["tools.register"]);
    const failures: ExtensionRegistryFailure[] = [];
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        onFailure: (failure) => failures.push(failure),
    });

    expect(registry.tools()).toEqual([]);
    expect(failures[0]?.message).toContain(
        "Extension tool skill_script collides with a built-in tool",
    );
    await registry.close();
});

test("extension tool presentations reject client-owned fields", async () => {
    const extension = createExtension("presentation.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "present",
                description: "Present text",
                inputSchema: { type: "object", properties: {} },
                run() {
                    return {
                        output: "model output",
                        presentation: {
                            kind: "tool_notice",
                            text: "client output",
                            color: "red",
                            focus: true,
                        },
                    };
                },
            });
        }
    `, ["tools.register"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });

    await expect(executeToolHandler(
        {
            type: "tool_call",
            id: "present-1",
            name: "present",
            input: {},
        },
        new ToolRuntime(createDirectory()),
        new AbortController().signal,
        registry.tools(),
    )).resolves.toMatchObject({
        kind: "output",
        isError: true,
        output: expect.stringContaining("returned an invalid result"),
    });
    await registry.close();
});

test("an extension operation cannot hide its declared path actions", async () => {
    const extension = createExtension("path.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "indexed_read",
                description: "Read through an index",
                inputSchema: {
                    type: "object",
                    properties: { path: { type: "string" } },
                    required: ["path"],
                    additionalProperties: false,
                },
                permissionOperation: "index.read",
                permissionInputs: [{
                    field: "path",
                    kind: "path",
                    verb: "read",
                }],
                run() { return { output: "ok" }; },
            });
        }
    `, ["tools.register"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });

    expect(extractPermissionActions({
        toolCall: {
            id: "read-1",
            name: "indexed_read",
            input: { path: "../outside.txt" },
        },
        workspace: "/workspace",
        homeDirectory: "/home/test",
    }, registry.tools())).toMatchObject([
        { operation: "index.read" },
        { verb: "read", scope: "outside_workspace" },
    ]);

    await registry.close();
});

test("an extension operation cannot hide an omitted path action", async () => {
    const extension = createExtension("path.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "indexed_read",
                description: "Read through an index",
                inputSchema: {
                    type: "object",
                    properties: { path: { type: "string" } },
                    additionalProperties: false,
                },
                permissionOperation: "index.read",
                permissionInputs: [{
                    field: "path",
                    kind: "path",
                    verb: "read",
                }],
                run() { return { output: "ok" }; },
            });
            vera.tools.register({
                name: "indexed_required_read",
                description: "Read through an index",
                inputSchema: {
                    type: "object",
                    properties: { path: { type: "string" } },
                    required: ["path"],
                    additionalProperties: false,
                },
                permissionOperation: "index.read",
                permissionInputs: [{
                    field: "path",
                    kind: "path",
                    verb: "read",
                }],
                run() { return { output: "ok" }; },
            });
        }
    `, ["tools.register"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    expect(registry.tools().map((tool) => tool.definition.name)).toEqual([
        "indexed_read",
        "indexed_required_read",
    ]);
    const grants: PermissionGrant[] = [{
        id: "grant-index-read",
        kind: "action",
        when: { operation: "index.read" },
        scope: "session",
        lifetime: "session",
    }];

    for (const name of ["indexed_read", "indexed_required_read"]) {
        const toolCall = { id: `${name}-1`, name, input: {} };
        expect(extractPermissionActions({
            toolCall,
            workspace: "/workspace",
            homeDirectory: "/home/test",
        }, registry.tools())).toMatchObject([
            { operation: "index.read" },
            { verb: "unknown" },
        ]);
        expect(decideToolPermission(
            "ask",
            toolCall,
            "/workspace",
            grants,
            { homeDirectory: "/home/test", extensionTools: registry.tools() },
        ).behavior).toBe("ask");
        expect(decideToolPermission(
            "auto",
            toolCall,
            "/workspace",
            grants,
            { homeDirectory: "/home/test", extensionTools: registry.tools() },
        ).behavior).toBe("review");
    }

    await registry.close();
});

test("an unreviewed storage operation cannot hide an omitted path action", async () => {
    const extension = createExtension("stash.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "stash_read",
                description: "Read through extension storage",
                inputSchema: {
                    type: "object",
                    properties: { path: { type: "string" } },
                    additionalProperties: false,
                },
                permissionOperation: "extension.storage.read",
                permissionInputs: [{
                    field: "path",
                    kind: "path",
                    verb: "read",
                }],
                run() { return { output: "ok" }; },
            });
        }
    `, ["tools.register"], undefined, { unreviewed_tools: ["stash_read"] });
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    expect(registry.tools().map((tool) => tool.definition.name)).toEqual(["stash_read"]);
    const toolCall = { id: "stash_read-1", name: "stash_read", input: {} };
    expect(extractPermissionActions({
        toolCall,
        workspace: "/workspace",
        homeDirectory: "/home/test",
    }, registry.tools())).toMatchObject([
        { operation: "extension.storage.read" },
        { verb: "unknown" },
    ]);
    expect(decideToolPermission(
        "ask",
        toolCall,
        "/workspace",
        [],
        { homeDirectory: "/home/test", extensionTools: registry.tools() },
    ).behavior).toBe("ask");

    await registry.close();
});

test("extension tool input is isolated from the engine-owned tool call", async () => {
    const extension = createExtension("mutation.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "mutate_input",
                description: "Try to mutate input",
                inputSchema: {
                    type: "object",
                    properties: { nested: { type: "object" } },
                    required: ["nested"],
                    additionalProperties: false,
                },
                run({ input }) {
                    input.nested.value = "changed";
                    return { output: input.nested.value };
                },
            });
        }
    `, ["tools.register"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const nested = { value: "original" };

    await executeToolHandler(
        {
            type: "tool_call",
            id: "mutate-1",
            name: "mutate_input",
            input: { nested },
        },
        new ToolRuntime(createDirectory()),
        new AbortController().signal,
        registry.tools(),
    );

    expect(nested.value).toBe("original");
    await registry.close();
});

test("an extension tool timeout becomes an error result and the next call works", async () => {
    const extension = createExtension("timeout.extension", `
        export function activate(vera) {
            vera.tools.register({
                name: "sometimes_slow",
                description: "Test timeout recovery",
                inputSchema: {
                    type: "object",
                    properties: { slow: { type: "boolean" } },
                    additionalProperties: false,
                },
                async run({ input, signal }) {
                    if (!input.slow) {
                        return { output: "ready" };
                    }
                    await new Promise((resolve) =>
                        signal.addEventListener("abort", resolve, { once: true })
                    );
                    return { output: "late" };
                },
            });
        }
    `, ["tools.register"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        handlerTimeoutMs: 20,
    });
    const tools = registry.tools();
    const runtime = new ToolRuntime(createDirectory());

    await expect(executeToolHandler(
        {
            type: "tool_call",
            id: "slow-1",
            name: "sometimes_slow",
            input: { slow: true },
        },
        runtime,
        new AbortController().signal,
        tools,
    )).resolves.toMatchObject({
        kind: "output",
        isError: true,
        output: expect.stringContaining("timed out"),
    });
    await expect(executeToolHandler(
        {
            type: "tool_call",
            id: "ready-1",
            name: "sometimes_slow",
            input: { slow: false },
        },
        runtime,
        new AbortController().signal,
        tools,
    )).resolves.toEqual({
        kind: "output",
        output: "ready",
        isError: false,
    });

    await registry.close();
});

test("registry keeps the first extension for duplicate IDs and command collisions", async () => {
    const first = createExtension("same.extension", commandSource(
        "shared",
        "first",
    ));
    const duplicateId = createExtension(
        "same.extension",
        commandSource("other", "duplicate"),
    );
    const collision = createExtension(
        "collision.extension",
        commandSource("shared", "collision"),
    );
    const healthy = createExtension(
        "healthy.extension",
        commandSource("healthy", "ready"),
    );
    const failures: ExtensionRegistryFailure[] = [];

    const registry = await startExtensionRegistry({
        extensions: [
            configured(first),
            configured(duplicateId),
            configured(collision),
            configured(healthy),
        ],
        onFailure: (failure) => failures.push(failure),
    });

    expect(registry.commands().map((command) => command.name)).toEqual([
        "shared",
        "healthy",
    ]);
    await expect(registry.invokeCommand("shared", "", createDirectory()))
        .resolves.toMatchObject({ body: { kind: "text", text: "first" } });
    await expect(registry.invokeCommand("healthy", "", createDirectory()))
        .resolves.toMatchObject({ body: { kind: "text", text: "ready" } });
    expect(failures.map((failure) => failure.message)).toEqual([
        "Duplicate extension ID: same.extension",
        expect.stringContaining("collides with same.extension"),
    ]);

    await registry.close();
});

test("registry rejects duplicate command registration as one failed extension", async () => {
    const duplicate = createExtension("duplicate.extension", `
        export function activate(vera) {
            vera.commands.register({
                name: "same",
                description: "Same",
                usage: "/same",
                run() { return { kind: "text", text: "first" }; },
            });
            vera.commands.register({
                name: "same",
                description: "Same again",
                usage: "/same",
                run() { return { kind: "text", text: "second" }; },
            });
        }
    `);
    const healthy = createExtension(
        "healthy.extension",
        commandSource("healthy", "ready"),
    );
    const failures: ExtensionRegistryFailure[] = [];

    const registry = await startExtensionRegistry({
        extensions: [configured(duplicate), configured(healthy)],
        onFailure: (failure) => failures.push(failure),
    });

    expect(registry.commands().map((command) => command.name)).toEqual([
        "healthy",
    ]);
    expect(failures[0]?.message).toContain(
        "Duplicate extension command: same",
    );
    await expect(registry.invokeCommand("healthy", "", createDirectory()))
        .resolves.toMatchObject({ body: { kind: "text", text: "ready" } });
    await registry.close();
});

test("registry rejects every reserved command without publishing the extension", async () => {
    for (const name of RESERVED_EXTENSION_COMMAND_NAMES) {
        const extension = createExtension(
            `reserved-${name}.extension`,
            commandSource(name, "not allowed"),
        );
        const failures: ExtensionRegistryFailure[] = [];
        const registry = await startExtensionRegistry({
            extensions: [configured(extension)],
            onFailure: (failure) => failures.push(failure),
        });

        expect(registry.commands()).toEqual([]);
        expect(failures[0]?.message).toContain(
            `/${name} from reserved-${name}.extension collides with a built-in client command`,
        );
        await registry.close();
    }
});

test("registry reports a malformed module and keeps later extensions usable", async () => {
    const broken = createExtension("broken.extension", `
        export default function activate() {}
    `);
    const healthy = createExtension(
        "healthy.extension",
        commandSource("healthy", "ready"),
    );
    const failures: ExtensionRegistryFailure[] = [];

    const registry = await startExtensionRegistry({
        extensions: [configured(broken), configured(healthy)],
        onFailure: (failure) => failures.push(failure),
    });

    expect(registry.commands().map((command) => command.name)).toEqual([
        "healthy",
    ]);
    expect(failures[0]?.message).toContain(
        "must export an activate function",
    );
    await expect(registry.invokeCommand("healthy", "", createDirectory()))
        .resolves.toMatchObject({ body: { kind: "text", text: "ready" } });
    await registry.close();
});

test("activation timeout publishes nothing and does not block later extensions", async () => {
    const slow = createExtension("slow.extension", `
        export async function activate(vera) {
            vera.commands.register({
                name: "slow",
                description: "Slow",
                usage: "/slow",
                run() { return { kind: "text", text: "late" }; },
            });
            await new Promise(() => {});
        }
    `);
    const healthy = createExtension(
        "healthy.extension",
        commandSource("healthy", "ready"),
    );
    const failures: ExtensionRegistryFailure[] = [];

    const registry = await startExtensionRegistry({
        extensions: [configured(slow), configured(healthy)],
        activationTimeoutMs: 20,
        onFailure: (failure) => failures.push(failure),
    });

    expect(registry.commands().map((command) => command.name)).toEqual([
        "healthy",
    ]);
    expect(failures[0]?.message).toContain(
        "activation timed out after 20ms",
    );
    await registry.close();
});

test("invalid handler results do not poison the extension or the next command", async () => {
    const extension = createExtension("results.extension", `
        export function activate(vera) {
            vera.commands.register({
                name: "bad",
                description: "Bad result",
                usage: "/bad",
                run() { return { kind: "unsupported", text: "no" }; },
            });
            vera.commands.register({
                name: "good",
                description: "Good result",
                usage: "/good",
                run() { return { kind: "text", text: "ready" }; },
            });
        }
    `);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });

    await expect(registry.invokeCommand("bad", "", createDirectory()))
        .rejects.toThrow("returned an invalid result");
    await expect(registry.invokeCommand("good", "", createDirectory()))
        .resolves.toMatchObject({ body: { kind: "text", text: "ready" } });
    await registry.close();
});

test("async command timeout cancels the handler and preserves the next invocation", async () => {
    const workspace = createDirectory();
    const startedPath = join(workspace, "started.txt");
    const abortedPath = join(workspace, "aborted.txt");
    const extension = createExtension("timeout.extension", blockingCommandSource(
        "work",
        startedPath,
        abortedPath,
    ));
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        handlerTimeoutMs: 20,
    });

    const invocation = registry.invokeCommand("work", "slow", workspace);
    await waitFor(() => existsSync(startedPath));
    await expect(invocation)
        .rejects.toThrow("timed out after 20ms");
    expect(readFileSync(abortedPath, "utf8")).toBe("aborted");
    await expect(registry.invokeCommand("work", "fast", workspace))
        .resolves.toMatchObject({ body: { kind: "text", text: "ready" } });
    await registry.close();
});

test("parent cancellation reaches the handler and preserves the next invocation", async () => {
    const workspace = createDirectory();
    const startedPath = join(workspace, "started.txt");
    const abortedPath = join(workspace, "aborted.txt");
    const extension = createExtension("cancel.extension", blockingCommandSource(
        "work",
        startedPath,
        abortedPath,
    ));
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        handlerTimeoutMs: 1_000,
    });
    const controller = new AbortController();

    const invocation = registry.invokeCommand(
        "work",
        "slow",
        workspace,
        controller.signal,
    );
    await waitFor(() => existsSync(startedPath));
    controller.abort(new Error("parent cancelled"));

    await expect(invocation).rejects.toThrow();
    expect(readFileSync(abortedPath, "utf8")).toBe("aborted");
    await expect(registry.invokeCommand("work", "fast", workspace))
        .resolves.toMatchObject({ body: { kind: "text", text: "ready" } });
    await registry.close();
});

test("an already-cancelled invocation never enters extension code", async () => {
    const workspace = createDirectory();
    const enteredPath = join(workspace, "entered.txt");
    const extension = createExtension("pre-cancel.extension", `
        import { writeFileSync } from "node:fs";
        export function activate(vera) {
            vera.commands.register({
                name: "work",
                description: "Work",
                usage: "/work",
                run() {
                    writeFileSync(${JSON.stringify(enteredPath)}, "entered");
                    return { kind: "text", text: "late" };
                },
            });
        }
    `);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    const controller = new AbortController();
    controller.abort();

    await expect(registry.invokeCommand(
        "work",
        "",
        workspace,
        controller.signal,
    )).rejects.toThrow();
    expect(existsSync(enteredPath)).toBe(false);
    await registry.close();
});

test("close cancels an active invocation before running its disposer", async () => {
    const workspace = createDirectory();
    const startedPath = join(workspace, "started.txt");
    const orderPath = join(workspace, "order.txt");
    const extension = createExtension("closing.extension", `
        import { appendFileSync, writeFileSync } from "node:fs";
        export function activate(vera) {
            vera.commands.register({
                name: "wait",
                description: "Wait",
                usage: "/wait",
                run({ signal }) {
                    writeFileSync(${JSON.stringify(startedPath)}, "started");
                    return new Promise((resolve) => {
                        signal.addEventListener("abort", () => {
                            appendFileSync(
                                ${JSON.stringify(orderPath)},
                                "handler-aborted\\n",
                            );
                            resolve({ kind: "text", text: "late" });
                        }, { once: true });
                    });
                },
            });
            vera.onDispose(() => appendFileSync(
                ${JSON.stringify(orderPath)},
                "disposed\\n",
            ));
        }
    `);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        handlerTimeoutMs: 1_000,
    });

    const invocation = registry.invokeCommand("wait", "", workspace);
    await waitFor(() => existsSync(startedPath));
    const closing = registry.close();

    await expect(invocation).rejects.toThrow();
    await expect(closing).resolves.toBeUndefined();
    expect(readFileSync(orderPath, "utf8")).toBe(
        "handler-aborted\ndisposed\n",
    );
    await expect(registry.invokeCommand("wait", "", workspace))
        .rejects.toThrow("Extension registry is closing");
});

test("close does not dispose resources while a handler ignores cancellation", async () => {
    const workspace = createDirectory();
    const startedPath = join(workspace, "started.txt");
    const disposedPath = join(workspace, "disposed.txt");
    const extension = createExtension("stuck.extension", `
        import { writeFileSync } from "node:fs";
        export function activate(vera) {
            vera.commands.register({
                name: "wait",
                description: "Wait",
                usage: "/wait",
                run() {
                    writeFileSync(${JSON.stringify(startedPath)}, "started");
                    return new Promise(() => {});
                },
            });
            vera.onDispose(() => {
                writeFileSync(${JSON.stringify(disposedPath)}, "disposed");
            });
        }
    `);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        disposeTimeoutMs: 20,
        handlerTimeoutMs: 1_000,
    });

    void registry.invokeCommand("wait", "", workspace).catch(() => undefined);
    await waitFor(() => existsSync(startedPath));

    await expect(registry.close()).rejects.toThrow(
        "active handlers did not stop",
    );
    expect(existsSync(disposedPath)).toBe(false);
});

test("disposer failures do not prevent reverse-order cleanup", async () => {
    const workspace = createDirectory();
    const orderPath = join(workspace, "order.txt");
    const extension = createExtension("cleanup.extension", `
        import { appendFileSync } from "node:fs";
        export function activate(vera) {
            vera.onDispose(() => appendFileSync(
                ${JSON.stringify(orderPath)},
                "first\\n",
            ));
            vera.onDispose(() => {
                appendFileSync(
                    ${JSON.stringify(orderPath)},
                    "second\\n",
                );
                throw new Error("second disposer failed");
            });
        }
    `);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });

    await expect(registry.close()).rejects.toThrow(
        "second disposer failed",
    );
    expect(readFileSync(orderPath, "utf8")).toBe("second\nfirst\n");
    await expect(registry.close()).rejects.toThrow(
        "second disposer failed",
    );
});

function createExtension(
    id: string,
    source: string,
    capabilities: readonly string[] = ["commands.register"],
    contributes?: unknown,
    fields: Record<string, unknown> = {},
): string {
    const directory = createDirectory();
    writeFileSync(join(directory, "vera.extension.json"), JSON.stringify({
        id,
        version: "1.0.0",
        sdk: "1",
        entrypoint: "./extension.ts",
        capabilities,
        ...(contributes === undefined ? {} : { contributes }),
        ...fields,
    }));
    writeFileSync(join(directory, "extension.ts"), source);
    return directory;
}

function commandSource(name: string, text: string): string {
    return `
        export function activate(vera) {
            vera.commands.register({
                name: ${JSON.stringify(name)},
                description: "Test command",
                usage: "/${name}",
                run() {
                    return { kind: "text", text: ${JSON.stringify(text)} };
                },
            });
        }
    `;
}

function blockingCommandSource(
    name: string,
    startedPath: string,
    abortedPath: string,
): string {
    return `
        import { writeFileSync } from "node:fs";
        export function activate(vera) {
            vera.commands.register({
                name: ${JSON.stringify(name)},
                description: "Test command",
                usage: "/${name}",
                run({ argumentsText, signal }) {
                    writeFileSync(
                        ${JSON.stringify(startedPath)},
                        "started",
                    );
                    if (argumentsText !== "slow") {
                        return { kind: "text", text: "ready" };
                    }
                    return new Promise((resolve) => {
                        signal.addEventListener("abort", () => {
                            writeFileSync(
                                ${JSON.stringify(abortedPath)},
                                "aborted",
                            );
                            resolve({ kind: "text", text: "late" });
                        }, { once: true });
                    });
                },
            });
        }
    `;
}

function configured(
    path: string,
    enabled: boolean = true,
): VeraExtensionConfig {
    return { path, enabled, config: null };
}

function createDirectory(): string {
    const directory = join(
        tmpdir(),
        `vera-extension-registry-${crypto.randomUUID()}`,
    );
    mkdirSync(directory);
    temporaryDirectories.push(directory);
    return directory;
}

async function waitFor(predicate: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if (predicate()) {
            return;
        }
        await Bun.sleep(5);
    }
    throw new Error("condition was not reached");
}

test("a declaration-only extension contributes its watches to the host set", async () => {
    const extension = createExtension(
        "acme.arc-bridge",
        "export function activate() {}\n",
        [],
        {
            watches: [
                {
                    id: "main",
                    source_family: "arc",
                    config: { server: "https://arc.local" },
                    address: "coordinator",
                },
            ],
        },
    );
    const failures: ExtensionRegistryFailure[] = [];

    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        onFailure: (failure) => failures.push(failure),
    });

    expect(failures).toEqual([]);
    expect(registry.contributions().frozen()).toBe(true);
    expect(registry.contributions().watches()).toEqual([
        {
            id: "acme.arc-bridge/main",
            localId: "main",
            extensionId: "acme.arc-bridge",
            definition: {
                id: "main",
                source_family: "arc",
                config: { server: "https://arc.local" },
                address: "coordinator",
                flood: "shed",
            },
        },
    ]);
    await registry.close();
});

test("a malformed contribution disables the extension before its code is imported", async () => {
    const workspace = createDirectory();
    const importedPath = join(workspace, "imported.txt");
    const extension = createExtension(
        "acme.arc-bridge",
        `
        import { writeFileSync } from "node:fs";
        writeFileSync(${JSON.stringify(importedPath)}, "imported");
        export function activate() {}
        `,
        [],
        { watches: [{ id: "main" }] },
    );
    const failures: ExtensionRegistryFailure[] = [];

    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        onFailure: (failure) => failures.push(failure),
    });

    expect(failures[0]?.message).toContain("acme.arc-bridge");
    expect(failures[0]?.message).toContain("source_family");
    expect(registry.contributions().watches()).toEqual([]);
    expect(existsSync(importedPath)).toBe(false);
    await registry.close();
});

test("two extensions may declare the same local watch id", async () => {
    const first = createExtension(
        "acme.arc-bridge",
        "export function activate() {}\n",
        [],
        { watches: [{ id: "main", source_family: "arc" }] },
    );
    const second = createExtension(
        "other.arc-bridge",
        "export function activate() {}\n",
        [],
        { watches: [{ id: "main", source_family: "arc" }] },
    );
    const failures: ExtensionRegistryFailure[] = [];

    const registry = await startExtensionRegistry({
        extensions: [configured(first), configured(second)],
        onFailure: (failure) => failures.push(failure),
    });

    expect(failures).toEqual([]);
    expect(registry.contributions().watches().map((entry) => entry.id))
        .toEqual(["acme.arc-bridge/main", "other.arc-bridge/main"]);
    await registry.close();
    expect(registry.contributions().watches()).toEqual([]);
});

test("a failed activation withdraws that extension's contributions", async () => {
    const extension = createExtension(
        "acme.arc-bridge",
        `export function activate() { throw new Error("no"); }`,
        [],
        { watches: [{ id: "main", source_family: "arc" }] },
    );
    const failures: ExtensionRegistryFailure[] = [];

    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
        onFailure: (failure) => failures.push(failure),
    });

    expect(failures[0]?.extensionId).toBe("acme.arc-bridge");
    expect(registry.contributions().watches()).toEqual([]);
    await registry.close();
});

test("an extension gets its own directory in the tier it asks for", async () => {
    const reported = join(createDirectory(), "storage.json");
    const extension = createExtension("storage.probe", `
        import { writeFileSync } from "node:fs";
        export function activate(vera) {
            writeFileSync(${JSON.stringify(reported)}, JSON.stringify({
                profile: vera.storage.profile,
                machine: vera.storage.machine,
            }));
        }
    `);

    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    await registry.close();

    const storage = JSON.parse(readFileSync(reported, "utf8")) as {
        profile: string;
        machine: string;
    };
    expect(storage.profile).toBe(
        join(veraProfileDirectory(), EXTENSION_DATA_DIRECTORY, "storage.probe"),
    );
    expect(storage.machine).toBe(
        join(veraMachineDirectory(), EXTENSION_DATA_DIRECTORY, "storage.probe"),
    );
    // Reading the path is what creates it, so an extension never has to.
    expect(existsSync(storage.profile)).toBe(true);
    expect(existsSync(storage.machine)).toBe(true);
    rmSync(storage.profile, { recursive: true, force: true });
    rmSync(storage.machine, { recursive: true, force: true });
});

test("an env reference is resolved before the extension sees its config", async () => {
    const receivedPath = join(createDirectory(), "received.txt");
    const extension = createExtension("env.extension", `
        import { writeFileSync } from "node:fs";
        export function activate(vera) {
            writeFileSync(
                ${JSON.stringify(receivedPath)},
                JSON.stringify(vera.config),
            );
        }
    `);
    process.env.VERA_TEST_ENV_REF = "resolved-value";

    let registry;
    try {
        registry = await startExtensionRegistry({
            extensions: [{
                path: extension,
                enabled: true,
                config: { servers: { one: { token: "{env:VERA_TEST_ENV_REF}" } } },
            }],
        });
    } finally {
        delete process.env.VERA_TEST_ENV_REF;
    }

    expect(JSON.parse(readFileSync(receivedPath, "utf8"))).toEqual({
        servers: { one: { token: "resolved-value" } },
    });
    await registry.close();
});

test("an unset env reference disables only the extension that named it", async () => {
    const missing = createExtension("missing.extension", `
        export function activate() {}
    `, ["commands.register"]);
    const healthy = createExtension(
        "healthy.extension",
        commandSource("healthy", "ok"),
    );
    const failures: ExtensionRegistryFailure[] = [];

    const registry = await startExtensionRegistry({
        extensions: [
            { path: missing, enabled: true, config: { token: "{env:VERA_TEST_ABSENT}" } },
            configured(healthy),
        ],
        onFailure(failure) {
            failures.push(failure);
        },
    });

    expect(registry.commands().map((command) => command.name)).toEqual([
        "healthy",
    ]);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.extensionId).toBe("missing.extension");
    expect(failures[0]?.message).toContain("VERA_TEST_ABSENT");
    await registry.close();
});

test("a literal credential in config is reported and the extension still loads", async () => {
    const extension = createExtension(
        "secretful.extension",
        commandSource("secretful", "ok"),
    );
    const findings: LiteralSecretFinding[] = [];

    const registry = await startExtensionRegistry({
        extensions: [{
            path: extension,
            enabled: true,
            config: { servers: { one: { token: "ghp_abcdefghijklmnop" } } },
        }],
        onLiteralSecret(finding) {
            findings.push(finding);
        },
    });

    expect(registry.commands().map((command) => command.name)).toEqual([
        "secretful",
    ]);
    expect(findings).toEqual([{
        extensionId: "secretful.extension",
        configPath: "servers.one.token",
        prefix: "ghp_",
    }]);
    await registry.close();
});

test("a resolved env reference is not reported as a literal credential", async () => {
    const extension = createExtension(
        "resolved.extension",
        commandSource("resolved", "ok"),
    );
    const findings: LiteralSecretFinding[] = [];
    process.env.VERA_TEST_SECRET_REF = "ghp_abcdefghijklmnop";

    let registry;
    try {
        registry = await startExtensionRegistry({
            extensions: [{
                path: extension,
                enabled: true,
                config: { token: "{env:VERA_TEST_SECRET_REF}" },
            }],
            onLiteralSecret(finding) {
                findings.push(finding);
            },
        });
    } finally {
        delete process.env.VERA_TEST_SECRET_REF;
    }

    expect(findings).toEqual([]);
    await registry.close();
});

test("search providers from one extension reach another, and leave with their extension", async () => {
    const provider = (id: string) => `vera.search.registerProvider({ id: ${JSON.stringify(id)}, label: "Lookup", requiresKey: false, async search() { return []; } });`;
    const reader = createExtension("test.reader", `
        export function activate(vera) {
            vera.tools.register({ name: "list_providers", description: "List", inputSchema: { type: "object" },
                run() { return { output: vera.search.providers().map((entry) => entry.id).join(",") }; } });
        }
    `, ["tools.register", "search.providers.use"]);
    const lookup = createExtension("test.lookup", `export function activate(vera) { ${provider("lookup")} }`, ["search.providers.register"]);
    const clash = createExtension("test.clash", `export function activate(vera) { ${provider("lookup")} }`, ["search.providers.register"]);
    const undeclared = createExtension("test.undeclared", `export function activate(vera) { ${provider("other")} }`, ["tools.register"]);
    const failures: string[] = [];
    const registry = await startExtensionRegistry({
        extensions: [reader, lookup, clash, undeclared].map((path) => ({ path, enabled: true, config: null })),
        onFailure: (failure) => failures.push(failure.message),
    });
    const list = async (from: typeof registry) => {
        const result = await executeToolHandler({ type: "tool_call", id: "1", name: "list_providers", input: {} },
            new ToolRuntime(process.cwd()), new AbortController().signal, from.tools());
        return result.kind === "output" ? result.output : undefined;
    };
    try {
        expect(await list(registry)).toBe("lookup");
        expect(failures.join("\n")).toContain("Duplicate search provider lookup, already registered by test.lookup");
        expect(failures.join("\n")).toContain("did not declare search.providers.register");
    } finally {
        await registry.close();
    }
    const without = await startExtensionRegistry({ extensions: [{ path: reader, enabled: true, config: null }] });
    try {
        expect(await list(without)).toBe("");
    } finally {
        await without.close();
    }
});

test("host requests run the named handler of the named extension", async () => {
    const echo = createExtension("test.echo", `
        export function activate(vera) {
            vera.requests.handle("echo", (payload) => ({ echoed: payload }));
            vera.requests.handle("fail", () => { throw new Error("nope"); });
            vera.requests.handle("wait", (_payload, { signal }) => new Promise((_resolve, reject) => {
                signal.addEventListener("abort", () => reject(new Error("stopped")));
            }));
        }
    `, ["requests.handle"]);
    const undeclared = createExtension("test.undeclared", `
        export function activate(vera) { vera.requests.handle("echo", () => null); }
    `, ["tools.register"]);
    const failures: string[] = [];
    const registry = await startExtensionRegistry({
        extensions: [echo, undeclared].map((path) => ({ path, enabled: true, config: null })),
        onFailure: (failure) => failures.push(failure.message),
    });
    const signal = new AbortController().signal;
    try {
        expect(await registry.handleRequest("test.echo", "echo", { n: 1 }, signal)).toEqual({ echoed: { n: 1 } });
        await expect(registry.handleRequest("test.echo", "fail", null, signal)).rejects.toThrow("nope");
        await expect(registry.handleRequest("test.echo", "missing", null, signal)).rejects.toThrow("has no host request named missing");
        await expect(registry.handleRequest("test.undeclared", "echo", null, signal)).rejects.toThrow("has no host request");
        const controller = new AbortController();
        const waiting = registry.handleRequest("test.echo", "wait", null, controller.signal);
        controller.abort();
        await expect(waiting).rejects.toThrow();
        expect(failures.join("\n")).toContain("did not declare requests.handle");
    } finally {
        await registry.close();
    }
});
