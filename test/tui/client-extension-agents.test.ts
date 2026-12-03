import { expect, test } from "bun:test";

import {
    createTuiClientExtensionAgentsAdapter,
} from "../../clients/tui/client-extension-agents.ts";
import { TuiAgentPane } from "../../clients/tui/agent-pane.ts";
import type { IdentifiedTuiAgentClient } from "../../clients/tui/agent-client.ts";
import type { ClientCommand } from "../../src/engine/protocol.ts";

function agent(agentId?: string): IdentifiedTuiAgentClient {
    return {
        agentId: agentId ?? "main",
        workspace: "/workspace",
        async send() {},
        async receive() { return await new Promise(() => {}); },
        async detach() {},
        close() {},
    };
}

test("extension agents expose the current primary and sidebar snapshot", () => {
    const side = new TuiAgentPane({ client: agent("side") });
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => agent("main"),
        sidebar: () => side,
        sidebarMention: () => "critic",
        async adoptAgent() {},
    });

    expect(adapter.visible("extension")).toEqual([
        { agentId: "main", pane: "main" },
        { agentId: "side", pane: "sidebar", mention: "critic" },
    ]);
});

test("an extension sees only its own attached chats", () => {
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => agent("main"),
        sidebar: () => undefined,
        sidebarMention: () => undefined,
        attachments: () => [
            { owner: "one", agentId: "side", mention: "sidekick" },
            { owner: "other", agentId: "private", mention: "peer" },
        ],
        async adoptAgent() {},
    });
    expect(adapter.attached!("one")).toEqual([{ agentId: "side", mention: "sidekick" }]);
    expect(adapter.attached!("other")).toEqual([{ agentId: "private", mention: "peer" }]);
});

test("a synchronized context result updates the visible side pane", async () => {
    const synchronized: unknown[] = [];
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => ({
            ...agent("main"),
            supportsHostCapability: () => true,
        }),
        sidebar: () => undefined,
        sidebarMention: () => undefined,
        syncAgentContext: async () => ({ outcome: "synced", turns: 2 }),
        contextSynchronized(agentId, turns) {
            synchronized.push({ agentId, turns });
        },
        async adoptAgent() {},
    });

    await expect(adapter.syncContext!(
        "extension",
        "side",
        new AbortController().signal,
    )).resolves.toEqual({ outcome: "synced", turns: 2 });
    expect(synchronized).toEqual([{ agentId: "side", turns: 2 }]);
});

test("extension agents create and open identified clients through one seam", async () => {
    const opened: string[] = [];
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => agent("main"),
        sidebar: () => undefined,
        sidebarMention: () => undefined,
        createAgent: async () => agent("created"),
        attachAgent: async (agentId) => agent(agentId),
        async adoptAgent(_extensionId, client) {
            opened.push(client.agentId);
        },
    });

    await expect(adapter.create("extension", {
        pane: "sidebar",
        approvalMode: "readonly",
        attachmentLifetime: "ephemeral",
    }, new AbortController().signal)).resolves.toEqual({ agentId: "created" });
    await adapter.open("extension", {
        agentId: "existing",
        pane: "sidebar",
    }, new AbortController().signal);
    expect(opened).toEqual(["created", "existing"]);
});

test("cancelling creation closes the unadopted client", async () => {
    const creation = Promise.withResolvers<IdentifiedTuiAgentClient>();
    let closed = false;
    let adopted = false;
    const created = agent("created");
    created.close = () => { closed = true; };
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => agent("main"),
        sidebar: () => undefined,
        sidebarMention: () => undefined,
        createAgent: () => creation.promise,
        async adoptAgent() { adopted = true; },
    });
    const controller = new AbortController();
    const pending = adapter.create("extension", {
        pane: "sidebar",
    }, controller.signal);

    controller.abort(new Error("cancelled"));
    creation.resolve(created);
    await expect(pending).rejects.toThrow("cancelled");
    expect(closed).toBe(true);
    expect(adopted).toBe(false);
});

