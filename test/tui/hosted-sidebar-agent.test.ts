import { expect, test } from "bun:test";

import { AsyncQueue } from "../../src/engine/async-queue.ts";
import type { AgentUpdate } from "../../src/engine/protocol.ts";
import type { IdentifiedTuiAgentClient } from "../../clients/tui/agent-client.ts";
import { MAX_HOSTED_SIDEBAR_ATTACHMENTS, MAX_SIDEBAR_BLOCKS, MAX_SIDEBAR_BLOCK_CHARS, TuiHostedSidebarAgent } from
    "../../clients/tui/hosted-sidebar-agent.ts";

function client(agentId: string, detachGate?: Promise<void>) {
    const updates = new AsyncQueue<AgentUpdate>();
    const detached: string[] = [];
    const closed: string[] = [];
    const value: IdentifiedTuiAgentClient = {
        agentId,
        async send() {},
        receive: (signal) => updates.receive(signal),
        async detach() {
            await detachGate;
            detached.push(agentId);
        },
        close() {
            closed.push(agentId);
        },
    };
    return { value, detached, closed, updates };
}

function sidebar() {
    return new TuiHostedSidebarAgent({
        onUpdate() {},
        onFailure() {},
    });
}

test("an extension can claim only the available sidebar", () => {
    const slot = sidebar();
    slot.claim("one");
    slot.claim("one");
    expect(() => slot.claim("two")).toThrow("one is using the sidebar");
    expect(slot.owner).toBe("one");
});

test("adopting another pane preserves the previous attachment and metadata", async () => {
    const slot = sidebar();
    const first = client("first");
    const second = client("second");
    await slot.adopt({
        extensionId: "vera.btw",
        client: first.value,
        mention: "sidekick",
        attachmentLifetime: "ephemeral",
        initialApprovalMode: "readonly",
        statusLabel: "btw",
    });

    const previousMode = await slot.adopt({
        extensionId: "vera.btw",
        client: second.value,
        mention: "peer",
        statusLabel: "pair",
    });

    expect(first.detached).toEqual([]);
    expect(slot.attachments.map((item) => item.pane.agentId)).toEqual(["first", "second"]);
    expect(previousMode).toBe("btw");
    expect(slot.pane?.agentId).toBe("second");
    expect(slot.mention).toBe("peer");
    expect(slot.modeLabel).toBe("pair");
    expect(slot.initialApprovalMode).toBe("readonly");
    slot.start();
    await Promise.all(slot.releaseAll().map((pane) => pane.detach()));
});

test("a cancelled or rejected adoption closes the incoming client", async () => {
    const slot = sidebar();
    slot.claim("one");
    const occupied = client("occupied");
    await expect(slot.adopt({
        extensionId: "two",
        client: occupied.value,
    })).rejects.toThrow("one is using the sidebar");
    expect(occupied.closed).toEqual(["occupied"]);

    const cancelled = client("cancelled");
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(slot.adopt({
        extensionId: "one",
        client: cancelled.value,
        signal: controller.signal,
    })).rejects.toThrow("cancelled");
    expect(cancelled.closed).toEqual(["cancelled"]);
});

test("the caller starts updates only after its sidebar is ready", async () => {
    const failures: string[] = [];
    const slot = new TuiHostedSidebarAgent({
        onUpdate() {},
        onFailure(error) {
            failures.push(error.message);
        },
    });
    const broken: IdentifiedTuiAgentClient = {
        agentId: "broken",
        async send() {},
        receive: () => Promise.reject(new Error("connection lost")),
        async detach() {},
        close() {},
    };

    await slot.adopt({ extensionId: "vera.btw", client: broken });
    await Promise.resolve();
    expect(failures).toEqual([]);

    slot.start();
    await Promise.resolve();
    expect(failures).toEqual(["connection lost"]);
    await slot.release()?.detach();
});

