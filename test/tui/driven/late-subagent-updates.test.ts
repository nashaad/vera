import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TuiAgentClient } from "../../../clients/tui/main.ts";
import { AsyncQueue } from "../../../src/engine/async-queue.ts";
import type { AgentUpdate } from "../../../src/engine/protocol.ts";
import { startTuiTestSession } from "../../support/tui-harness.ts";

async function openConversation() {
    const updates = new AsyncQueue<AgentUpdate>();
    let seq = 1;
    updates.push({
        type: "history",
        entries: Array.from({ length: 80 }, (_, index) => ({
            kind: "user" as const,
            text: `Crow's ledger row ${index}`,
        })),
        seq,
    });
    const client: TuiAgentClient = {
        agentId: "crow-parent",
        workspace: "/work/crow",
        async send() {},
        receive: (signal) => updates.receive(signal),
        async detach() {},
        close() {},
    };
    const home = mkdtempSync(join(tmpdir(), "tui-latenote-"));
    const session = await startTuiTestSession({
        home,
        width: 90,
        height: 24,
        dependencies: () => ({ client, listAgents: async () => [] }),
    });
    const push = (update: AgentUpdate) => updates.push({ ...update, seq: ++seq } as AgentUpdate);
    await session.waitForVisiblePane("Crow's ledger row 79");
    push({ type: "user_prompt", content: "Verify the crow's treasure map", seq: 1 });
    push({
        type: "assistant_delta",
        text: "The crow checked the bearings.\n\nThe treasure map is verified.\n\nThe crew can set sail.",
        seq: 1,
    });
    push({ type: "turn_finished", seq: 1 });
    await session.waitForVisiblePane("The crew can set sail.");
    await session.settle(80);
    return {
        session,
        push,
        async close() {
            await session.close();
            rmSync(home, { recursive: true, force: true });
        },
    };
}

function attention(id: string, content: string): AgentUpdate {
    return {
        type: "task_notification",
        deliveryId: id,
        sourceAgentId: "crow-scout",
        kind: "attention",
        content,
        seq: 1,
    };
}

function completion(id: string, content: string): AgentUpdate {
    return {
        type: "task_notification",
        deliveryId: id,
        sourceAgentId: "crow-scout",
        kind: "completion",
        content,
        seq: 1,
    };
}

test("@core late subagent updates hold the reply until Ctrl+End and resume following", async () => {
    const run = await openConversation();
    const { session, push } = run;
    try {
        const before = session.captureVisiblePane();
        const replyRow = before.split("\n").findIndex((line) => line.includes("The treasure map is verified."));
        expect(replyRow).toBeGreaterThanOrEqual(0);
        push(attention("scout-attention", Array.from(
            { length: 20 }, (_, index) => `Crow's late clue ${index}`,
        ).join("\n\n")));
        const first = await session.waitForVisiblePane("1 subagent update · Ctrl+End to view · 1 needs attention");
        expect(first.split("\n").findIndex((line) => line.includes("The treasure map is verified."))).toBe(replyRow);
        expect(first).toContain("The crew can set sail.");
        expect(first).not.toContain("Crow's late clue 19");

        push({ type: "status", state: "working", seq: 1 });
        push({ type: "assistant_delta", text: "The crow's follow-up has arrived.", seq: 1 });
        push(completion("scout-completion", "The crow's final chart is aboard."));
        const held = await session.waitForVisiblePane("2 subagent updates · Ctrl+End to view · 1 needs attention");
        expect(held).toContain("The treasure map is verified.");
        expect(held).toContain("The crew can set sail.");
        expect(held).not.toContain("The crow's final chart is aboard.");

        session.sendKeyWithModifiers("end", { ctrl: true });
        const end = await session.waitForVisiblePane("The crow's final chart is aboard.");
        expect(end).not.toContain("subagent updates · Ctrl+End to view");
        for (let index = 0; index < 10; index += 1) {
            session.sendKey("C-u");
            await session.settle(10);
            if (session.captureVisiblePane().includes("Subagent update after the reply, may be out of date")) break;
        }
        expect(session.captureVisiblePane()).toContain("Subagent update after the reply, may be out of date");
        session.sendKeyWithModifiers("end", { ctrl: true });
        push({
            type: "assistant_delta",
            text: `\n\n${Array.from({ length: 12 }, (_, index) => `Crow's sailing log ${index}`).join("\n\n")}\n\nThe crow is following the stars.`,
            seq: 1,
        });
        await session.waitForVisiblePane("The crow is following the stars.");
    } finally {
        await run.close();
    }
}, 60_000);

test("late subagent updates leave an earlier reading position untouched", async () => {
    const run = await openConversation();
    const { session, push } = run;
    try {
        for (let index = 0; index < 5; index += 1) {
            session.sendKey("C-u");
            await session.settle(10);
        }
        const before = session.captureVisiblePane();
        const marker = before.match(/Crow's ledger row \d+/)?.[0];
        expect(marker).toBeDefined();
        const row = before.split("\n").findIndex((line) => line.includes(marker!));
        push(attention("scout-away", "The crow requests a fresh compass."));
        const held = await session.waitForVisiblePane("1 subagent update · Ctrl+End to view · 1 needs attention");
        expect(held.split("\n").findIndex((line) => line.includes(marker!))).toBe(row);
        for (let index = 0; index < 20; index += 1) {
            session.sendKey("C-d");
            await session.settle(10);
            if (session.captureVisiblePane().includes("The crow requests a fresh compass.")) break;
        }
        const bottom = await session.waitForVisiblePane("The crow requests a fresh compass.");
        expect(bottom).not.toContain("subagent update · Ctrl+End to view");
    } finally {
        await run.close();
    }
}, 60_000);

test("a remotely queued prompt resumes following held updates", async () => {
    const run = await openConversation();
    const { session, push } = run;
    try {
        push(completion("scout-remote", "The crow's chart is on deck."));
        await session.waitForVisiblePane("1 subagent update · Ctrl+End to view");
        push({
            type: "prompt_queue",
            queue: { prompts: [{ content: "Set sail, crow", state: "held" }], draining: false },
            seq: 1,
        });
        const resumed = await session.waitForVisiblePane("The crow's chart is on deck.");
        expect(resumed).not.toContain("subagent update · Ctrl+End to view");
    } finally {
        await run.close();
    }
}, 60_000);

test("sending a prompt reveals held subagent updates", async () => {
    const run = await openConversation();
    const { session, push } = run;
    try {
        push(completion("scout-prompt", "The crow's chart is on deck."));
        await session.waitForVisiblePane("1 subagent update · Ctrl+End to view");
        session.sendText("Set sail, crow");
        session.sendKey("Enter");
        const sent = await session.waitForVisiblePane("The crow's chart is on deck.");
        expect(sent).toContain("Set sail, crow");
        expect(sent).not.toContain("subagent update · Ctrl+End to view");
    } finally {
        await run.close();
    }
}, 60_000);