test("extension agents branch only from a visible hosted agent", async () => {
    const branched: unknown[] = [];
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => ({
            ...agent("main"),
            supportsHostCapability: () => true,
        }),
        sidebar: () => undefined,
        sidebarMention: () => undefined,
        branchAgent: async (...options) => {
            branched.push(options.slice(0, 4));
            return agent("branch");
        },
        async adoptAgent() {},
    });
    const signal = new AbortController().signal;
    await expect(adapter.create("extension", {
        pane: "sidebar",
        source: { type: "branch", agentId: "main" },
        approvalMode: "readonly",
        attachmentLifetime: "ephemeral",
        initialMessages: [{
            role: "user",
            text: "boundary",
            hidden: true,
            compactionBarrier: true,
        }],
    }, signal)).resolves.toEqual({ agentId: "branch" });
    expect(branched).toEqual([[
        "main",
        "readonly",
        "ephemeral",
        [{
            role: "user",
            content: [{ type: "text", text: "boundary" }],
            internal: true,
            compactionBarrier: true,
        }],
    ]]);
    await expect(adapter.create("extension", {
        pane: "sidebar",
        source: { type: "branch", agentId: "hidden" },
    }, signal)).rejects.toThrow("only a visible agent");
});

test("branch initial messages require their own negotiated capability", async () => {
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => ({
            ...agent("main"),
            supportsHostCapability: (capability) =>
                capability === "agent.branch-options.v1",
        }),
        sidebar: () => undefined,
        sidebarMention: () => undefined,
        branchAgent: async () => agent("branch"),
        async adoptAgent() {},
    });

    await expect(adapter.create("extension", {
        pane: "sidebar",
        source: { type: "branch", agentId: "main" },
        initialMessages: [{ role: "user", text: "boundary", hidden: true }],
    }, new AbortController().signal)).rejects.toThrow(
        "does not support branch initial messages",
    );
});

test("branch compaction barriers require their own negotiated capability", async () => {
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => ({
            ...agent("main"),
            supportsHostCapability: (capability) =>
                capability === "agent.branch-options.v1"
                || capability === "agent.branch-initial-messages.v1",
        }),
        sidebar: () => undefined,
        sidebarMention: () => undefined,
        branchAgent: async () => agent("branch"),
        async adoptAgent() {},
    });

    await expect(adapter.create("extension", {
        pane: "sidebar",
        source: { type: "branch", agentId: "main" },
        initialMessages: [{
            role: "user",
            text: "boundary",
            hidden: true,
            compactionBarrier: true,
        }],
    }, new AbortController().signal)).rejects.toThrow(
        "does not support branch compaction barriers",
    );
});

test("hidden inherited context requires synchronized-branch support", async () => {
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => ({
            ...agent("main"),
            supportsHostCapability: (capability) =>
                capability === "agent.branch-options.v1",
        }),
        sidebar: () => undefined,
        sidebarMention: () => undefined,
        branchAgent: async () => agent("branch"),
        async adoptAgent() {},
    });

    await expect(adapter.create("extension", {
        pane: "sidebar",
        source: { type: "branch", agentId: "main" },
        hideInheritedMessages: true,
    }, new AbortController().signal)).rejects.toThrow(
        "does not support synchronized branch context",
    );
});

test("extension agent messages attach sidebar images before sending", async () => {
    const sent: ClientCommand[] = [];
    const sideClient = agent("side");
    sideClient.send = async (command) => { sent.push(command); };
    const side = new TuiAgentPane({ client: sideClient });
    side.attachImage = async (_requestId, path) => ({
        id: `attachment:${path}`,
    });
    const adapter = createTuiClientExtensionAgentsAdapter({
        primary: () => agent("main"),
        sidebar: () => side,
        sidebarMention: () => "sidekick",
        async adoptAgent() {},
    });

    await adapter.message("extension", {
        agentId: "side",
        text: "inspect",
        imagePaths: ["image.png"],
    }, new AbortController().signal);
    expect(sent).toEqual([{
        type: "prompt",
        content: "inspect",
        attachmentIds: ["attachment:image.png"],
    }]);
});
