import { tmpdir } from "node:os";
import { afterEach, expect, jest, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";

import type {
    AgentUpdate,
    ClientCommand,
} from "../../src/engine/protocol.ts";
import { HOST_CAPABILITY_AGENT_ATTACH_RESUME } from "../../src/host/capabilities.ts";
import {
    AgentAttachError,
    type AttachedAgentClient,
} from "../../src/host/attached-client.ts";
import {
    attachReconnectingAgent,
    createReconnectingAgentClient,
    HostBuildChangedError,
} from "../../src/host/reconnecting-agent-client.ts";
import type { WorkIndexSnapshot } from "../../src/host/work-index.ts";
import type { HostStopWaitEvent } from "../../src/host/protocol.ts";
import { AsyncQueue } from "../../src/engine/async-queue.ts";
import { socketTest } from "../support/socket-probe.ts";

const CROW_BUILD = "vera-crow-1";
const KRAKEN_BUILD = "vera-kraken-2";

// A host that reports a build ID, one that answers without one, or one that never answers.
type ScriptedIdentity = { readonly buildId: string } | "no_build_id" | "silent";

const temporaryDirectories: string[] = [];

socketTest(
    "a stopped peer stays attached until it is killed, then closes immediately",
    async () => {
        const directory = temporaryDirectory();
        const socketPath = join(directory, "peer.sock");
        const identityLog = join(directory, "identity.log");
        const peer = Bun.spawn([
            process.execPath,
            join(import.meta.dir, "fixtures/connection-loss-peer.ts"),
            socketPath,
            identityLog,
        ], { stdout: "ignore", stderr: "pipe" });
        let client: AttachedAgentClient | undefined;
        try {
            const readyDeadline = Date.now() + 5_000;
            while (!existsSync(socketPath) && Date.now() < readyDeadline) {
                if (peer.exitCode !== null) throw new Error("Peer exited before listening");
                await Bun.sleep(20);
            }
            expect(existsSync(socketPath)).toBeTrue();
            client = await attachReconnectingAgent({
                socketPath: () => socketPath,
                agentId: "agent-1",
                buildId: CROW_BUILD,
                failOnDisconnect: true,
            });
            expect((await client.receive()).type).toBe("history");
            let settled = false;
            const pending = client.receive().then(
                () => { settled = true; return undefined; },
                (error: unknown) => { settled = true; return error; },
            );
            const initialIdentities = readFileSync(identityLog, "utf8");
            expect(initialIdentities.length).toBeGreaterThan(0);
            await Bun.sleep(1_300);
            expect(readFileSync(identityLog, "utf8")).toBe(initialIdentities);
            peer.kill("SIGSTOP");
            await Bun.sleep(5_300);
            expect(settled).toBeFalse();
            expect(client.closed).toBeFalse();
            const startedAt = performance.now();
            peer.kill("SIGKILL");
            expect(await pending).toBeInstanceOf(Error);
            expect(performance.now() - startedAt).toBeLessThan(2_000);
        } finally {
            client?.close();
            if (peer.exitCode === null) peer.kill("SIGKILL");
            await peer.exited;
        }
    },
    18_000,
);

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

socketTest(
    "reconnecting clients resume from the last update delivered to their caller",
    async () => {
        const directory = temporaryDirectory();
        const firstSocketPath = join(directory, "first.sock");
        const secondSocketPath = join(directory, "second.sock");
        const firstRequests: unknown[] = [];
        const secondRequests: unknown[] = [];
        const firstServer = await scriptedAttachHost(
            firstSocketPath,
            firstRequests,
            [
                {
                    type: "history",
                    entries: [{ kind: "future", value: 1 }, { kind: "reasoning", text: "follow the stars" }],
                    seq: 0,
                },
                { type: "assistant_delta", text: "first", seq: 1 },
            ],
        );
        const secondServer = await scriptedAttachHost(
            secondSocketPath,
            secondRequests,
            [{ type: "assistant_delta", text: "second", seq: 2 }],
        );
        let socketPath = firstSocketPath;
        const client = await attachReconnectingAgent({
            socketPath: () => socketPath,
            agentId: "agent-1",
            buildId: CROW_BUILD,
        });
        socketPath = secondSocketPath;
        try {
            expect(await client.receive()).toMatchObject({
                seq: 0,
                entries: [{ kind: "reasoning", text: "follow the stars" }],
            });
            expect(await client.receive()).toMatchObject({ seq: 1 });
            expect(client.lastSequence).toBe(1);
            expect(await client.receive()).toEqual({
                type: "assistant_delta",
                text: "second",
                seq: 2,
            });
            expect(secondRequests).toContainEqual(expect.objectContaining({
                type: "attach",
                agent_id: "agent-1",
                after_seq: 1,
            }));
        } finally {
            client.close();
            await Promise.all([closeServer(firstServer), closeServer(secondServer)]);
        }
    },
);

socketTest(
    "a reattach refuses a host that came back as another build, without retrying",
    async () => {
        const directory = temporaryDirectory();
        const firstSocketPath = join(directory, "first.sock");
        const secondSocketPath = join(directory, "second.sock");
        const secondRequests: unknown[] = [];
        const firstServer = await scriptedAttachHost(
            firstSocketPath,
            [],
            [{ type: "history", entries: [], seq: 0 }],
        );
        const secondServer = await scriptedAttachHost(
            secondSocketPath,
            secondRequests,
            [{ type: "assistant_delta", text: "kraken", seq: 1 }],
            { buildId: KRAKEN_BUILD },
        );
        let socketPath = firstSocketPath;
        const client = await attachReconnectingAgent({
            socketPath: () => socketPath,
            agentId: "agent-1",
            buildId: CROW_BUILD,
        });
        socketPath = secondSocketPath;
        try {
            expect(await client.receive()).toMatchObject({ seq: 0 });
            const startedAt = Date.now();
            const failure = await client.receive().then(
                () => undefined,
                (error: unknown) => error,
            );
            expect(failure).toBeInstanceOf(HostBuildChangedError);
            expect(failure).toMatchObject({
                clientBuildId: CROW_BUILD,
                hostBuildId: KRAKEN_BUILD,
            });
            expect(Date.now() - startedAt).toBeLessThan(2_000);
            expect(secondRequests).toEqual([]);
        } finally {
            client.close();
            await Promise.all([closeServer(firstServer), closeServer(secondServer)]);
        }
    },
);

socketTest(
    "a first attach refuses a host of another build or one that reports none",
    async () => {
        const directory = temporaryDirectory();
        for (const identity of [{ buildId: KRAKEN_BUILD }, "no_build_id"] as const) {
            const socketPath = join(directory, "host.sock");
            const requests: unknown[] = [];
            const server = await scriptedAttachHost(socketPath, requests, [], identity);
            try {
                const failure = await attachReconnectingAgent({
                    socketPath: () => socketPath,
                    agentId: "agent-1",
                    buildId: CROW_BUILD,
                }).then(() => undefined, (error: unknown) => error);
                expect(failure).toBeInstanceOf(HostBuildChangedError);
                expect(failure).toMatchObject({
                    clientBuildId: CROW_BUILD,
                    hostBuildId: identity === "no_build_id" ? undefined : KRAKEN_BUILD,
                });
                expect(requests).toEqual([]);
            } finally {
                await closeServer(server);
            }
        }
    },
);

socketTest(
    "a host that never confirms its build is not attached",
    async () => {
        const socketPath = join(temporaryDirectory(), "host.sock");
        const requests: unknown[] = [];
        const server = await scriptedAttachHost(socketPath, requests, [], "silent");
        try {
            const failure = await attachReconnectingAgent({
                socketPath: () => socketPath,
                agentId: "agent-1",
                buildId: CROW_BUILD,
            }).then(() => undefined, (error: unknown) => error);
            expect(failure).toBeInstanceOf(Error);
            expect((failure as Error).message).toContain("did not report its build");
            expect(requests).toEqual([]);
        } finally {
            await closeServer(server);
        }
    },
);

test(
    "reconnect exhaustion is visible and bounded",
    async () => {
        const initial = fakeClient([
            { type: "history", entries: [], seq: 0 },
        ]);
        let attempts = 0;
        const client = createReconnectingAgentClient(
            initial,
            async (cursor) => {
                expect(cursor).toBe(0);
                attempts += 1;
                throw new Error("host is unavailable");
            },
            { deadlineMs: 50, delaysMs: [0, 1, 1] },
        );
        expect(await client.receive()).toMatchObject({ seq: 0 });
        await expect(client.receive()).rejects.toThrow(
            "Could not reconnect agent before its deadline",
        );
        expect(attempts).toBe(3);
        client.close();
    },
);

test("@core reconnect budget spans receives after replay then disconnect", async () => {
    const initial = fakeClient([], 4);
    let attempts = 0;
    const client = createReconnectingAgentClient(initial, async () => {
        attempts += 1;
        return fakeClient([{
            type: "assistant_delta",
            text: `replay ${attempts}`,
            seq: 5,
        }], 4);
    }, { deadlineMs: 75, delaysMs: [0], failOnDisconnect: true, retryDirectDisconnect: () => true });
    try {
        expect((await client.receive()).type).toBe("assistant_delta");
        await expect(client.receive()).rejects.toThrow("Could not reconnect agent before its deadline");
        expect(attempts).toBe(1);
    } finally {
        client.close();
    }
});

test("the reconnect deadline spans successful replay receives", async () => {
    let attempts = 0;
    const client = createReconnectingAgentClient(fakeClient([], 4), async () => {
        attempts += 1;
        return fakeClient([{ type: "assistant_delta", text: "replay", seq: 5 }], 4);
    }, { deadlineMs: 50, delaysMs: [0, 0], failOnDisconnect: true, retryDirectDisconnect: () => true });
    try {
        await client.receive();
        await Bun.sleep(75);
        await expect(client.receive()).rejects.toThrow("Could not reconnect agent before its deadline");
        expect(attempts).toBe(1);
    } finally {
        client.close();
    }
});

test("an attachment arriving after the deadline is closed", async () => {
    let replacementClosed = false;
    const client = createReconnectingAgentClient(fakeClient([], 4), async () => {
        await Bun.sleep(60);
        return { ...fakeClient([{ type: "history", entries: [], seq: 5 }]),
            close: () => { replacementClosed = true; } };
    }, { deadlineMs: 30, delaysMs: [0] });
    try {
        await expect(client.receive()).rejects.toThrow("Could not reconnect agent before its deadline");
        expect(replacementClosed).toBeTrue();
    } finally {
        client.close();
    }
});

test("a direct attachment resets its reconnect budget only after 30 seconds open", async () => {
    jest.useFakeTimers();
    let attempts = 0;
    let dropped = false;
    const create = () => createReconnectingAgentClient(fakeClient([], 4), async () => {
        attempts += 1;
        return {
            ...fakeClient([{ type: "assistant_delta", text: "replay", seq: 5 }], 4),
            get closed() { return dropped; },
        };
    }, { deadlineMs: 120_000, delaysMs: [0], failOnDisconnect: true, retryDirectDisconnect: () => true });
    const early = create();
    let closedBeforeReset: AttachedAgentClient | undefined;
    let stable: AttachedAgentClient | undefined;
    try {
        await early.receive();
        jest.advanceTimersByTime(29_999);
        await expect(early.receive()).rejects.toThrow("Could not reconnect agent before its deadline");
        expect(attempts).toBe(1);
        closedBeforeReset = create();
        await closedBeforeReset.receive();
        dropped = true;
        jest.advanceTimersByTime(30_000);
        await expect(closedBeforeReset.receive()).rejects.toThrow("Could not reconnect agent before its deadline");
        expect(attempts).toBe(2);
        dropped = false;
        stable = create();
        await stable.receive();
        jest.advanceTimersByTime(30_000);
        expect((await stable.receive()).type).toBe("assistant_delta");
        expect(attempts).toBe(4);
    } finally {
        early.close();
        closedBeforeReset?.close();
        stable?.close();
        jest.useRealTimers();
    }
});

test("@core replacement attachments start immediately then back off across receives", async () => {
    jest.useFakeTimers();
    const initial = {
        ...fakeClient([], 4),
        receive: () => Promise.reject(new Error("host connection closed")),
    };
    let attempts = 0;
    const client = createReconnectingAgentClient(initial, async () => {
        attempts += 1;
        if (attempts === 2) throw new Error("host is unavailable");
        return fakeClient([{ type: "assistant_delta", text: "replay", seq: 5 }], 4);
    }, { deadlineMs: 60_000, failOnDisconnect: true, retryDirectDisconnect: () => true });
    const flush = async (): Promise<void> => {
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
    };
    try {
        const first = client.receive();
        void first.catch(() => undefined);
        await Promise.resolve();
        expect(attempts).toBe(1);
        expect((await first).type).toBe("assistant_delta");

        const second = client.receive();
        void second.catch(() => undefined);
        await flush();
        jest.advanceTimersByTime(249);
        await flush();
        expect(attempts).toBe(1);
        jest.advanceTimersByTime(1);
        await flush();
        expect(attempts).toBe(2);
        jest.advanceTimersByTime(499);
        await flush();
        expect(attempts).toBe(2);
        jest.advanceTimersByTime(1);
        await flush();
        expect(attempts).toBe(3);
        expect((await second).type).toBe("assistant_delta");

        for (const wait of [1_000, 2_000, 4_000, 5_000, 5_000]) {
            const previousAttempts = attempts;
            const next = client.receive();
            void next.catch(() => undefined);
            await flush();
            jest.advanceTimersByTime(wait - 1);
            await flush();
            expect(attempts).toBe(previousAttempts);
            jest.advanceTimersByTime(1);
            await flush();
            expect(attempts).toBe(previousAttempts + 1);
            expect((await next).type).toBe("assistant_delta");
        }
    } finally {
        client.close();
        jest.useRealTimers();
    }
});

test("attachment-private work makes a disconnect terminal", async () => {
    const initial = fakeClient([], 4);
    let reconnects = 0;
    const client = createReconnectingAgentClient(initial, async () => {
        reconnects += 1;
        return fakeClient([], 4);
    });
    await client.send({
        type: "oneshot",
        requestId: "oneshot-1",
        model: "test",
        messages: [],
    });
    await expect(client.receive()).rejects.toThrow(
        "attachment-private request was pending",
    );
    expect(reconnects).toBe(0);
});

test("a prompt remains private until its sequenced acceptance arrives", async () => {
    const pending = Promise.withResolvers<void>();
    const initial = { ...fakeClient([], 4), send: async () => pending.promise };
    const client = createReconnectingAgentClient(initial, async () =>
        fakeClient([], 4));
    const sending = client.send({ type: "prompt", content: "hello" });
    await expect(client.receive()).rejects.toThrow(
        "attachment-private request was pending",
    );
    pending.reject(new Error("closed"));
    await expect(sending).rejects.toThrow("closed");
    client.close();
});

test("sequenced skill replies survive a dropped connection without resubmission", async () => {
    const initial = fakeClient([], 4);
    const recovered = fakeClient([{
        type: "skill_invocation_accepted",
        requestId: "invoke-1",
        name: "deploy",
        prompt: "/deploy staging",
        queued: false,
        seq: 5,
    }], 4);
    const cursors: Array<number | undefined> = [];
    const sent: ClientCommand[] = [];
    const initialWithSend: AttachedAgentClient = {
        ...initial,
        send: async (command) => {
            sent.push(command);
        },
    };
    const client = createReconnectingAgentClient(
        initialWithSend,
        async (cursor) => {
            cursors.push(cursor);
            return recovered;
        },
    );
    const command: ClientCommand = {
        type: "invoke_skill",
        requestId: "invoke-1",
        name: "deploy",
        argumentsText: "staging",
    };

    await client.send(command);
    expect(await client.receive()).toEqual({
        type: "skill_invocation_accepted",
        requestId: "invoke-1",
        name: "deploy",
        prompt: "/deploy staging",
        queued: false,
        seq: 5,
    });
    expect(sent).toEqual([command]);
    expect(cursors).toEqual([4]);
    client.close();
});

test("another attachment's prompt does not settle this client's prompts", async () => {
    const pending = Promise.withResolvers<void>();
    const initial = { ...fakeClient([
        { type: "user_prompt", content: "someone else", seq: 5 },
    ], 4), send: async () => pending.promise };
    const client = createReconnectingAgentClient(initial, async () =>
        fakeClient([], 5));
    const first = client.send({ type: "prompt", content: "first" });
    const second = client.send({ type: "prompt", content: "second" });
    expect(await client.receive()).toMatchObject({ content: "someone else" });
    await expect(client.receive()).rejects.toThrow(
        "attachment-private request was pending",
    );
    pending.reject(new Error("closed"));
    await Promise.allSettled([first, second]);
    client.close();
});

test("clients without resume support reconnect from a fresh checkpoint", async () => {
    const initial = fakeClient([], 4, false);
    const recovered = fakeClient([
        { type: "history", entries: [], seq: 5 },
    ], undefined, false);
    const cursors: Array<number | undefined> = [];
    const client = createReconnectingAgentClient(initial, async (cursor) => {
        cursors.push(cursor);
        return recovered;
    });
    expect(await client.receive()).toMatchObject({ seq: 5 });
    expect(cursors).toEqual([undefined]);
    client.close();
});

test("repeated attachments that close without an update stop retrying", async () => {
    const initial = fakeClient([], 4);
    const abort = new AbortController();
    let attempts = 0;
    const client = createReconnectingAgentClient(initial, async () => {
        attempts += 1;
        if (attempts > 50) abort.abort(new Error("Too many reconnects"));
        return fakeClient([], 4);
    }, { deadlineMs: 180, delaysMs: [0, 30, 60] });
    try {
        await expect(client.receive(abort.signal)).rejects.toThrow();
        expect(attempts).toBeLessThan(10);
    } finally {
        client.close();
    }
});

test("a stopped notice ends an interactive direct attachment without retrying", async () => {
    let notice: ((event: HostStopWaitEvent) => void) | undefined;
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4), closed: true,
        onStopWait(listener) { notice = listener; return () => { notice = undefined; }; },
    };
    let attempts = 0;
    const client = createReconnectingAgentClient(initial, async () => {
        attempts += 1;
        return fakeClient([{ type: "history", entries: [], seq: 0 }]);
    }, { failOnDisconnect: true, retryDirectDisconnect: () => true });
    try {
        notice?.({ type: "host_stop_wait_cleared", reason: "stopped" });
        await expect(client.receive()).rejects.toThrow("host connection closed");
        expect(attempts).toBe(0);
    } finally {
        client.close();
    }
});

