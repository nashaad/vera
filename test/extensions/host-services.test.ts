import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    ModelAssignmentUnavailableError,
    notifyObservers,
    notifyTurnFinished,
    type ExtensionHostServices,
    type ExtensionInvestigateCall,
    type ExtensionOneshotCall,
    type ExtensionSessionAskCall,
} from "../../src/extensions/host-services.ts";
import {
    startExtensionRegistry,
    type ExtensionRegistryFailure,
} from "../../src/extensions/registry.ts";
import type {
    ContextSizeTriggerHookPayload,
    PreCompactHookPayload,
    SessionEndHookPayload,
    SessionUpdatedHookPayload,
    SubagentFinishedHookPayload,
    TurnFinishedHookPayload,
} from "../../src/sdk/hooks.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

const payload: TurnFinishedHookPayload = {
    type: "turn_finished",
    sessionId: "session-1",
    workspace: "/deck",
    outcome: "completed",
    turns: 1,
    spawned: false,
    prompt: "plot a course for the shiny buttons",
    reply: "Course set, cap'n.",
};

test("turn-finished hooks need their capability and register only while activating", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const denied = createExtension("denied-turn.extension", `
        export function activate(vera) {
            vera.hooks.registerTurnFinished(() => {});
        }
    `);
    const deniedRegistry = await startExtensionRegistry({
        extensions: [configured(denied)],
        onFailure: (failure) => failures.push(failure),
    });
    expect(deniedRegistry.turnFinishedHooks()).toEqual([]);
    expect(failures[0]?.message).toContain("hooks.turn_finished");
    await deniedRegistry.close();

    const late = createExtension("late-turn.extension", `
        export let lateError;
        export function activate(vera) {
            vera.hooks.registerTurnFinished((payload) => {
                globalThis.__turnSeen = payload.prompt;
                try {
                    vera.hooks.registerTurnFinished(() => {});
                } catch (error) {
                    globalThis.__lateError = error.message;
                }
            });
        }
    `, ["hooks.turn_finished"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(late)],
    });
    expect(registry.turnFinishedHooks().map((hook) => hook.extensionId))
        .toEqual(["late-turn.extension"]);
    notifyTurnFinished(registry.turnFinishedHooks(), payload, () => {});
    await waitFor(() => globals().__lateError !== undefined);
    expect(globals().__turnSeen).toBe(payload.prompt);
    expect(registry.turnFinishedHooks()).toHaveLength(1);
    await registry.close();
});

test("a failing turn-finished hook is reported and does not stop the others", async () => {
    const seen: string[] = [];
    const failures: string[] = [];
    notifyTurnFinished([
        { extensionId: "broken", run: () => { throw new Error("kraken"); } },
        { extensionId: "rejects", run: async () => { throw new Error("squall"); } },
        { extensionId: "fine", run: (event) => { seen.push(event.sessionId); } },
    ], payload, (id, message) => failures.push(`${id}: ${message}`));
    await waitFor(() => failures.length === 2 && seen.length === 1);
    expect(failures.sort()).toEqual(["broken: kraken", "rejects: squall"]);
});

test("a turn-finished hook with no reachable model is not reported", async () => {
    const failures: string[] = [];
    const seen: string[] = [];
    notifyTurnFinished([
        {
            extensionId: "titles",
            run: () => { throw new ModelAssignmentUnavailableError("snappy"); },
        },
        { extensionId: "fine", run: (event) => { seen.push(event.sessionId); } },
    ], payload, (id, message) => failures.push(`${id}: ${message}`));
    await waitFor(() => seen.length === 1);
    expect(failures).toEqual([]);
});

test("each turn-finished hook gets its own copy of the payload", async () => {
    const prompts: string[] = [];
    notifyTurnFinished([
        { extensionId: "mutator", run: (event) => { (event as { prompt: string }).prompt = "mutiny"; } },
        { extensionId: "reader", run: (event) => { prompts.push(event.prompt); } },
    ], payload, () => {});
    await waitFor(() => prompts.length === 1);
    expect(prompts).toEqual([payload.prompt]);
});

