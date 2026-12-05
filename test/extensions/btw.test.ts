import { expect, test } from "bun:test";
import { join } from "node:path";

import { startClientExtensionRegistry } from "../../src/extensions/client-registry.ts";

const EXTENSION = join(import.meta.dir, "../../extensions/btw");

async function start(visible: readonly {
    agentId: string;
    pane: "main" | "sidebar";
    mention?: string;
}[] = [{ agentId: "main", pane: "main" }], syncOutcomes: string[] = []) {
    const calls: unknown[] = [];
    const syncs: string[] = [];
    const failures: { message: string }[] = [];
    const notices: { text: string; tone?: string }[] = [];
    let mentions: readonly string[] = [];
    let created = 0;
    let currentVisible = [...visible];
    let attached = visible.filter((agent) => agent.pane === "sidebar")
        .map((agent) => ({ agentId: agent.agentId, mention: agent.mention }));
    const mounted: any[] = [];
    const rawMounted: any[] = [];
    let layoutCycles = 0;
    let focused: "primary" | "secondary" = "primary";
    const registry = await startClientExtensionRegistry({
        extensions: [{ path: EXTENSION, enabled: true, config: null }],
        onFailure(failure) {
            failures.push(failure);
        },
        preferences: {
            async get() {
                return undefined;
            },
            async set() {},
            async delete() {},
        },
        modelSettings: {
            current: () => undefined,
            async update() {
                return { status: "rejected", reason: "unavailable" };
            },
            subscribe: () => () => undefined,
        },
        picker: {
            async request() {
                return { outcome: "cancelled" };
            },
        },
        notice: {
            post(_extensionId, text, options) {
                notices.push({ text, tone: options?.tone });
            },
        },
        sidebar: {
            open() {},
            append() {},
            clear() {},
            close(extensionId) {
                calls.push({ operation: "close", extensionId });
            },
        },
        mentions: {
            set(_extensionId, names) {
                mentions = [...names];
            },
        },
        experimentalTui: {
            mount(_extensionId, spec) {
                mounted.push(spec);
                return async () => {};
            },
            mountRenderable(_extensionId, spec) {
                rawMounted.push(spec);
                return async () => {};
            },
            events: {
                on() { return async () => {}; },
            },
            agentSurface: {
                current() {
                    return {
                        layout: "split" as const,
                        focused,
                    };
                },
                cycleLayout() {
                    layoutCycles += 1;
                    return true;
                },
                toggleFocus() {
                    return true;
                },
            },
        },
        agents: {
            visible() {
                return currentVisible;
            },
            attached() {
                return attached;
            },
            async create(extensionId, request) {
                created += 1;
                calls.push({ operation: "create", extensionId, request });
                const agentId = `side-${created}`;
                attached.push({ agentId, mention: request.mention });
                currentVisible = [...currentVisible.filter((agent) => agent.pane !== "sidebar"), { agentId, pane: "sidebar", mention: request.mention }];
                return { agentId };
            },
            async open(extensionId, request) {
                calls.push({ operation: "open", extensionId, request });
                currentVisible = [...currentVisible.filter((agent) => agent.pane !== "sidebar"), { agentId: request.agentId, pane: "sidebar", mention: request.mention }];
            },
            async syncContext(_extensionId, agentId) {
                syncs.push(agentId);
                const outcome = syncOutcomes.shift() ?? "unchanged";
                return { outcome: outcome as "unchanged", turns: 0 };
            },
            async message(extensionId, request) {
                calls.push({ operation: "message", extensionId, request });
            },
        },
    });
    return {
        registry,
        calls,
        syncs,
        failures,
        notices,
        mentions: () => mentions,
        mounted,
        rawMounted,
        layoutCycles: () => layoutCycles,
        focus(pane: "primary" | "secondary") {
            focused = pane;
        },
        remove(agentId: string) {
            attached = attached.filter((agent) => agent.agentId !== agentId);
            currentVisible = currentVisible.filter((agent) => agent.agentId !== agentId);
        },
        clearSidebars() {
            attached = [];
            currentVisible = currentVisible.filter((agent) => agent.pane !== "sidebar");
        },
        hideSidebar() {
            currentVisible = currentVisible.filter((agent) => agent.pane !== "sidebar");
        },
        attach(agentId: string, mention: string) {
            attached.push({ agentId, mention });
        },
        select(agentId: string, mention: string) {
            currentVisible = [...currentVisible.filter((agent) => agent.pane !== "sidebar"), { agentId, pane: "sidebar", mention }];
        },
    };
}