for (const announceRestart of [false, true]) {
    test(`an update handoff retries a direct attachment ${announceRestart ? "after" : "before"} its restart notice`, async () => {
        let notice: ((event: HostStopWaitEvent) => void) | undefined;
        const initial: AttachedAgentClient = {
            ...fakeClient([], 4), closed: true,
            onStopWait(listener) { notice = listener; return () => { notice = undefined; }; },
        };
        let attempts = 0;
        const client = createReconnectingAgentClient(initial, async () => {
            attempts += 1;
            return fakeClient([{ type: "history", entries: [], seq: 0 }]);
        }, { failOnDisconnect: true, retryDirectDisconnect: () => true });
        try {
            notice?.({ type: "host_stop_wait", kind: "update", target_build_id: "next-build", waiting_on: [] });
            notice?.({ type: "host_stop_wait_cleared", reason: "stopped" });
            if (announceRestart) notice?.({ type: "host_restarting", build_id: "next-build" });
            expect((await client.receive()).type).toBe("history");
            expect(attempts).toBe(1);
        } finally {
            client.close();
        }
    });
}

test("a non-interactive attachment still retries after a stopped notice", async () => {
    let notice: ((event: HostStopWaitEvent) => void) | undefined;
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4), closed: true,
        onStopWait(listener) { notice = listener; return () => { notice = undefined; }; },
    };
    let attempts = 0;
    const client = createReconnectingAgentClient(initial, async () => {
        attempts += 1;
        return fakeClient([{ type: "history", entries: [], seq: 0 }]);
    }, { retryDirectDisconnect: () => true });
    try {
        notice?.({ type: "host_stop_wait_cleared", reason: "stopped" });
        expect((await client.receive()).type).toBe("history");
        expect(attempts).toBe(1);
    } finally {
        client.close();
    }
});