test("overlapping adoptions are serialized and the newest request wins", async () => {
    const slot = sidebar();
    const detachGate = Promise.withResolvers<void>();
    const original = client("original", detachGate.promise);
    const superseded = client("superseded");
    const newest = client("newest");
    const activated: string[] = [];
    await slot.adopt({ extensionId: "vera.btw", client: original.value });

    const first = slot.adopt({
        extensionId: "vera.btw",
        client: superseded.value,
        activate: (pane) => activated.push(pane.agentId),
    });
    const second = slot.adopt({
        extensionId: "vera.btw",
        client: newest.value,
        activate: (pane) => activated.push(pane.agentId),
    });
    detachGate.resolve();

    await expect(first).rejects.toThrow("superseded");
    await expect(second).resolves.toBeUndefined();
    expect(original.detached).toEqual([]);
    expect(superseded.closed).toEqual(["superseded"]);
    expect(slot.pane?.agentId).toBe("newest");
    expect(activated).toEqual(["newest"]);
    await Promise.all(slot.releaseAll().map((pane) => pane.detach()));
});

test("releasing one sidebar does not cancel another pending adoption", async () => {
    const slot = sidebar();
    const detachGate = Promise.withResolvers<void>();
    const original = client("original", detachGate.promise);
    const incoming = client("incoming");
    await slot.adopt({ extensionId: "vera.btw", client: original.value });

    const pending = slot.adopt({
        extensionId: "vera.btw",
        client: incoming.value,
    });
    const released = slot.release();
    expect(incoming.closed).toEqual([]);
    detachGate.resolve();

    await expect(pending).resolves.toBeUndefined();
    expect(incoming.closed).toEqual([]);
    expect(slot.pane?.agentId).toBe("incoming");
    await released?.detach();
    await slot.release()?.detach();
});

test("selecting or closing another tab leaves a pending adoption intact", async () => {
    const slot = sidebar();
    const first = client("first");
    const second = client("second");
    const incoming = client("incoming");
    await slot.adopt({ extensionId: "one", client: first.value });
    await slot.adopt({ extensionId: "one", client: second.value });
    const pending = slot.adopt({ extensionId: "one", client: incoming.value });
    slot.select("first");
    const released = slot.releaseById("second");
    await expect(pending).resolves.toBeUndefined();
    expect(incoming.closed).toEqual([]);
    expect(slot.attachments.map((item) => item.pane.agentId)).toContain("incoming");
    await released?.detach();
    await Promise.all(slot.releaseAll().map((pane) => pane.detach()));
});

test("background adoptions preserve selection and do not cancel one another", async () => {
    const slot = sidebar();
    const selected = client("selected");
    const first = client("first");
    const second = client("second");
    await slot.adopt({ extensionId: "one", client: selected.value });
    const a = slot.adopt({ extensionId: "one", client: first.value, select: false });
    const b = slot.adopt({ extensionId: "two", client: second.value, select: false });
    await Promise.all([a, b]);
    expect(slot.pane?.agentId).toBe("selected");
    expect(slot.attachments.map((item) => item.pane.agentId)).toEqual(["selected", "first", "second"]);
    expect(first.closed).toEqual([]);
    expect(second.closed).toEqual([]);
    await Promise.all(slot.releaseAll().map((pane) => pane.detach()));
});

test("attached panes receive independent updates across selection and release", async () => {
    const received: string[] = [];
    const slot = new TuiHostedSidebarAgent({
        onUpdate(_update, pane) { received.push(pane.agentId); },
        onFailure(error) { throw error; },
    });
    const first = client("first");
    const second = client("second");
    await slot.adopt({ extensionId: "one", client: first.value, mention: "first mention" });
    slot.start();
    await slot.adopt({ extensionId: "two", client: second.value });
    slot.start();
    first.updates.push({ type: "status", state: "idle", seq: 1 });
    second.updates.push({ type: "status", state: "idle", seq: 1 });
    await Promise.resolve();
    expect(received.sort()).toEqual(["first", "second"]);
    expect(() => slot.select("first", "two")).toThrow("does not own");
    slot.select("first", "one");
    expect(slot.mention).toBe("first mention");
    expect(() => slot.releaseById("second", "one")).toThrow("does not own");
    const released = slot.releaseById("second", "two");
    expect(slot.pane?.agentId).toBe("first");
    await released?.detach();
    expect(second.detached).toEqual(["second"]);
    expect(first.detached).toEqual([]);
    await Promise.all(slot.releaseAll().map((pane) => pane.detach()));
    expect(slot.attachments).toEqual([]);
});