test("pre-compact hooks need their capability and get the payload", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const denied = createExtension("denied-compact.extension", `
        export function activate(vera) {
            vera.hooks.registerPreCompact(() => {});
        }
    `);
    const deniedRegistry = await startExtensionRegistry({
        extensions: [configured(denied)],
        onFailure: (failure) => failures.push(failure),
    });
    expect(deniedRegistry.preCompactHooks()).toEqual([]);
    expect(failures[0]?.message).toContain("hooks.pre_compact");
    await deniedRegistry.close();

    const ledger = createExtension("ledger.extension", `
        export function activate(vera) {
            vera.hooks.registerPreCompact((payload) => {
                globalThis.__compactSeen = payload.reason + " " + payload.tokens;
            });
        }
    `, ["hooks.pre_compact"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(ledger)],
    });
    const compacting: PreCompactHookPayload = {
        type: "pre_compact",
        sessionId: "session-1",
        workspace: "/deck",
        reason: "automatic",
        tokens: 182_000,
        capacity: 200_000,
        spawned: false,
    };
    expect(registry.preCompactHooks().map((hook) => hook.extensionId))
        .toEqual(["ledger.extension"]);
    notifyObservers(registry.preCompactHooks(), compacting, () => {});
    await waitFor(() => globals().__compactSeen !== undefined);
    expect(globals().__compactSeen).toBe("automatic 182000");
    await registry.close();
});

test("context-size-trigger hooks need their capability and get the payload", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const denied = createExtension("denied-trigger.extension", `
        export function activate(vera) {
            vera.hooks.registerContextSizeTrigger(() => {});
        }
    `);
    const deniedRegistry = await startExtensionRegistry({
        extensions: [configured(denied)],
        onFailure: (failure) => failures.push(failure),
    });
    expect(deniedRegistry.contextSizeTriggerHooks()).toEqual([]);
    expect(failures[0]?.message).toContain("hooks.context_size_trigger");
    await deniedRegistry.close();

    const ledger = createExtension("trigger-ledger.extension", `
        export function activate(vera) {
            vera.hooks.registerContextSizeTrigger((payload) => {
                globalThis.__triggerSeen = payload.reason + " "
                    + payload.actions.join(",") + " " + payload.tokensAfter;
            });
        }
    `, ["hooks.context_size_trigger"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(ledger)],
    });
    const trigger: ContextSizeTriggerHookPayload = {
        type: "context_size_trigger",
        sessionId: "session-1",
        workspace: "/deck",
        reason: "pressure",
        policy: { id: "trim", kind: "every_n" },
        actions: ["trim"],
        tokens: 132_000,
        tokensAfter: 118_000,
        capacity: 200_000,
        spawned: false,
    };
    expect(registry.contextSizeTriggerHooks().map((hook) => hook.extensionId))
        .toEqual(["trigger-ledger.extension"]);
    notifyObservers(registry.contextSizeTriggerHooks(), trigger, () => {});
    await waitFor(() => globals().__triggerSeen !== undefined);
    expect(globals().__triggerSeen).toBe("pressure trim 118000");
    await registry.close();
});