test("a failed attachment replays its terminal event before reporting disconnection", async () => {
    let notice: ((event: HostStopWaitEvent) => void) | undefined;
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4), failed: true, closed: true,
        onStopWait(listener) { notice = listener; return () => { notice = undefined; }; },
    };
    const recovered = fakeClient([
        { type: "history", entries: [], seq: 0 },
        { type: "agent_failed", failureId: "failure-1", detail: "Worker stopped", seq: 1 },
    ], undefined);
    const cursors: Array<number | undefined> = [];
    const client = createReconnectingAgentClient(initial, async (cursor) => {
        cursors.push(cursor);
        return recovered;
    }, { failOnDisconnect: true });
    try {
        notice?.({ type: "host_stop_wait_cleared", reason: "stopped" });
        await client.send({ type: "get_model_settings", requestId: "pending-settings" });
        expect((await client.receive()).type).toBe("history");
        expect(await client.receive()).toMatchObject({ type: "agent_failed", detail: "Worker stopped" });
        expect(cursors).toEqual([undefined]);
    } finally {
        client.close();
    }
});

test("a replacement without resume support falls back to a fresh checkpoint", async () => {
    const initial = fakeClient([], 4);
    const recovered = fakeClient([
        { type: "history", entries: [], seq: 5 },
    ], undefined, false);
    const cursors: Array<number | undefined> = [];
    const client = createReconnectingAgentClient(initial, async (cursor) => {
        cursors.push(cursor);
        if (cursor !== undefined) {
            throw new AgentAttachError("resume unavailable", "unavailable");
        }
        return recovered;
    });
    expect(await client.receive()).toMatchObject({ seq: 5 });
    expect(cursors).toEqual([4, undefined]);
    client.close();
});

