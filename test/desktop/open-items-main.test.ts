import { expect, test } from "bun:test";

import { OPEN_ITEM_MESSAGE_LIMIT, type OpenItemAnswer } from "../../src/host/open-items.ts";
import { OpenItemsUnsupportedError } from "../../src/host/receive-open-items-client.ts";
import type { OpenTarget } from "../../src/open-target.ts";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { OpenItemRequests, type OpenItemsReceiver } from "../../clients/desktop/src/open-items.ts";
import type { OpenItemLookup } from "../../clients/desktop/src/find-open-item.ts";

type Onrequest = (target: OpenTarget) => Promise<OpenItemAnswer>;

interface FakeReceive {
    readonly socketPath: string;
    readonly onRequest: Onrequest;
    readonly onClose: () => void;
    closed: boolean;
}

const TASK: OpenTarget = { kind: "task", id: "mbp-324" };
const NOTE: OpenTarget = { kind: "note", id: "note_01ARZ3NDEKTSV4RRFFQ69G5FAV" };

interface HarnessOptions {
    readonly restartDelayMs?: number;
    readonly requestWaitMs?: number;
    readonly lookupMs?: number;
    readonly missingMessage?: string;
}

function harness(options: HarnessOptions = {}) {
    const calls: string[] = [];
    const sent: DesktopEvent[] = [];
    const receives: FakeReceive[] = [];
    let holding = false;
    let release: (() => void) | undefined;
    let failure: Error | undefined;
    const lookups: Record<string, OpenItemLookup> = {
        [`task:${TASK.id}`]: { found: true, title: "Open items" },
        [`note:${NOTE.id}`]: { found: true, title: "Note" },
    };
    const requests = new OpenItemRequests({
        find: async (_socketPath, target) => {
            calls.push("find");
            if (options.lookupMs !== undefined) await new Promise((resolve) => setTimeout(resolve, options.lookupMs));
            return lookups[`${target.kind}:${target.id}`]
                ?? { found: false, message: options.missingMessage ?? `There is no ${target.kind} ${target.id}.` };
        },
        send: (event) => {
            calls.push(`send:${event.type}`);
            sent.push(event);
        },
        bringForward: () => calls.push("bring"),
        receive: async (socketPath, onRequest, onClose) => {
            const entry: FakeReceive = { socketPath, onRequest, onClose, closed: false };
            receives.push(entry);
            if (failure !== undefined) throw failure;
            if (holding) await new Promise<void>((resolve) => { release = resolve; });
            return { close: () => { entry.closed = true; } } satisfies OpenItemsReceiver;
        },
        requestWaitMs: options.requestWaitMs ?? 1_000,
        restartDelayMs: options.restartDelayMs ?? 1,
    });
    return {
        requests,
        calls,
        sent,
        receives,
        holdReceiver: () => { holding = true; },
        releaseReceiver: () => release?.(),
        failReceiver: (error: Error | undefined) => { failure = error; },
    };
}

async function until(condition: () => boolean, limitMs = 1_000): Promise<void> {
    const started = Date.now();
    while (!condition()) {
        if (Date.now() - started > limitMs) throw new Error("condition not reached");
        await new Promise((resolve) => setImmediate(resolve));
    }
}

test("@core a host request looks the item up, waits for the page, comes forward, then tells the page", async () => {
    const h = harness();
    h.requests.connect("/host.sock");
    h.requests.pageReady();
    const answer = await h.receives[0]!.onRequest(TASK);
    expect(answer).toEqual({ status: "opened" });
    expect(h.calls).toEqual(["find", "bring", "send:open_item"]);
    expect(h.sent).toEqual([{ type: "open_item", target: TASK, title: "Open items" }]);
});

test("a host request for an item that is not there is answered and nothing else happens", async () => {
    const h = harness();
    h.requests.connect("/host.sock");
    h.requests.pageReady();
    const answer = await h.receives[0]!.onRequest({ kind: "task", id: "mbp-9999" });
    expect(answer).toEqual({ status: "failed", message: "There is no task mbp-9999." });
    expect(h.calls).toEqual(["find"]);
});

test("a host request waits for a page that is still starting", async () => {
    const h = harness();
    h.requests.connect("/host.sock");
    const pending = h.receives[0]!.onRequest(TASK);
    await until(() => h.calls.includes("find"));
    expect(h.calls).toEqual(["find"]);
    h.requests.pageReady();
    expect(await pending).toEqual({ status: "opened" });
    expect(h.calls).toEqual(["find", "bring", "send:open_item"]);
});

test("a host request answers failed when the page never becomes ready", async () => {
    const h = harness({ requestWaitMs: 5 });
    h.requests.connect("/host.sock");
    expect(await h.receives[0]!.onRequest(TASK)).toEqual({ status: "failed", message: "The Vera window did not answer." });
    h.requests.pageReady();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.calls).toEqual(["find"]);
});

test("a page that goes away during the lookup is waited for again", async () => {
    const h = harness();
    h.requests.connect("/host.sock");
    h.requests.pageReady();
    const pending = h.receives[0]!.onRequest(TASK);
    h.requests.pageGone();
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toEqual(["find"]);
    h.requests.pageReady();
    expect(await pending).toEqual({ status: "opened" });
    expect(h.calls).toEqual(["find", "bring", "send:open_item"]);
});

test("a receiver that ends by itself is started again each time until disconnect", async () => {
    const h = harness({ restartDelayMs: 1 });
    h.requests.connect("/host.sock");
    h.receives[0]!.onClose();
    await until(() => h.receives.length === 2);
    h.receives[1]!.onClose();
    await until(() => h.receives.length === 3);
    h.requests.disconnect();
    h.receives[2]!.onClose();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.receives.length).toBe(3);
});