test("model, title, ask, send and investigate calls are capability-gated, wait for the host, and stop at close", async () => {
    const extension = createExtension("host.extension", `
        export function activate(vera) {
            globalThis.__hostApi = vera;
        }
    `, ["model.oneshot", "sessions.title", "sessions.ask", "sessions.send", "sessions.show", "agents.investigate"]);
    const bare = createExtension("bare.extension", `
        export function activate(vera) {
            globalThis.__bareApi = vera;
        }
    `);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension), configured(bare)],
    });
    const api = globals().__hostApi as HostApi;
    const bareApi = globals().__bareApi as HostApi;
    const request = {
        assignment: "snappy",
        messages: [{ role: "user", text: "name this voyage" }],
    };

    await expect(bareApi.model.oneshot(request)).rejects.toThrow("model.oneshot");
    await expect(bareApi.sessions.setTitle("session-1", "Loot")).rejects.toThrow("sessions.title");
    await expect(api.model.oneshot(request)).rejects.toThrow("not ready");
    await expect(api.sessions.setTitle("session-1", "Loot")).rejects.toThrow("not ready");
    const ask = { sessionId: "session-1", question: "Where did the crow bury the buttons?" };
    await expect(bareApi.sessions.ask(ask)).rejects.toThrow("sessions.ask");
    await expect(api.sessions.ask(ask)).rejects.toThrow("not ready");
    await expect(bareApi.sessions.send("session-1", "caw")).rejects.toThrow("sessions.send");
    await expect(api.sessions.send("session-1", "caw")).rejects.toThrow("not ready");
    await expect(bareApi.sessions.show("session-1", "dialog.themes")).rejects.toThrow("sessions.show");
    await expect(api.sessions.show("session-1", "dialog.themes")).rejects.toThrow("not ready");
    const hunch = { sessionId: "session-1", question: "Is the map really missing from the chest?" };
    await expect(bareApi.agents.investigate(hunch)).rejects.toThrow("agents.investigate");
    await expect(api.agents.investigate(hunch)).rejects.toThrow("not ready");

    const calls: ExtensionOneshotCall[] = [];
    const titles: string[] = [];
    const asks: ExtensionSessionAskCall[] = [];
    const sent: string[] = [];
    const shown: string[] = [];
    const investigations: ExtensionInvestigateCall[] = [];
    const services: ExtensionHostServices = {
        async oneshot(call) {
            calls.push(call);
            return { text: "Raid on the button factory", model: "crow-mini", provider: "rookery" };
        },
        async showInSession(sessionId, target) {
            shown.push(`${sessionId}=${target}`);
            return { window: 1, terminal: 0, terminalCannot: 1 };
        },
        async setSessionTitle(sessionId, title) {
            titles.push(`${sessionId}=${title}`);
            return "set";
        },
        async askSession(call) {
            asks.push(call);
            return { text: "Under the lighthouse", model: "crow-large", provider: "rookery" };
        },
        async sendToSession(extensionId, sessionId, text) {
            sent.push(`${extensionId}>${sessionId}=${text}`);
            return "queued";
        },
        async investigate(call) {
            investigations.push(call);
            return { outcome: "answered", text: "The map is sewn into the crow's hat.", runSessionId: "run-1" };
        },
    };
    registry.bindHost(services);
    expect(() => registry.bindHost(services)).toThrow("already bound");

    expect(await api.model.oneshot(request)).toEqual({
        text: "Raid on the button factory",
        model: "crow-mini",
        provider: "rookery",
    });
    expect(calls[0]).toEqual({
        assignment: "snappy",
        systemPrompt: "",
        messages: [{ role: "user", text: "name this voyage" }],
    });
    expect(await api.sessions.setTitle("session-1", "  Raid on\nthe   factory ")).toBe("set");
    expect(titles).toEqual(["session-1=Raid on the factory"]);
    expect(await api.sessions.ask({ ...ask, maxTokens: 64 })).toEqual({
        text: "Under the lighthouse",
        model: "crow-large",
        provider: "rookery",
    });
    expect(asks).toEqual([{ ...ask, maxTokens: 64 }]);
    expect(await api.sessions.send("session-1", "Bury it deeper")).toBe("queued");
    expect(sent).toEqual(["host.extension>session-1=Bury it deeper"]);
    expect(await api.sessions.show("session-1", "dialog.themes")).toEqual({ window: 1, terminal: 0, terminalCannot: 1 });
    expect(shown).toEqual(["session-1=dialog.themes"]);
    await expect(api.sessions.show("", "dialog.themes")).rejects.toThrow("Invalid session ID");
    await expect(api.sessions.show("session-1", "")).rejects.toThrow("Invalid screen");
    await expect(api.sessions.show("session-1", "x".repeat(101))).rejects.toThrow("Invalid screen");
    expect(shown).toHaveLength(1);
    await expect(api.sessions.send("session-1", "  ")).rejects.toThrow("bytes of text");
    await expect(api.sessions.send("session-1", "x".repeat(16 * 1024 + 1))).rejects.toThrow("bytes of text");
    expect(await api.agents.investigate(hunch)).toEqual({
        outcome: "answered",
        text: "The map is sewn into the crow's hat.",
        runSessionId: "run-1",
    });
    await api.agents.investigate({ ...hunch, timeoutMs: 60_000 });
    expect(investigations).toEqual([
        { ...hunch, timeoutMs: 300_000 },
        { ...hunch, timeoutMs: 60_000 },
    ]);

    await registry.close();
    await expect(api.model.oneshot(request)).rejects.toThrow("closed");
    await expect(api.sessions.setTitle("session-1", "Loot")).rejects.toThrow("closed");
    await expect(api.sessions.ask(ask)).rejects.toThrow("closed");
    await expect(api.sessions.send("session-1", "caw")).rejects.toThrow("closed");
    await expect(api.sessions.show("session-1", "dialog.themes")).rejects.toThrow("closed");
    await expect(api.agents.investigate(hunch)).rejects.toThrow("closed");
});