test("closing aborts an in-flight reconnect without another attempt", async () => {
    const initial = fakeClient([], 4);
    let attempts = 0;
    const started = Promise.withResolvers<void>();
    const client = createReconnectingAgentClient(initial, (_cursor, signal) => {
        attempts += 1;
        started.resolve();
        return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
                once: true,
            });
        });
    });
    const receiving = client.receive();
    await started.promise;
    client.close();
    await expect(receiving).rejects.toThrow("closed");
    expect(attempts).toBe(1);
});

test("commands wait for an in-flight reconnect", async () => {
    const initial = fakeClient([], 4);
    const attached = Promise.withResolvers<AttachedAgentClient>();
    const started = Promise.withResolvers<void>();
    const sent: ClientCommand[] = [];
    const recoveredBase = fakeClient([
        { type: "user_prompt", content: "after reconnect", seq: 5 },
    ], 4);
    const recovered: AttachedAgentClient = {
        ...recoveredBase,
        send: async (command) => {
            sent.push(command);
        },
    };
    const client = createReconnectingAgentClient(initial, async () => {
        started.resolve();
        return attached.promise;
    });
    const receiving = client.receive();
    await started.promise;
    const sending = client.send({ type: "prompt", content: "after reconnect" });
    attached.resolve(recovered);
    await sending;
    expect(await receiving).toMatchObject({ type: "user_prompt" });
    expect(sent).toEqual([{ type: "prompt", content: "after reconnect", requestId: expect.any(String) }]);
    client.close();
});

