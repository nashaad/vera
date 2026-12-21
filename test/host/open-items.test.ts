import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectHost } from "../../src/host/connection.ts";
import { openItemThroughHost } from "../../src/host/open-item-client.ts";
import { OpenItems } from "../../src/host/open-items.ts";
import { parseHostRequest, requestHostShutdownIfIdle } from "../../src/host/protocol.ts";
import { receiveOpenItems } from "../../src/host/receive-open-items-client.ts";
import { startHostServer } from "../../src/host/server.ts";
import type { OpenTarget } from "../../src/open-target.ts";
import { socketTest } from "../support/socket-probe.ts";

const TASK: OpenTarget = { kind: "task", id: "mbp-324" };
const NOTE: OpenTarget = { kind: "note", id: "note_01HZX3K9M2Q4R5S6T7V8W9XYZ0" };

const directories: string[] = [];
afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function recorder(): { readonly ids: string[]; readonly targets: OpenTarget[]; deliver(id: string, target: OpenTarget): void } {
    const ids: string[] = [];
    const targets: OpenTarget[] = [];
    return { ids, targets, deliver: (id, target) => { ids.push(id); targets.push(target); } };
}

test("@core OpenItems hands a request to the receiver and returns its answer", async () => {
    const items = new OpenItems();
    const receiver = recorder();
    items.addReceiver(receiver.deliver);
    const outcome = items.open(TASK);
    expect(receiver.targets).toEqual([TASK]);
    expect(items.answer(receiver.ids[0]!, { status: "opened" })).toBe(true);
    expect(await outcome).toEqual({ status: "opened" });
});

test("OpenItems returns a failed answer unchanged", async () => {
    const items = new OpenItems();
    const receiver = recorder();
    items.addReceiver(receiver.deliver);
    const outcome = items.open(TASK);
    items.answer(receiver.ids[0]!, { status: "failed", message: "No such task." });
    expect(await outcome).toEqual({ status: "failed", message: "No such task." });
});

test("OpenItems reports no window when nothing receives", async () => {
    expect(await new OpenItems().open(TASK)).toEqual({ status: "no_window" });
});

test("OpenItems gives the request to the newest receiver and falls back when it leaves", async () => {
    const items = new OpenItems();
    const older = recorder();
    const newer = recorder();
    items.addReceiver(older.deliver);
    const removeNewer = items.addReceiver(newer.deliver);
    void items.open(TASK);
    expect(newer.targets).toEqual([TASK]);
    expect(older.targets).toEqual([]);
    removeNewer();
    void items.open(NOTE);
    expect(older.targets).toEqual([NOTE]);
});

test("OpenItems ends a waiting request with no window when its receiver leaves", async () => {
    const items = new OpenItems();
    const receiver = recorder();
    const remove = items.addReceiver(receiver.deliver);
    const outcome = items.open(TASK);
    remove();
    expect(await outcome).toEqual({ status: "no_window" });
    expect(items.answer(receiver.ids[0]!, { status: "opened" })).toBe(false);
});

test("OpenItems gives no answer after the wait and refuses a late answer", async () => {
    const items = new OpenItems(20);
    const receiver = recorder();
    items.addReceiver(receiver.deliver);
    expect(await items.open(TASK)).toEqual({ status: "no_answer" });
    expect(items.answer(receiver.ids[0]!, { status: "opened" })).toBe(false);
});

test("OpenItems drops a request whose caller left and accepts only the first answer", async () => {
    const items = new OpenItems();
    const receiver = recorder();
    items.addReceiver(receiver.deliver);
    const controller = new AbortController();
    const dropped = items.open(TASK, controller.signal);
    controller.abort();
    expect(await dropped).toEqual({ status: "no_window" });
    expect(items.answer(receiver.ids[0]!, { status: "opened" })).toBe(false);

    const answered = items.open(NOTE);
    expect(items.answer(receiver.ids[1]!, { status: "opened" })).toBe(true);
    expect(items.answer(receiver.ids[1]!, { status: "opened" })).toBe(false);
    expect(await answered).toEqual({ status: "opened" });
    expect(items.answer("unknown", { status: "opened" })).toBe(false);
});

test("OpenItems treats a receiver that throws as no window", async () => {
    const items = new OpenItems();
    items.addReceiver(() => { throw new Error("closed"); });
    expect(await items.open(TASK)).toEqual({ status: "no_window" });
});