test("@core extension session handle cannot apply project context", async () => {
    const extension = createExtension("boundary.extension", `
        export function activate(vera) {
            globalThis.__boundaryApi = vera;
        }
    `);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    let reached = 0;
    registry.bindHost({
        async oneshot() { return { text: "", model: "crow-mini" }; },
        async showInSession() { return { window: 0, terminal: 0, terminalCannot: 0 }; },
        async setSessionTitle() { return "set"; },
        async askSession() { return { text: "", model: "crow-large" }; },
        async sendToSession() { return "queued"; },
        async investigate() { return { outcome: "answered", text: "" }; },
        async applyProjectContext() {
            reached += 1;
        },
    } as unknown as ExtensionHostServices);
    const api = globals().__boundaryApi as HostApi;
    const sessions = api.sessions as unknown as Record<string, unknown>;

    expect(Object.hasOwn(sessions, "applyProjectContext")).toBe(false);
    expect(sessions.applyProjectContext).toBeUndefined();
    expect(() => (sessions.applyProjectContext as () => void)()).toThrow();
    expect(reached).toBe(0);
    await registry.close();
});

test("bad oneshot, title, ask and investigate requests are refused before reaching the host", async () => {
    const extension = createExtension("strict.extension", `
        export function activate(vera) {
            globalThis.__strictApi = vera;
        }
    `, ["model.oneshot", "sessions.title", "sessions.ask", "agents.investigate"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    let reached = 0;
    registry.bindHost({
        async oneshot() {
            reached += 1;
            return { text: "", model: "crow-mini" };
        },
        async showInSession() { return { window: 0, terminal: 0, terminalCannot: 0 }; },
        async setSessionTitle() {
            reached += 1;
            return "set";
        },
        async askSession() {
            reached += 1;
            return { text: "", model: "crow-large" };
        },
        async sendToSession() {
            reached += 1;
            return "queued";
        },
        async investigate() {
            reached += 1;
            return { outcome: "answered", text: "" };
        },
    });
    const api = globals().__strictApi as HostApi;
    const user = [{ role: "user", text: "caw" }];

    await expect(api.model.oneshot({ assignment: "reviewer", messages: user })).rejects.toThrow("snappy, eco, extra");
    await expect(api.model.oneshot({ assignment: "eco", messages: [] })).rejects.toThrow("at least one message");
    await expect(api.model.oneshot({ assignment: "eco", messages: [{ role: "system", text: "x" }] })).rejects.toThrow("user or assistant");
    await expect(api.model.oneshot({ assignment: "eco", messages: user, maxTokens: 0 })).rejects.toThrow("maxTokens");
    await expect(api.model.oneshot({ assignment: "eco", messages: [{ role: "user", text: "x".repeat(256 * 1024 + 1) }] })).rejects.toThrow("exceeds");
    await expect(api.sessions.setTitle("session-1", "   ")).rejects.toThrow("1 to 200 bytes");
    await expect(api.sessions.setTitle("session-1", "x".repeat(201))).rejects.toThrow("1 to 200 bytes");
    await expect(api.sessions.setTitle("", "Loot")).rejects.toThrow("session ID");
    await expect(api.sessions.ask({ sessionId: "", question: "caw" })).rejects.toThrow("session ID");
    await expect(api.sessions.ask({ sessionId: "session-1", question: "  " })).rejects.toThrow("needs a question");
    await expect(api.sessions.ask({ sessionId: "session-1", question: "x".repeat(256 * 1024 + 1) })).rejects.toThrow("exceeds");
    await expect(api.sessions.ask({ sessionId: "session-1", question: "caw", maxTokens: 1.5 })).rejects.toThrow("maxTokens");
    await expect(api.sessions.ask({ sessionId: "session-1", question: "caw", signal: "stop" })).rejects.toThrow("AbortSignal");
    await expect(api.agents.investigate({ sessionId: "", question: "caw" })).rejects.toThrow("session ID");
    await expect(api.agents.investigate({ sessionId: "session-1", question: " " })).rejects.toThrow("needs a question");
    await expect(api.agents.investigate({ sessionId: "session-1", question: "x".repeat(256 * 1024 + 1) })).rejects.toThrow("exceeds");
    await expect(api.agents.investigate({ sessionId: "session-1", question: "caw", timeoutMs: 0 })).rejects.toThrow("timeoutMs");
    await expect(api.agents.investigate({ sessionId: "session-1", question: "caw", timeoutMs: 15 * 60_000 + 1 })).rejects.toThrow("timeoutMs");
    await expect(api.agents.investigate({ sessionId: "session-1", question: "caw", signal: "stop" })).rejects.toThrow("AbortSignal");
    expect(reached).toBe(0);
    await registry.close();
});

test("closing the registry cancels a oneshot in flight", async () => {
    const extension = createExtension("cancel.extension", `
        export function activate(vera) {
            globalThis.__cancelApi = vera;
        }
    `, ["model.oneshot"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(extension)],
    });
    let started = false;
    registry.bindHost({
        oneshot(_call, signal) {
            started = true;
            return new Promise((_resolve, reject) => {
                signal.addEventListener("abort", () => reject(signal.reason));
            });
        },
        async showInSession() { return { window: 0, terminal: 0, terminalCannot: 0 }; },
        async setSessionTitle() {
            return "set";
        },
        askSession(_call, signal) {
            return new Promise((_resolve, reject) => {
                signal.addEventListener("abort", () => reject(signal.reason));
            });
        },
        async sendToSession() {
            return "queued";
        },
        async investigate() {
            return { outcome: "answered", text: "" };
        },
    });
    const api = globals().__cancelApi as HostApi;
    const pending = api.model.oneshot({
        assignment: "snappy",
        messages: [{ role: "user", text: "caw" }],
    });
    await waitFor(() => started);
    await registry.close();
    await expect(pending).rejects.toThrow("closing");
});

interface HostApi {
    readonly model: { oneshot(request: unknown): Promise<unknown> };
    readonly sessions: {
        setTitle(sessionId: string, title: string): Promise<unknown>;
        ask(request: unknown): Promise<unknown>;
        send(sessionId: string, text: string): Promise<unknown>;
        show(sessionId: string, target: string): Promise<unknown>;
    };
    readonly agents: { investigate(request: unknown): Promise<unknown> };
}

function globals(): Record<string, unknown> {
    return globalThis as unknown as Record<string, unknown>;
}

function createExtension(
    id: string,
    source: string,
    capabilities: readonly string[] = ["commands.register"],
): string {
    const directory = join(tmpdir(), `vera-host-services-${crypto.randomUUID()}`);
    mkdirSync(directory);
    temporaryDirectories.push(directory);
    writeFileSync(join(directory, "vera.extension.json"), JSON.stringify({
        id,
        version: "1.0.0",
        sdk: "1",
        entrypoint: "./extension.ts",
        capabilities,
    }));
    writeFileSync(join(directory, "extension.ts"), source);
    return directory;
}

function configured(path: string) {
    return { path, enabled: true, config: null };
}

async function waitFor(predicate: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if (predicate()) {
            return;
        }
        await Bun.sleep(5);
    }
    throw new Error("Timed out waiting for the condition");
}