test("reconnecting clients release through their current attachment", async () => {
    let releasedWith: string | undefined;
    const initial: AttachedAgentClient = {
        ...fakeClient([], 0),
        release: async (policy) => {
            releasedWith = policy;
            return {
                outcome: "detached",
                remainingInteractiveClients: 1,
            };
        },
    };
    const client = createReconnectingAgentClient(initial, async () => initial);

    expect(await client.release?.("stop_if_last")).toEqual({
        outcome: "detached",
        remainingInteractiveClients: 1,
    });
    expect(releasedWith).toBe("stop_if_last");
    expect(client.closed).toBeTrue();
});

test("closing during an unanswered release closes the attachment", async () => {
    let attachmentClosed = false;
    const initial: AttachedAgentClient = {
        ...fakeClient([], 0),
        release: () => new Promise(() => {}),
        close: () => {
            attachmentClosed = true;
        },
    };
    const client = createReconnectingAgentClient(initial, async () => initial);

    void client.release?.("stop_if_last");
    client.close();

    expect(attachmentClosed).toBeTrue();
});

test("a reconnect publishes the replacement background snapshot", async () => {
    const initial = fakeClient([], 4);
    const recovered = fakeClient([
        { type: "assistant_delta", text: "continued", seq: 5 },
    ], 4, true, { running: 1, children: ["worker"], has_parent: false });
    const client = createReconnectingAgentClient(initial, async () => recovered);
    const snapshots: unknown[] = [];
    client.onBackgroundAgents(() => {
        throw new Error("observer failed");
    });
    client.onBackgroundAgents((snapshot) => snapshots.push(snapshot));
    await client.receive();
    expect(snapshots).toEqual([
        { running: 1, children: ["worker"], has_parent: false },
    ]);
    client.close();
});