test("bare btw creates and opens a readonly hosted sidekick", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "", "/workspace");

    expect(harness.calls).toEqual([{
        operation: "create",
        extensionId: "vera.btw",
        request: {
            pane: "sidebar",
            mention: "sidekick",
            workspace: "/workspace",
            approvalMode: "readonly",
            attachmentLifetime: "durable",
            statusLabel: "btw",
            source: { type: "branch", agentId: "main" },
            hideInheritedMessages: true,
            initialMessages: [{
                role: "user",
                text: expect.stringContaining("reference context only"),
                hidden: true,
                compactionBarrier: true,
            }],
        },
    }]);
    expect(harness.mentions()).toEqual(["sidekick", "all", "vera"]);
    await harness.registry.close();
});

test("pair creates a durable tool-capable peer", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("pair", "", "/workspace");

    expect(harness.calls).toEqual([{
        operation: "create",
        extensionId: "vera.btw",
        request: {
            pane: "sidebar",
            mention: "peer",
            workspace: "/workspace",
            approvalMode: "ask",
            attachmentLifetime: "durable",
            statusLabel: "pair",
        },
    }]);
    expect(harness.registry.experimentalHostedAgentAddressing("vera.btw"))
        .toEqual({ primary: "vera", secondary: "peer", broadcast: "all" });
    await harness.registry.close();
});

test("pair close detaches the peer pane without creating another session", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("pair", "", "/workspace");
    harness.calls.length = 0;

    await harness.registry.invokeCommand("pair", "close", "/workspace");

    expect(harness.calls).toEqual([{
        operation: "close",
        extensionId: "vera.btw",
    }]);
    expect(harness.mentions()).toEqual([]);
    await harness.registry.close();
});

test("btw close works while the primary is busy and never syncs", async () => {
    const harness = await start(undefined, ["busy"]);
    await harness.registry.invokeCommand("btw", "", "/workspace");
    harness.syncs.length = 0;
    harness.notices.length = 0;

    await harness.registry.invokeCommand("btw", "close", "/workspace");

    expect(harness.syncs).toEqual([]);
    expect(harness.notices).toEqual([]);
    expect(harness.failures).toEqual([]);
    expect(harness.calls).toContainEqual({ operation: "close", extensionId: "vera.btw" });
    await harness.registry.close();
});

test("btw close detaches the sidekick pane without creating another session", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "", "/workspace");
    harness.calls.length = 0;

    await harness.registry.invokeCommand("btw", "close", "/workspace");

    expect(harness.calls).toEqual([{
        operation: "close",
        extensionId: "vera.btw",
    }]);
    expect(harness.mentions()).toEqual([]);
    await harness.registry.close();
});

test("btw owns layout control without registering pane switching", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "", "/workspace");

    expect(harness.rawMounted).toEqual([]);
    await harness.registry.invokeKeybinding(
        "cycle-agent-layout",
        "/workspace",
    );
    expect(harness.layoutCycles()).toBe(1);
    expect(harness.registry.keybindings().some((binding: { id: string }) => binding.id === "switch-agent-pane")).toBe(false);
    await harness.registry.close();
});

test("btw text sends the text to the hosted sidekick", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", " inspect this ", "/workspace");

    expect(harness.calls.at(-1)).toEqual({
        operation: "message",
        extensionId: "vera.btw",
        request: { agentId: "side-1", text: "inspect this" },
    });
    expect(harness.syncs).toEqual(["side-1"]);
    await harness.registry.close();
});

test("a bare prompt from the primary while btw is open synchronizes", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "first", "/workspace");
    harness.syncs.length = 0;

    expect(await harness.registry.interceptMessage({
        text: "follow up",
        workspace: "/workspace",
        imageCount: 0,
    })).toEqual({ kind: "pass" });
    expect(harness.syncs).toEqual(["side-1"]);
    expect(harness.failures).toEqual([]);
    await harness.registry.close();
});

test("messages while the sidekick is focused still catch it up", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "first", "/workspace");
    harness.syncs.length = 0;
    harness.focus("secondary");

    expect(await harness.registry.interceptMessage({
        text: "second",
        workspace: "/workspace",
        imageCount: 0,
    })).toEqual({ kind: "pass" });
    expect(await harness.registry.interceptMessage({
        text: "third",
        workspace: "/workspace",
        imageCount: 0,
    })).toEqual({ kind: "pass" });
    expect(harness.syncs).toEqual(["side-1", "side-1"]);
    expect(harness.failures).toEqual([]);
    await harness.registry.close();
});