test("session-end hooks need their capability and get the payload", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const denied = createExtension("denied-end.extension", `
        export function activate(vera) {
            vera.hooks.registerSessionEnd(() => {});
        }
    `);
    const deniedRegistry = await startExtensionRegistry({
        extensions: [configured(denied)],
        onFailure: (failure) => failures.push(failure),
    });
    expect(deniedRegistry.sessionEndHooks()).toEqual([]);
    expect(failures[0]?.message).toContain("hooks.session_end");
    await deniedRegistry.close();

    const ledger = createExtension("ledger.extension", `
        export function activate(vera) {
            vera.hooks.registerSessionEnd((payload) => {
                globalThis.__endSeen = payload.reason + " " + payload.turns;
            });
        }
    `, ["hooks.session_end"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(ledger)],
    });
    const ended: SessionEndHookPayload = {
        type: "session_end",
        sessionId: "session-1",
        workspace: "/deck",
        reason: "detached",
        turns: 3,
        spawned: false,
    };
    expect(registry.sessionEndHooks().map((hook) => hook.extensionId))
        .toEqual(["ledger.extension"]);
    notifyObservers(registry.sessionEndHooks(), ended, () => {});
    await waitFor(() => globals().__endSeen !== undefined);
    expect(globals().__endSeen).toBe("detached 3");
    await registry.close();
});