test("the host parses the open requests strictly", () => {
    expect(parseHostRequest('{"type":"receive_open_items"}')).toEqual({ type: "receive_open_items" });
    expect(parseHostRequest('{"type":"receive_open_items","x":1}')).toBeUndefined();
    expect(parseHostRequest(JSON.stringify({ type: "open_item", target: TASK }))).toEqual({ type: "open_item", target: TASK });
    expect(parseHostRequest(JSON.stringify({ type: "open_item", target: { kind: "task", id: "nope" } }))).toBeUndefined();
    expect(parseHostRequest(JSON.stringify({ type: "open_item", target: TASK, extra: 1 }))).toBeUndefined();
    const answer = (outcome: unknown, request_id: unknown = "r1"): string =>
        JSON.stringify({ type: "answer_open_item", request_id, outcome });
    expect(parseHostRequest(answer({ status: "opened" }))).toEqual({
        type: "answer_open_item", request_id: "r1", outcome: { status: "opened" },
    });
    expect(parseHostRequest(answer({ status: "failed", message: "x".repeat(300) }))).toBeDefined();
    expect(parseHostRequest(answer({ status: "failed", message: "x".repeat(301) }))).toBeUndefined();
    expect(parseHostRequest(answer({ status: "failed", message: "" }))).toBeUndefined();
    expect(parseHostRequest(answer({ status: "failed", message: "a\u001b[2Jb" }))).toBeUndefined();
    expect(parseHostRequest(answer({ status: "failed" }))).toBeUndefined();
    expect(parseHostRequest(answer({ status: "no_window" }))).toBeUndefined();
    expect(parseHostRequest(answer({ status: "opened", extra: 1 }))).toBeUndefined();
    expect(parseHostRequest(answer({ status: "opened" }, 5))).toBeUndefined();
    expect(parseHostRequest(answer({ status: "opened" }, ""))).toBeUndefined();
});

async function startServer(options: { openItemWaitMs?: number; canShutdown?: () => boolean } = {}) {
    const directory = mkdtempSync(join(tmpdir(), "vera-open-"));
    directories.push(directory);
    const socketPath = join(directory, "host.sock");
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "host.json"),
        pid: 101,
        startedAt: "2026-07-17T12:00:00.123Z",
        ...options,
    });
    return { server, socketPath };
}

async function answerOnWire(socketPath: string, frame: unknown): Promise<unknown> {
    const connection = await connectHost({ socketPath });
    try {
        await connection.send(frame);
        return await connection.receive();
    } finally {
        connection.close();
    }
}

socketTest("@core a host forwards an open request to a receiver and returns the answer", async () => {
    const { server, socketPath } = await startServer();
    const seen: OpenTarget[] = [];
    const receiver = await receiveOpenItems(socketPath, async (target) => {
        seen.push(target);
        return { status: "opened" };
    }, () => undefined);
    try {
        expect(await openItemThroughHost(socketPath, TASK)).toEqual({ status: "opened" });
        expect(seen).toEqual([TASK]);
    } finally {
        receiver.close();
        await server.close();
    }
});

socketTest("a failed answer and a rejected handler both reach the caller as failed", async () => {
    const { server, socketPath } = await startServer();
    const receiver = await receiveOpenItems(socketPath, async (target) => {
        if (target.kind === "note") throw new Error("Notes\nare\u001b[2J closed");
        return { status: "failed", message: "No such task." };
    }, () => undefined);
    try {
        expect(await openItemThroughHost(socketPath, TASK)).toEqual({ status: "failed", message: "No such task." });
        expect(await openItemThroughHost(socketPath, NOTE)).toEqual({ status: "failed", message: "Notes are [2J closed" });
    } finally {
        receiver.close();
        await server.close();
    }
});

socketTest("a host with no receiver answers no window", async () => {
    const { server, socketPath } = await startServer();
    try {
        expect(await openItemThroughHost(socketPath, TASK)).toEqual({ status: "no_window" });
    } finally {
        await server.close();
    }
});

socketTest("a host answers no_answer when the window does not answer in time", async () => {
    const { server, socketPath } = await startServer({ openItemWaitMs: 50 });
    const receiver = await receiveOpenItems(socketPath, () => new Promise<never>(() => undefined), () => undefined);
    try {
        expect(await openItemThroughHost(socketPath, TASK)).toEqual({ status: "no_answer" });
    } finally {
        receiver.close();
        await server.close();
    }
});

socketTest("a receiver that closes mid-request ends the request with no window", async () => {
    const { server, socketPath } = await startServer();
    const started = Promise.withResolvers<void>();
    const receiver = await receiveOpenItems(socketPath, () => {
        started.resolve();
        return new Promise<never>(() => undefined);
    }, () => undefined);
    try {
        const outcome = openItemThroughHost(socketPath, TASK);
        await started.promise;
        receiver.close();
        expect(await outcome).toEqual({ status: "no_window" });
    } finally {
        await server.close();
    }
});