test("reopening an attached agent disposes only a redundant client", async () => {
    const slot = sidebar();
    const first = client("first");
    const redundant = client("first");
    await slot.adopt({ extensionId: "one", client: first.value });
    await slot.adopt({ extensionId: "one", client: redundant.value });
    expect(redundant.closed).toEqual(["first"]);
    await slot.adopt({ extensionId: "one", client: first.value });
    expect(first.closed).toEqual([]);
    expect(slot.attachments).toHaveLength(1);
    await slot.release()?.detach();
});

test("attachment limit rejects new clients without evicting panes", async () => {
    const slot = sidebar();
    for (let i = 0; i < MAX_HOSTED_SIDEBAR_ATTACHMENTS; i++) {
        await slot.adopt({ extensionId: "one", client: client(String(i)).value });
    }
    const extra = client("extra");
    await expect(slot.adopt({ extensionId: "one", client: extra.value })).rejects.toThrow("limit");
    expect(extra.closed).toEqual(["extra"]);
    expect(slot.attachments).toHaveLength(MAX_HOSTED_SIDEBAR_ATTACHMENTS);
    expect(slot.pane?.agentId).toBe(String(MAX_HOSTED_SIDEBAR_ATTACHMENTS - 1));
    await Promise.all(slot.releaseAll().map((pane) => pane.detach()));
});

test("owner controls follow the most recently active attachment", async () => {
    const slot = sidebar();
    await slot.adopt({ extensionId: "one", client: client("first").value });
    await slot.adopt({ extensionId: "one", client: client("second").value });
    await slot.adopt({ extensionId: "two", client: client("third").value });
    expect(slot.target("one")?.pane.agentId).toBe("second");
    slot.select("first");
    slot.select("third");
    expect(slot.target("one")?.pane.agentId).toBe("first");
    await slot.releaseById("first", "one")?.detach();
    expect(slot.target("one")?.pane.agentId).toBe("second");
    expect(slot.target("two")?.pane.agentId).toBe("third");
    await Promise.all(slot.releaseAll().map((pane) => pane.detach()));
});

test("hidden content is isolated, bounded, and discarded on release", async () => {
    const slot = sidebar();
    await slot.adopt({ extensionId: "one", client: client("first").value });
    await slot.adopt({ extensionId: "two", client: client("second").value });
    slot.appendContent("first", { label: "crow", text: "one" });
    slot.appendContent("second", { label: "crow", text: "two" });
    expect(slot.readContent("first")).toEqual({ cleared: false, blocks: [{ label: "crow", text: "one" }] });
    expect(slot.readContent("first")).toEqual({ cleared: false, blocks: [{ label: "crow", text: "one" }] });
    slot.clearContent("first");
    expect(slot.takeContent("first")).toEqual({ cleared: true, blocks: [] });
    expect(slot.takeContent("second")).toEqual({ cleared: false, blocks: [{ label: "crow", text: "two" }] });
    expect(() => slot.appendContent("first", { label: "", text: "x".repeat(MAX_SIDEBAR_BLOCK_CHARS + 1) })).toThrow("limit");
    for (let i = 0; i < MAX_SIDEBAR_BLOCKS; i++) slot.appendContent("first", { label: "", text: "x" });
    expect(() => slot.appendContent("first", { label: "", text: "x" })).toThrow("limit");
    await slot.releaseById("first")?.detach();
    expect(slot.takeContent("first")).toBeUndefined();
    await Promise.all(slot.releaseAll().map((pane) => pane.detach()));
});

test("an activation failure rolls back and closes the adopted pane", async () => {
    const slot = sidebar();
    const incoming = client("incoming");

    await expect(slot.adopt({
        extensionId: "vera.btw",
        client: incoming.value,
        attachmentLifetime: "ephemeral",
        initialApprovalMode: "full_access",
        activate() {
            throw new Error("render failed");
        },
    })).rejects.toThrow("render failed");

    expect(incoming.closed).toEqual(["incoming"]);
    expect(slot.pane).toBeUndefined();
    expect(slot.owner).toBeUndefined();
    expect(slot.mention).toBeUndefined();
    expect(slot.attachmentLifetime).toBe("durable");
    expect(slot.initialApprovalMode).toBeUndefined();
});