test("session-updated hooks need their capability and get the payload", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const denied = createExtension("denied-updated.extension", `
        export function activate(vera) {
            vera.hooks.registerSessionUpdated(() => {});
        }
    `);
    const deniedRegistry = await startExtensionRegistry({
        extensions: [configured(denied)],
        onFailure: (failure) => failures.push(failure),
    });
    expect(deniedRegistry.sessionUpdatedHooks()).toEqual([]);
    expect(failures[0]?.message).toContain("hooks.session_updated");
    await deniedRegistry.close();

    const lookout = createExtension("lookout.extension", `
        export function activate(vera) {
            vera.hooks.registerSessionUpdated((payload) => {
                globalThis.__updatedSeen = payload.status + " " + payload.waitingOn.tool;
            });
        }
    `, ["hooks.session_updated"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(lookout)],
    });
    const updated: SessionUpdatedHookPayload = {
        type: "session_updated",
        sessionId: "session-1",
        workspace: "/deck",
        status: "waiting",
        waitingOn: { kind: "approval", tool: "bash" },
        title: "Raid the button factory",
        context: { tokens: 42_000, capacity: 200_000, estimated: false },
        model: { provider: "faux", model: "parrot-1" },
        spawned: false,
    };
    expect(registry.sessionUpdatedHooks().map((hook) => hook.extensionId))
        .toEqual(["lookout.extension"]);
    notifyObservers(registry.sessionUpdatedHooks(), updated, () => {});
    await waitFor(() => globals().__updatedSeen !== undefined);
    expect(globals().__updatedSeen).toBe("waiting bash");
    await registry.close();
});

test("subagent-finished hooks need their capability and get the payload", async () => {
    const failures: ExtensionRegistryFailure[] = [];
    const denied = createExtension("denied-subagent.extension", `
        export function activate(vera) {
            vera.hooks.registerSubagentFinished(() => {});
        }
    `);
    const deniedRegistry = await startExtensionRegistry({
        extensions: [configured(denied)],
        onFailure: (failure) => failures.push(failure),
    });
    expect(deniedRegistry.subagentFinishedHooks()).toEqual([]);
    expect(failures[0]?.message).toContain("hooks.subagent_finished");
    await deniedRegistry.close();

    const ledger = createExtension("crew-ledger.extension", `
        export function activate(vera) {
            vera.hooks.registerSubagentFinished((payload) => {
                globalThis.__subagentSeen = payload.subagentId + " " + payload.outcome + " " + payload.text;
            });
        }
    `, ["hooks.subagent_finished"]);
    const registry = await startExtensionRegistry({
        extensions: [configured(ledger)],
    });
    const finished: SubagentFinishedHookPayload = {
        type: "subagent_finished",
        parentSessionId: "captain",
        subagentId: "scout",
        workspace: "/deck",
        background: true,
        outcome: "completed",
        text: "the wreck lies east",
    };
    expect(registry.subagentFinishedHooks().map((hook) => hook.extensionId))
        .toEqual(["crew-ledger.extension"]);
    notifyObservers(registry.subagentFinishedHooks(), finished, () => {});
    await waitFor(() => globals().__subagentSeen !== undefined);
    expect(globals().__subagentSeen).toBe("scout completed the wreck lies east");
    await registry.close();
});