test("a reconnect publishes a replacement work index already received", async () => {
    const initialIndex: WorkIndexSnapshot = {
        rows: [],
        needs_you: 0,
        working: 0,
    };
    const replacementIndex: WorkIndexSnapshot = {
        rows: [{
            id: "agent-2",
            session_id: "agent-2",
            session_path: "/sessions/agent-2.jsonl",
            title: "Review changes",
            section: "needs_you",
            reason: "approval",
            summary: "Approve bash",
            workspace: "/work/one",
            updated_at: "2026-08-22T12:00:00.000Z",
        }],
        needs_you: 1,
        working: 0,
    };
    const background = {
        running: 0,
        children: [] as string[],
        has_parent: false,
    };
    const initial = fakeClient([], 4, true, background, initialIndex);
    const recovered = fakeClient([
        { type: "assistant_delta", text: "continued", seq: 5 },
    ], 4, true, background, replacementIndex);
    const client = createReconnectingAgentClient(initial, async () => recovered);
    const snapshots: WorkIndexSnapshot[] = [];
    client.onWorkIndex(() => {
        throw new Error("observer failed");
    });
    client.onWorkIndex((snapshot) => snapshots.push(snapshot));

    await client.receive();

    expect(client.workIndex).toEqual(replacementIndex);
    expect(snapshots).toEqual([replacementIndex]);
    client.close();
});

test("session titles come from the current attachment only", async () => {
    const initialListeners = new Set<(title: string | undefined) => void>();
    const recoveredListeners = new Set<(title: string | undefined) => void>();
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4),
        onSessionTitle(listener) {
            initialListeners.add(listener);
            return () => initialListeners.delete(listener);
        },
    };
    const recovered: AttachedAgentClient = {
        ...fakeClient([
            { type: "assistant_delta", text: "continued", seq: 5 },
        ], 4),
        onSessionTitle(listener) {
            recoveredListeners.add(listener);
            return () => recoveredListeners.delete(listener);
        },
    };
    const client = createReconnectingAgentClient(initial, async () => recovered);
    const titles: (string | undefined)[] = [];
    client.onSessionTitle(() => {
        throw new Error("observer failed");
    });
    client.onSessionTitle((title) => titles.push(title));

    for (const listener of initialListeners) listener("Crow's nest");
    await client.receive();
    for (const listener of initialListeners) listener("Stale");
    for (const listener of recoveredListeners) listener("Buried treasure map");
    for (const listener of recoveredListeners) listener(undefined);

    expect(initialListeners.size).toBe(0);
    expect(titles).toEqual(["Crow's nest", "Buried treasure map", undefined]);
    expect(client.sessionTitle).toBeUndefined();
    client.close();
    expect(recoveredListeners.size).toBe(0);
});