test("an @sidekick message catches the sidekick up from the primary", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "first", "/workspace");
    harness.syncs.length = 0;

    expect(await harness.registry.interceptMessage({
        text: "@sidekick what broke",
        workspace: "/workspace",
        imageCount: 0,
    })).toEqual({ kind: "pass" });
    expect(harness.syncs).toEqual(["side-1"]);
    expect(harness.failures).toEqual([]);
    await harness.registry.close();
});

test("an @vera message still synchronizes while the sidekick is focused", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "first", "/workspace");
    harness.syncs.length = 0;
    harness.focus("secondary");

    expect(await harness.registry.interceptMessage({
        text: "@vera keep going",
        workspace: "/workspace",
        imageCount: 0,
    })).toEqual({ kind: "pass" });
    expect(harness.syncs).toEqual(["side-1"]);
    expect(harness.failures).toEqual([]);
    await harness.registry.close();
});

test("a busy primary sync on a primary prompt is a no-op", async () => {
    const harness = await start(undefined, ["busy"]);
    await harness.registry.invokeCommand("btw", "", "/workspace");
    harness.syncs.length = 0;
    harness.failures.length = 0;

    expect(await harness.registry.interceptMessage({
        text: "continue on vera",
        workspace: "/workspace",
        imageCount: 0,
    })).toEqual({ kind: "pass" });
    expect(harness.syncs).toEqual(["side-1"]);
    expect(harness.failures).toEqual([]);
    await harness.registry.close();
});

test("btw with a message during a busy primary posts a soft notice and sends nothing", async () => {
    const harness = await start(undefined, ["busy"]);
    await harness.registry.invokeCommand("btw", "inspect this", "/workspace");

    expect(harness.notices).toEqual([{
        text: "BTW context can sync only between turns",
        tone: "soft",
    }]);
    expect(harness.calls.some((call: any) => call.operation === "message"))
        .toBe(false);
    expect(harness.failures).toEqual([]);
    await harness.registry.close();
});

test("a missing primary context still fails the interceptor", async () => {
    const harness = await start(undefined, ["not_found"]);
    await harness.registry.invokeCommand("btw", "", "/workspace");
    harness.failures.length = 0;

    expect(await harness.registry.interceptMessage({
        text: "continue on vera",
        workspace: "/workspace",
        imageCount: 0,
    })).toEqual({ kind: "pass" });
    expect(harness.failures).toEqual([expect.objectContaining({
        extensionId: "vera.btw",
        message: expect.stringContaining("BTW primary context is unavailable"),
    })]);
    await harness.registry.close();
});

test("a failed primary sync still fails the interceptor", async () => {
    const harness = await start(undefined, ["failed"]);
    await harness.registry.invokeCommand("btw", "", "/workspace");
    harness.failures.length = 0;

    expect(await harness.registry.interceptMessage({
        text: "continue on vera",
        workspace: "/workspace",
        imageCount: 0,
    })).toEqual({ kind: "pass" });
    expect(harness.failures).toEqual([expect.objectContaining({
        extensionId: "vera.btw",
        message: expect.stringContaining(
            "BTW primary context could not be synchronized",
        ),
    })]);
    await harness.registry.close();
});

test("btw sends submitted images to the sidekick", async () => {
    const harness = await start();

    await harness.registry.invokeCommand(
        "btw",
        "what do you see",
        "/workspace",
        undefined,
        1,
        ["/tmp/screenshot.png"],
    );

    expect(harness.calls.at(-1)).toEqual({
        operation: "message",
        extensionId: "vera.btw",
        request: {
            agentId: "side-1",
            text: "what do you see",
            imagePaths: ["/tmp/screenshot.png"],
        },
    });
    await harness.registry.close();
});

test("btw can send an image without accompanying text", async () => {
    const harness = await start();

    await harness.registry.invokeCommand(
        "btw",
        "",
        "/workspace",
        undefined,
        1,
        ["/tmp/screenshot.png"],
    );

    expect(harness.calls.at(-1)).toEqual({
        operation: "message",
        extensionId: "vera.btw",
        request: {
            agentId: "side-1",
            text: "",
            imagePaths: ["/tmp/screenshot.png"],
        },
    });
    await harness.registry.close();
});