test("a host that is still down is tried until it answers", async () => {
    const h = harness({ restartDelayMs: 1 });
    h.failReceiver(new Error("connect ENOENT /host.sock"));
    h.requests.connect("/host.sock");
    await until(() => h.receives.length >= 3);
    h.failReceiver(undefined);
    const tried = h.receives.length;
    await until(() => h.receives.length === tried + 1);
    h.requests.pageReady();
    expect(await h.receives.at(-1)!.onRequest(TASK)).toEqual({ status: "opened" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.receives.length).toBe(tried + 1);
});

test("a host older than open requests is asked once", async () => {
    const h = harness({ restartDelayMs: 1 });
    h.failReceiver(new OpenItemsUnsupportedError("older"));
    h.requests.connect("/host.sock");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.receives.length).toBe(1);
});

test("a lookup that uses up the wait opens nothing afterwards", async () => {
    const h = harness({ requestWaitMs: 5, lookupMs: 20 });
    h.requests.connect("/host.sock");
    h.requests.pageReady();
    expect(await h.receives[0]!.onRequest(TASK)).toEqual({ status: "failed", message: "The Vera window did not answer." });
    expect(h.calls).toEqual(["find"]);
});

test("a failure message shown in the window is one short line", async () => {
    const h = harness({ missingMessage: `first\nsecond\u001b[31m${"x".repeat(400)}` });
    h.requests.connect("/host.sock");
    h.requests.pageReady();
    await h.requests.openLink("vera://task/mbp-9999");
    const event = h.sent[0] as { readonly type: string; readonly message: string };
    expect(event.message.startsWith("first second [31mx")).toBe(true);
    expect(event.message.length).toBe(OPEN_ITEM_MESSAGE_LIMIT);
});

test("host gone and back: a new connect starts receiving on the new socket", async () => {
    const h = harness();
    h.requests.connect("/first.sock");
    await new Promise((resolve) => setImmediate(resolve));
    h.requests.disconnect();
    expect(h.receives[0]!.closed).toBe(true);
    h.requests.connect("/second.sock");
    expect(h.receives[1]!.socketPath).toBe("/second.sock");
    h.requests.pageReady();
    expect(await h.receives[1]!.onRequest(TASK)).toEqual({ status: "opened" });
});

test("a receiver that finishes connecting after disconnect is closed at once", async () => {
    const h = harness();
    h.holdReceiver();
    h.requests.connect("/host.sock");
    h.requests.disconnect();
    h.releaseReceiver();
    await until(() => h.receives[0]!.closed);
    expect(h.receives[0]!.closed).toBe(true);
});

test("a link waits for the host and the page, then opens", async () => {
    const h = harness();
    const pending = h.requests.openLink("vera://task/mbp-324");
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toEqual([]);
    h.requests.connect("/host.sock");
    await until(() => h.receives.length === 1);
    h.requests.pageReady();
    await pending;
    expect(h.calls).toEqual(["find", "bring", "send:open_item"]);
});

test("a link while the host is stopped says so, and opens once the host is back", async () => {
    const h = harness();
    h.requests.pageReady();
    h.requests.connect("/a.sock");
    h.requests.hostStopped();
    const opening = h.requests.openLink("vera://task/mbp-324");
    expect(h.sent).toEqual([{ type: "open_item_failed", message: "The host is not running." }]);
    h.requests.connect("/b.sock");
    await opening;
    expect(h.sent.at(-1)).toMatchObject({ type: "open_item", target: TASK });
    expect(h.calls.filter((call) => call === "bring")).toHaveLength(2);
});

test("a link while the host is starting waits without a message", async () => {
    const h = harness();
    h.requests.pageReady();
    h.requests.hostStopped();
    h.requests.disconnect();
    const opening = h.requests.openLink("vera://task/mbp-324");
    expect(h.sent).toEqual([]);
    h.requests.connect("/a.sock");
    await opening;
    expect(h.sent).toMatchObject([{ type: "open_item", target: TASK }]);
});

test("two links while the app starts: only the newest opens", async () => {
    const h = harness();
    const older = h.requests.openLink("vera://task/mbp-324");
    const newer = h.requests.openLink(`vera://note/${NOTE.id}`);
    h.requests.connect("/host.sock");
    h.requests.pageReady();
    await Promise.all([older, newer]);
    expect(h.sent).toEqual([{ type: "open_item", target: NOTE, title: "Note" }]);
});

test("a link that names nothing is reported once the page is ready", async () => {
    const h = harness();
    const pending = h.requests.openLink("vera://widget/thing");
    h.requests.pageReady();
    await pending;
    expect(h.sent).toEqual([{ type: "open_item_failed", message: "This link does not name a task, note or chat." }]);
    expect(h.calls).toEqual(["bring", "send:open_item_failed"]);
});

test("a link whose item is missing reports the lookup message", async () => {
    const h = harness();
    h.requests.connect("/host.sock");
    h.requests.pageReady();
    await h.requests.openLink("vera://task/mbp-9999");
    expect(h.sent).toEqual([{ type: "open_item_failed", message: "There is no task mbp-9999." }]);
});

test("close() ends a waiting host request as failed", async () => {
    const h = harness();
    h.requests.connect("/host.sock");
    const pending = h.receives[0]!.onRequest(TASK);
    await until(() => h.calls.includes("find"));
    h.requests.close();
    expect(await pending).toEqual({ status: "failed", message: "Vera is quitting." });
    expect(h.receives[0]!.closed).toBe(true);
    expect(h.sent).toEqual([]);
});