test("show requests come from the current attachment only", async () => {
    const initialListeners = new Set<(target: string) => void>();
    const recoveredListeners = new Set<(target: string) => void>();
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4),
        onSessionShow(listener) {
            initialListeners.add(listener);
            return () => initialListeners.delete(listener);
        },
    };
    const recovered: AttachedAgentClient = {
        ...fakeClient([
            { type: "assistant_delta", text: "continued", seq: 5 },
        ], 4),
        onSessionShow(listener) {
            recoveredListeners.add(listener);
            return () => recoveredListeners.delete(listener);
        },
    };
    const client = createReconnectingAgentClient(initial, async () => recovered);
    const targets: string[] = [];
    client.onSessionShow(() => {
        throw new Error("observer failed");
    });
    client.onSessionShow((target) => targets.push(target));

    for (const listener of initialListeners) listener("dialog.themes");
    await client.receive();
    for (const listener of initialListeners) listener("dialog.stale");
    for (const listener of recoveredListeners) listener("settings.providers");

    expect(initialListeners.size).toBe(0);
    expect(targets).toEqual(["dialog.themes", "settings.providers"]);
    client.close();
    expect(recoveredListeners.size).toBe(0);
});

test("a second concurrent receive is rejected explicitly", async () => {
    const updates = new AsyncQueue<AgentUpdate>();
    const initial = fakeClientFromQueue(updates);
    const client = createReconnectingAgentClient(initial, async () => initial);
    const first = client.receive();
    await expect(client.receive()).rejects.toThrow("already has a pending receive");
    updates.push({ type: "history", entries: [], seq: 0 });
    expect(await first).toMatchObject({ seq: 0 });
    client.close();
});

test("a paging client retries a page on its replacement attachment", async () => {
    const response = {
        type: "history_page" as const,
        request_id: "history-page-1",
        before: "older#0",
        entries: [{
            kind: "reasoning" as const,
            id: "older#r0",
            text: "follow the stars",
        }, {
            kind: "assistant" as const,
            id: "older#0",
            text: "older",
        }],
        page: {
            pageVersion: 1,
            hasMore: false,
            headId: "message-4",
            tailId: "older#0",
        },
    };
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4),
        requestHistoryPage: async () => {
            throw new Error("host connection closed");
        },
    };
    let retried: string | undefined;
    const recovered: AttachedAgentClient = {
        ...fakeClient([{
            type: "assistant_delta",
            text: "continued",
            seq: 5,
        }], 4),
        requestHistoryPage: async (before) => {
            retried = before;
            return response;
        },
    };
    const cursors: Array<number | undefined> = [];
    const client = createReconnectingAgentClient(initial, async (cursor) => {
        cursors.push(cursor);
        return recovered;
    });
    await expect(client.requestHistoryPage("older#0")).rejects
        .toThrow("closed");
    expect(await client.receive()).toMatchObject({ seq: 5 });
    expect(cursors).toEqual([4]);

    const page = await client.requestHistoryPage("older#0");
    expect(page.entries[0]).toEqual({ kind: "reasoning", id: "older#r0", text: "follow the stars" });
    expect(page.entries[1]!.id).toBe("older#0");
    expect(retried).toBe("older#0");
    client.close();
});

test("a background command count is read from the current attachment and not retried across a reconnect", async () => {
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4),
        readBackgroundCommandCount: async () => {
            throw new Error("host connection closed");
        },
    };
    const recovered: AttachedAgentClient = {
        ...fakeClient([{ type: "assistant_delta", text: "continued", seq: 5 }], 4),
        readBackgroundCommandCount: async () => 2,
    };
    const client = createReconnectingAgentClient(initial, async () => recovered);
    await expect(client.readBackgroundCommandCount()).rejects.toThrow("closed");
    expect(await client.receive()).toMatchObject({ seq: 5 });
    await expect(client.readBackgroundCommandCount()).resolves.toBe(2);
    client.close();
    await expect(client.readBackgroundCommandCount()).rejects.toThrow("closed");
});

test("a reconnect to a healthy host publishes host_restored when the old attachment lost its host", async () => {
    let notice: ((event: HostStopWaitEvent) => void) | undefined;
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4), closed: true, hostLost: false,
        onStopWait(listener) { notice = listener; return () => { notice = undefined; }; },
    };
    const client = createReconnectingAgentClient(initial, async () => {
        return fakeClient([{ type: "history", entries: [], seq: 0 }]);
    }, { retryDirectDisconnect: () => true });
    const events: HostStopWaitEvent[] = [];
    client.onStopWait((event) => events.push(event));
    try {
        notice?.({ type: "host_lost" });
        expect(client.hostLost).toBe(true);
        expect((await client.receive()).type).toBe("history");
        expect(events).toEqual([{ type: "host_lost" }, { type: "host_restored" }]);
        expect(client.hostLost).toBe(false);
    } finally {
        client.close();
    }
});

test("a reconnect publishes no host change when no host was lost", async () => {
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4), closed: true, hostLost: false,
    };
    const client = createReconnectingAgentClient(initial, async () => {
        return fakeClient([{ type: "history", entries: [], seq: 0 }]);
    }, { retryDirectDisconnect: () => true });
    const events: HostStopWaitEvent[] = [];
    client.onStopWait((event) => events.push(event));
    try {
        expect((await client.receive()).type).toBe("history");
        expect(events).toEqual([]);
        expect(client.hostLost).toBe(false);
    } finally {
        client.close();
    }
});