test("another btw reopens the same sidekick instead of creating one", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "first", "/workspace");
    await harness.registry.invokeCommand("btw", "second", "/workspace");

    expect(harness.calls).toContainEqual({
        operation: "open",
        extensionId: "vera.btw",
        request: {
            agentId: "side-1",
            pane: "sidebar",
            mention: "sidekick",
            attachmentLifetime: "durable",
            statusLabel: "btw",
        },
    });
    expect(harness.calls.filter((call: any) => call.operation === "create"))
        .toHaveLength(1);
    await harness.registry.close();
});

test("pair reuses a restored visible peer", async () => {
    const harness = await start([{
        agentId: "restored-peer",
        pane: "sidebar",
        mention: "peer",
    }]);
    await harness.registry.invokeCommand("pair", "continue", "/workspace");

    expect(harness.calls.filter((call: any) => call.operation === "create"))
        .toHaveLength(0);
    expect(harness.calls).toContainEqual({
        operation: "message",
        extensionId: "vera.btw",
        request: { agentId: "restored-peer", text: "continue" },
    });
    await harness.registry.close();
});

test("a new main conversation gets a new sidekick", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "first", "/workspace");
    harness.clearSidebars();
    harness.registry.conversationChanged();
    expect(harness.mentions()).toEqual([]);
    await harness.registry.invokeCommand("btw", "second", "/workspace");

    expect(harness.calls).toContainEqual({
        operation: "message",
        extensionId: "vera.btw",
        request: { agentId: "side-2", text: "second" },
    });
    await harness.registry.close();
});

test("a stale cursor drops the sidekick and branches again", async () => {
    const harness = await start(undefined, ["stale_cursor"]);
    await harness.registry.invokeCommand("btw", "", "/workspace");
    harness.calls.length = 0;
    harness.syncs.length = 0;

    await harness.registry.invokeCommand("btw", "second", "/workspace");

    // The primary was rewound past the sync point, so the old branch is dead:
    // the second message goes to a fresh branch off the rewound primary.
    expect(harness.syncs).toEqual(["side-1"]);
    expect(harness.calls).toMatchObject([
        { operation: "open", request: { agentId: "side-1" } },
        { operation: "create", request: { source: { type: "branch", agentId: "main" } } },
        { operation: "message", request: { agentId: "side-2", text: "second" } },
    ]);
    await harness.registry.close();
});

test("a stale cursor on a primary prompt while btw is open branches again", async () => {
    const harness = await start(undefined, ["stale_cursor"]);
    await harness.registry.invokeCommand("btw", "", "/workspace");
    harness.calls.length = 0;

    expect(await harness.registry.interceptMessage({
        text: "follow up",
        workspace: "/workspace",
        imageCount: 0,
    })).toEqual({ kind: "pass" });
    expect(harness.calls).toMatchObject([
        { operation: "create", request: { source: { type: "branch", agentId: "main" } } },
    ]);
    expect(harness.failures).toEqual([]);
    await harness.registry.close();
});

test("an ended sidebar is not synchronized or reopened from a cached id", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "", "/workspace");
    harness.remove("side-1");
    harness.calls.length = 0;
    await harness.registry.interceptMessage({ text: "main prompt", workspace: "/workspace", imageCount: 0 });
    expect(harness.syncs).toEqual([]);
    expect(harness.calls).toEqual([]);
    await harness.registry.invokeCommand("btw", "", "/workspace");
    expect(harness.calls).toMatchObject([{ operation: "create" }]);
    expect(harness.calls.filter((call: any) => call.operation === "open")).toEqual([]);
    await harness.registry.close();
});

test("the selected sidebar is synchronized and reopened even when another was cached", async () => {
    const harness = await start();
    await harness.registry.invokeCommand("btw", "", "/workspace");
    harness.attach("side-2", "sidekick");
    harness.select("side-2", "sidekick");
    harness.calls.length = 0;
    await harness.registry.interceptMessage({ text: "question", workspace: "/workspace", imageCount: 0 });
    expect(harness.syncs).toEqual(["side-2"]);
    await harness.registry.invokeCommand("btw", "", "/workspace");
    expect(harness.calls).toContainEqual(expect.objectContaining({ operation: "open", request: expect.objectContaining({ agentId: "side-2" }) }));
    harness.hideSidebar();
    await harness.registry.invokeCommand("btw", "", "/workspace");
    expect(harness.calls.filter((call: any) => call.operation === "open")).toHaveLength(2);
    await harness.registry.close();
});