socketTest("a caller that leaves drops its request, so a late answer is not accepted", async () => {
    const { server, socketPath } = await startServer();
    const requested = Promise.withResolvers<string>();
    const receiving = await connectHost({ socketPath });
    await receiving.send({ type: "receive_open_items" });
    expect(await receiving.receive()).toEqual({ type: "open_items_receiving" });
    const caller = await connectHost({ socketPath });
    try {
        await caller.send({ type: "open_item", target: TASK });
        const frame = await receiving.receive() as { request_id: string; type: string };
        expect(frame.type).toBe("open_item_requested");
        requested.resolve(frame.request_id);
        caller.close();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(await answerOnWire(socketPath, {
            type: "answer_open_item", request_id: await requested.promise, outcome: { status: "opened" },
        })).toEqual({ type: "open_item_answered", accepted: false });
    } finally {
        receiving.close();
        await server.close();
    }
});

socketTest("a second receiver takes over, and the first gets requests again when it leaves", async () => {
    const { server, socketPath } = await startServer();
    const first: OpenTarget[] = [];
    const second: OpenTarget[] = [];
    const one = await receiveOpenItems(socketPath, async (target) => { first.push(target); return { status: "opened" }; }, () => undefined);
    const two = await receiveOpenItems(socketPath, async (target) => { second.push(target); return { status: "opened" }; }, () => undefined);
    try {
        await openItemThroughHost(socketPath, TASK);
        expect(second).toEqual([TASK]);
        expect(first).toEqual([]);
        two.close();
        await new Promise((resolve) => setTimeout(resolve, 50));
        await openItemThroughHost(socketPath, NOTE);
        expect(first).toEqual([NOTE]);
    } finally {
        one.close();
        two.close();
        await server.close();
    }
});

socketTest("an answer sent twice is accepted once, and an unknown id is refused", async () => {
    const { server, socketPath } = await startServer();
    const receiving = await connectHost({ socketPath });
    await receiving.send({ type: "receive_open_items" });
    await receiving.receive();
    try {
        const outcome = openItemThroughHost(socketPath, TASK);
        const frame = await receiving.receive() as { request_id: string };
        const answer = { type: "answer_open_item", request_id: frame.request_id, outcome: { status: "opened" } };
        expect(await answerOnWire(socketPath, answer)).toEqual({ type: "open_item_answered", accepted: true });
        expect(await answerOnWire(socketPath, answer)).toEqual({ type: "open_item_answered", accepted: false });
        expect(await outcome).toEqual({ status: "opened" });
        expect(await answerOnWire(socketPath, { ...answer, request_id: "unknown" }))
            .toEqual({ type: "open_item_answered", accepted: false });
    } finally {
        receiving.close();
        await server.close();
    }
});

socketTest("a bad open frame closes the connection and leaves no request behind", async () => {
    const { server, socketPath } = await startServer();
    try {
        for (const frame of [
            { type: "open_item", target: { kind: "task", id: "bad id" } },
            { type: "open_item" },
            { type: "answer_open_item", request_id: "r", outcome: { status: "failed", message: "y".repeat(301) } },
            { type: "answer_open_item", request_id: "r", outcome: { status: "no_window" } },
            { type: "receive_open_items", extra: true },
        ]) {
            await expect(answerOnWire(socketPath, frame)).rejects.toThrow("host connection closed");
        }
        expect(await openItemThroughHost(socketPath, TASK)).toEqual({ status: "no_window" });
    } finally {
        await server.close();
    }
});

socketTest("@core a connected receiver does not keep the host in use, and stopping the host closes it", async () => {
    const { server, socketPath } = await startServer({ canShutdown: () => true });
    const closed = Promise.withResolvers<void>();
    await receiveOpenItems(socketPath, async () => ({ status: "opened" }), () => closed.resolve());
    expect(await requestHostShutdownIfIdle(socketPath, server.identity)).toMatchObject({
        type: "shutdown_if_idle_accepted",
    });
    await server.close();
    await closed.promise;
});

socketTest("an older host that does not know open_item is reported as unsupported", async () => {
    const { createServer } = await import("node:net");
    const directory = mkdtempSync(join(tmpdir(), "vera-old-"));
    directories.push(directory);
    const socketPath = join(directory, "old.sock");
    const old = createServer((socket) => {
        socket.on("data", () => socket.end('{"type":"protocol_error","reason":"unsupported_or_invalid_command"}\n'));
    });
    await new Promise<void>((resolve) => old.listen(socketPath, resolve));
    try {
        const outcome = await openItemThroughHost(socketPath, TASK);
        expect(outcome).toEqual({ status: "unsupported" });
    } finally {
        old.close();
    }
});