test("a reconnect to a lost host publishes host_lost for the replacement attachment", async () => {
    const initial: AttachedAgentClient = {
        ...fakeClient([], 4), closed: true, hostLost: false,
    };
    const client = createReconnectingAgentClient(initial, async () => {
        return { ...fakeClient([{ type: "history", entries: [], seq: 0 }]), hostLost: true };
    }, { retryDirectDisconnect: () => true });
    const events: HostStopWaitEvent[] = [];
    client.onStopWait((event) => events.push(event));
    try {
        expect((await client.receive()).type).toBe("history");
        expect(events).toEqual([{ type: "host_lost" }]);
        expect(client.hostLost).toBe(true);
    } finally {
        client.close();
    }
});

function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-reconnect-client-"));
    temporaryDirectories.push(directory);
    return directory;
}

async function scriptedAttachHost(
    socketPath: string,
    requests: unknown[],
    updates: readonly unknown[],
    identity: ScriptedIdentity = { buildId: CROW_BUILD },
): Promise<Server> {
    const server = createServer((socket) => {
        let input = "";
        socket.on("data", (chunk: Buffer) => {
            input += chunk.toString("utf8");
            const newlineAt = input.indexOf("\n");
            if (newlineAt === -1) return;
            const request = JSON.parse(input.slice(0, newlineAt)) as { readonly type?: string };
            if (request.type === "host_identity") {
                if (identity === "silent") return;
                socket.end(`${JSON.stringify({
                    type: "host_identity",
                    pid: process.pid,
                    started_at: new Date().toISOString(),
                    ...(identity === "no_build_id" ? {} : { build_id: identity.buildId }),
                })}\n`);
                return;
            }
            requests.push(request);
            socket.write(`${JSON.stringify({
                type: "attached",
                agent_id: "agent-1",
                workspace: "/work/one",
                capabilities: [HOST_CAPABILITY_AGENT_ATTACH_RESUME],
                background_agents: {
                    running: 0,
                    children: [],
                    has_parent: false,
                },
            })}\n`);
            for (const update of updates) {
                socket.write(`${JSON.stringify(update)}\n`);
            }
            socket.end();
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
    });
    return server;
}

function fakeClient(
    values: readonly AgentUpdate[],
    initialSequence?: number,
    supportsResume = true,
    backgroundAgents = { running: 0, children: [] as string[], has_parent: false },
    workIndex?: WorkIndexSnapshot,
): AttachedAgentClient {
    const updates = new AsyncQueue<AgentUpdate>();
    for (const value of values) updates.push(value);
    updates.fail(new Error("host connection closed"));
    return fakeClientFromQueue(
        updates,
        initialSequence,
        supportsResume,
        backgroundAgents,
        workIndex,
    );
}

function fakeClientFromQueue(
    updates: AsyncQueue<AgentUpdate>,
    initialSequence?: number,
    supportsResume = true,
    backgroundAgents = { running: 0, children: [] as string[], has_parent: false },
    workIndex?: WorkIndexSnapshot,
): AttachedAgentClient {
    let lastSequence = initialSequence;
    return {
        agentId: "agent-1",
        workspace: "/work/one",
        get lastSequence() {
            return lastSequence;
        },
        capabilities: supportsResume ? [HOST_CAPABILITY_AGENT_ATTACH_RESUME] : [],
        supportsHostCapability: (capability) =>
            supportsResume && capability === HOST_CAPABILITY_AGENT_ATTACH_RESUME,
        backgroundAgents,
        onBackgroundAgents: () => () => undefined,
        workIndex,
        onWorkIndex: () => () => undefined,
        sessionTitle: undefined,
        onSessionTitle: () => () => undefined,
        onSessionShow: () => () => undefined,
        stopWait: undefined,
        hostLost: false,
        onStopWait: () => () => undefined,
        send: async () => undefined,
        async receive(signal) {
            const update = await updates.receive(signal);
            if ("seq" in update) lastSequence = update.seq;
            return update;
        },
        requestHistoryPage: async () => {
            throw new Error("History paging is not supported by this fake");
        },
        readImageAttachment: async () => { throw new Error("unused"); },
        readBackgroundCommandCount: async () => {
            throw new Error("Background command counts are not supported by this fake");
        },
        listExtensionCommands: async () => [],
        runExtensionCommand: async () => ({
            version: 1,
            source: "test",
            body: { kind: "text", text: "" },
        }),
        detach: async () => undefined,
        close: () => undefined,
        closed: false,
    };
}

function closeServer(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => error === undefined ? resolve() : reject(error));
    });
}
