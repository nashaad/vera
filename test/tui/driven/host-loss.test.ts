import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TuiAgentClient } from "../../../clients/tui/agent-client.ts";
import { AsyncQueue } from "../../../src/engine/async-queue.ts";
import type { AgentUpdate, ClientCommand } from "../../../src/engine/protocol.ts";
import type { BootCheck } from "../../../src/host/boot.ts";
import type { HostStopWaitEvent } from "../../../src/host/protocol.ts";
import { HostConnectionClosedError } from "../../../src/host/connection.ts";
import { startTuiTestSession, waitForAnswerKeys } from "../../support/tui-harness.ts";

interface StartOptions {
    readonly boot: { onCheck(check: BootCheck): void };
}

interface ControlledClient {
    readonly client: TuiAgentClient;
    notice(event: HostStopWaitEvent): void;
}

function controlledClient(label: string): ControlledClient {
    const updates = new AsyncQueue<AgentUpdate>();
    updates.push({ type: "history", entries: [{ kind: "assistant", text: label }], seq: 0 });
    const listeners = new Set<(event: HostStopWaitEvent) => void>();
    const client: TuiAgentClient = {
        agentId: "crow-session",
        async send() {},
        receive: (signal) => updates.receive(signal),
        onStopWait(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        async detach() {},
        close() {},
    };
    return {
        client,
        notice: (event) => { for (const listener of listeners) listener(event); },
    };
}

interface StartCall {
    readonly agentId: string;
    readonly options: Record<string, unknown> | undefined;
}

async function startSession(
    startMissingHost: (agentId: string) => Promise<void>,
    calls: StartCall[],
    label: string,
) {
    const attached = controlledClient(label);
    const session = await startTuiTestSession({
        home: mkdtempSync(join(tmpdir(), "vera-host-loss-")),
        dependencies: () => ({
            client: attached.client,
            clientBuildId: "same-build",
            installedBuildId: () => "same-build",
            startMissingHost: async (agentId, options) => {
                calls.push({ agentId, options: options as Record<string, unknown> | undefined });
                await startMissingHost(agentId);
            },
        }),
    });
    return { attached, session };
}

test("host loss shows reconnecting and starts a host without replacing it", async () => {
    const calls: StartCall[] = [];
    const { attached, session } = await startSession(async () => {}, calls, "First crow voyage");
    try {
        await session.waitForVisiblePane("First crow voyage");
        attached.notice({ type: "host_lost" });
        await session.waitForVisiblePane("reconnecting…");
        await session.settle(200);
        expect(calls.length).toBe(1);
        expect(calls[0]?.agentId).toBe("crow-session");
        expect(calls[0]?.options).not.toHaveProperty("replaceExisting");
        expect(calls[0]?.options).not.toHaveProperty("confirmWedge");
    } finally {
        await session.close();
    }
}, 15_000);

test("host restored says what happened and clears reconnecting", async () => {
    const calls: StartCall[] = [];
    const { attached, session } = await startSession(async () => {}, calls, "Restored crow voyage");
    try {
        await session.waitForVisiblePane("Restored crow voyage");
        attached.notice({ type: "host_lost" });
        await session.waitForVisiblePane("reconnecting…");
        attached.notice({ type: "host_restored" });
        await session.waitForVisiblePaneWhere(
            (pane) => !pane.includes("reconnecting…"),
            "reconnecting cleared",
        );
        const pane = session.captureVisiblePane();
        expect(pane).toContain("Restored crow voyage");
        expect(countOccurrences(pane, "Vera's host stopped unexpectedly and a new one has started.")).toBe(1);
        expect(pane).toContain("You can keep using this conversation.");
        expect(pane).not.toContain("Could not reconnect");
        expect(pane).not.toContain("Lost the connection");
        expect(calls.length).toBe(1);
    } finally {
        await session.close();
    }
}, 15_000);

test("a planned stop followed by host loss does not start a host", async () => {
    const calls: StartCall[] = [];
    const { attached, session } = await startSession(async () => {}, calls, "Planned crow voyage");
    try {
        await session.waitForVisiblePane("Planned crow voyage");
        attached.notice({ type: "host_stop_wait_cleared", reason: "stopped" });
        attached.notice({ type: "host_lost" });
        await session.settle(300);
        expect(calls.length).toBe(0);
        attached.notice({ type: "host_restored" });
        await session.settle(300);
        expect(session.captureVisiblePane()).not.toContain("stopped unexpectedly");
    } finally {
        await session.close();
    }
}, 15_000);

test("two host_lost events in a row start one recovery", async () => {
    const calls: StartCall[] = [];
    const { attached, session } = await startSession(
        () => new Promise<void>(() => {}),
        calls,
        "Double crow voyage",
    );
    try {
        await session.waitForVisiblePane("Double crow voyage");
        attached.notice({ type: "host_lost" });
        attached.notice({ type: "host_lost" });
        await session.settle(300);
        expect(calls.length).toBe(1);
    } finally {
        await session.close();
    }
}, 15_000);

test("a fourth host loss within a minute does not start a host", async () => {
    const calls: StartCall[] = [];
    const { attached, session } = await startSession(async () => {}, calls, "Budget crow voyage");
    try {
        await session.waitForVisiblePane("Budget crow voyage");
        for (let loss = 0; loss < 4; loss += 1) {
            attached.notice({ type: "host_lost" });
            await session.settle(100);
            attached.notice({ type: "host_restored" });
            await session.settle(100);
        }
        expect(calls.length).toBe(3);
    } finally {
        await session.close();
    }
}, 15_000);

test("a failed recovery adds no row and keeps reconnecting showing", async () => {
    const calls: StartCall[] = [];
    const { attached, session } = await startSession(
        async () => { throw new Error("no host answered"); },
        calls,
        "Failed crow voyage",
    );
    try {
        await session.waitForVisiblePane("Failed crow voyage");
        attached.notice({ type: "host_lost" });
        await session.waitForVisiblePane("reconnecting…");
        await session.settle(300);
        const pane = session.captureVisiblePane();
        expect(pane).toContain("reconnecting…");
        expect(pane).not.toContain("Could not reconnect");
        expect(calls.length).toBe(1);
    } finally {
        await session.close();
    }
}, 15_000);

interface ScriptedClient {
    readonly client: TuiAgentClient;
    readonly sent: ClientCommand[];
    push(update: AgentUpdate): void;
    notice(event: HostStopWaitEvent): void;
    drop(): void;
}

function scriptedClient(label: string): ScriptedClient {
    const updates = new AsyncQueue<AgentUpdate>();
    updates.push({ type: "history", entries: [{ kind: "assistant", text: label }], seq: 0 });
    const sent: ClientCommand[] = [];
    const listeners = new Set<(event: HostStopWaitEvent) => void>();
    const client: TuiAgentClient = {
        agentId: "crow-session",
        async send(command) { sent.push(command); },
        receive: (signal) => updates.receive(signal),
        onStopWait(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        async detach() {},
        close() {},
    };
    return {
        client,
        sent,
        push: (update) => updates.push(update),
        notice: (event) => { for (const listener of listeners) listener(event); },
        drop: () => updates.fail(new HostConnectionClosedError(false)),
    };
}

async function startScripted(
    attached: ScriptedClient,
    extra: Record<string, unknown>,
) {
    return startTuiTestSession({
        home: mkdtempSync(join(tmpdir(), "vera-host-loss-")),
        dependencies: () => ({
            client: attached.client,
            clientBuildId: "same-build",
            installedBuildId: () => "same-build",
            ...extra,
        }),
    });
}

function countOccurrences(text: string, needle: string): number {
    return text.split(needle).length - 1;
}

test("a pending approval stays visible and answerable while the host is lost", async () => {
    const attached = scriptedClient("Approval crow voyage");
    const calls: StartCall[] = [];
    const session = await startScripted(attached, {
        startMissingHost: async (agentId: string, options: unknown) => {
            calls.push({ agentId, options: options as Record<string, unknown> });
        },
    });
    try {
        await session.waitForVisiblePane("Approval crow voyage");
        attached.push({
            type: "ui_request", requestId: "approval", seq: 1,
            request: {
                type: "tool_approval",
                toolCall: { id: "call", name: "bash", input: { command: "ls" } },
                reason: "Confirm the command",
                warning: "",
            },
        });
        await session.waitForVisiblePane("Confirm the command");
        attached.notice({ type: "host_lost" });
        const pane = await session.waitForVisiblePane("Allow once");
        await session.settle(200);
        expect(session.captureVisiblePane()).not.toContain("reconnecting…");
        expect(pane).toContain("Confirm the command");
        expect(calls.length).toBe(1);
        await waitForAnswerKeys(session);
        session.sendKey("1");
        await session.settle(300);
        expect(attached.sent.some((command) =>
            command.type === "ui_response"
            && command.requestId === "approval"
            && JSON.stringify(command.response) === JSON.stringify({ type: "tool_approval", decision: "allow_once" })
        )).toBe(true);
    } finally {
        await session.close();
    }
}, 15_000);

test("a working turn keeps counting through host loss and returns to working after restore", async () => {
    const attached = scriptedClient("Working crow voyage");
    const calls: StartCall[] = [];
    const session = await startScripted(attached, {
        startMissingHost: async (agentId: string, options: unknown) => {
            calls.push({ agentId, options: options as Record<string, unknown> });
        },
    });
    try {
        await session.waitForVisiblePane("Working crow voyage");
        attached.push({ type: "status", state: "working", seq: 1 });
        await session.settle(200);
        attached.notice({ type: "host_lost" });
        const first = await session.waitForVisiblePane("reconnecting… ·");
        await session.settle(1500);
        const later = session.captureVisiblePane();
        expect(later).toContain("reconnecting… ·");
        expect(later).not.toBe(first);
        expect(countOccurrences(later, "Lost the connection")).toBe(0);
        attached.notice({ type: "host_restored" });
        await session.waitForVisiblePaneWhere(
            (pane) => !pane.includes("reconnecting…"),
            "reconnecting cleared",
        );
        const restored = session.captureVisiblePane();
        expect(restored).toContain("· ");
        expect(restored).not.toContain("reconnecting…");
        expect(countOccurrences(restored, "Lost the connection")).toBe(0);
        expect(calls.length).toBe(1);
    } finally {
        await session.close();
    }
}, 20_000);

test("a connection that drops after the budget is spent shows disconnected once", async () => {
    const attached = scriptedClient("Budget drop crow voyage");
    const calls: StartCall[] = [];
    const session = await startScripted(attached, {
        reconnectSession: async () => attached.client,
        startMissingHost: async (agentId: string, options: unknown) => {
            calls.push({ agentId, options: options as Record<string, unknown> });
        },
    });
    try {
        await session.waitForVisiblePane("Budget drop crow voyage");
        for (let loss = 0; loss < 3; loss += 1) {
            attached.notice({ type: "host_lost" });
            await session.settle(100);
            attached.notice({ type: "host_restored" });
            await session.settle(100);
        }
        attached.notice({ type: "host_lost" });
        await session.settle(100);
        attached.drop();
        const pane = await session.waitForVisiblePane("disconnected");
        await session.settle(300);
        const settled = session.captureVisiblePane();
        expect(pane).not.toContain("reconnecting…");
        expect(settled).toContain("disconnected");
        expect(settled).not.toContain("reconnecting…");
        expect(countOccurrences(settled, "Lost the connection to the host")).toBe(1);
        expect(calls.length).toBe(3);
    } finally {
        await session.close();
    }
}, 20_000);

test("manual Reconnect host during host loss does not replace the host or end the running tool", async () => {
    const attached = scriptedClient("Manual crow voyage");
    const calls: StartCall[] = [];
    const manual: unknown[] = [];
    const session = await startScripted(attached, {
        startMissingHost: async (agentId: string, options: unknown) => {
            calls.push({ agentId, options: options as Record<string, unknown> });
            return new Promise<void>(() => {});
        },
        reconnectSession: async (_agentId: string, options: unknown) => {
            manual.push(options);
            return new Promise<TuiAgentClient>(() => {});
        },
    });
    try {
        await session.waitForVisiblePane("Manual crow voyage");
        attached.push({ type: "user_prompt", content: "Watch the nest", seq: 1 });
        attached.push({ type: "tool_started", tool: "bash", args: { command: "sleep 60" }, seq: 2 });
        await session.waitForVisiblePane("running bash");
        attached.notice({ type: "host_lost" });
        await session.waitForVisiblePane("reconnecting…");
        session.sendKey("C-p");
        await session.waitForVisiblePane("Commands");
        session.sendText("reconnect host");
        await session.waitForVisiblePane("Reconnect host");
        session.sendKey("Enter");
        await session.settle(300);
        expect(manual.length).toBe(1);
        expect(manual[0]).not.toHaveProperty("replaceExisting");
        expect(session.captureVisiblePane()).toContain("Working (");
        attached.push({
            type: "ui_request", requestId: "question", seq: 3,
            request: {
                type: "user_question",
                question: "Keep the draft?",
                allowCustom: false,
                allowNotes: false,
                choices: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
            },
        });
        await session.waitForVisiblePane("Keep the draft?");
        await session.settle(200);
        expect(session.captureVisiblePane()).toContain("Keep the draft?");
        expect(calls.length).toBe(1);
    } finally {
        await session.close();
    }
}, 20_000);

test("automatic recovery shows what the startup check repaired without the lost host", async () => {
    const attached = scriptedClient("Repair crow voyage");
    const session = await startScripted(attached, {
        startMissingHost: async (_agentId: string, options: StartOptions) => {
            options.boot.onCheck({ label: "Host lock", status: "failed", detail: "names a process that has exited" });
            options.boot.onCheck({ label: "Sandbox directory", status: "fixed", detail: "recreated the sandbox directory" });
        },
    });
    try {
        await session.waitForVisiblePane("Repair crow voyage");
        attached.notice({ type: "host_lost" });
        const pane = await session.waitForVisiblePane("[fixed]");
        expect(pane).toContain("Sandbox directory");
        expect(pane).toContain("recreated the sandbox directory");
        expect(pane).not.toContain("Host lock");
    } finally {
        await session.close();
    }
}, 15_000);

test("automatic recovery shows a start that fell back to a single process", async () => {
    const attached = scriptedClient("Fallback crow voyage");
    const session = await startScripted(attached, {
        startMissingHost: async (_agentId: string, options: StartOptions) => {
            options.boot.onCheck({ label: "Host start", status: "failed", detail: "did not answer" });
            options.boot.onCheck({ label: "Host start, single process", status: "ok", detail: "PID 4242" });
        },
    });
    try {
        await session.waitForVisiblePane("Fallback crow voyage");
        attached.notice({ type: "host_lost" });
        const pane = await session.waitForVisiblePane("Host start, single process");
        expect(pane).toContain("[fail]  Host start: did not answer");
    } finally {
        await session.close();
    }
}, 15_000);

test("automatic recovery hides the checks that only describe the lost host", async () => {
    const attached = scriptedClient("Quiet crow voyage");
    const session = await startScripted(attached, {
        startMissingHost: async (_agentId: string, options: StartOptions) => {
            options.boot.onCheck({ label: "Quiet check", status: "ok" });
            options.boot.onCheck({ label: "Host lock", status: "failed", detail: "names a process that has exited" });
            options.boot.onCheck({ label: "Leftover processes", status: "failed", detail: "1 Vera process" });
        },
    });
    try {
        await session.waitForVisiblePane("Quiet crow voyage");
        attached.notice({ type: "host_lost" });
        await session.waitForVisiblePane("reconnecting…");
        await session.settle(300);
        attached.notice({ type: "host_restored" });
        await session.waitForVisiblePaneWhere(
            (pane) => !pane.includes("reconnecting…"),
            "reconnecting cleared",
        );
        const pane = session.captureVisiblePane();
        expect(pane).not.toContain("Quiet check");
        expect(pane).not.toContain("[ok]");
        expect(pane).not.toContain("[fail]");
        expect(pane).toContain("Vera's host stopped unexpectedly");
    } finally {
        await session.close();
    }
}, 15_000);
