import { expect, test } from "bun:test";
import type { TuiAgentClient } from "../../clients/tui/agent-client.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { blockQueueRecallDeparture, flushDeferredQueueRecall, recallNewestQueuedPrompt, settleQueueRecall } from "../../clients/tui/main/queue-recall.ts";
import type { ClientCommand } from "../../src/engine/protocol.ts";

test("a deferred withdrawal prevents another withdrawal from replacing it", () => {
    const sent: ClientCommand[] = [];
    const source = { send: async (command: ClientCommand) => { sent.push(command); } } as TuiAgentClient;
    const other = { send: async (command: ClientCommand) => { sent.push(command); } } as TuiAgentClient;
    let sidebarFocused = true;
    const rt = {
        client: other,
        sidebar: { isFocused: () => sidebarFocused },
        hostedSidebar: { pane: { client: source, state: { state: { queuedPrompts: [{ state: "held" }] } } } },
        state: { queuedPrompts: [{ state: "held" }] },
        experimentalTuiHost: { hasModal: () => false },
        pendingImages: [],
    } as unknown as TuiRuntime;
    expect(recallNewestQueuedPrompt(rt)).toBe(true);
    const request = sent[0];
    if (request?.type !== "withdraw_queued_prompt") throw new Error("withdrawal not sent");
    sidebarFocused = false;
    settleQueueRecall(rt, { type: "prompt_withdrawn", requestId: request.requestId, content: "pirate crow", attachmentIds: ["image-1"], seq: 1 }, source);
    expect(recallNewestQueuedPrompt(rt)).toBe(false);
    flushDeferredQueueRecall(rt, other);
    expect(recallNewestQueuedPrompt(rt)).toBe(false);
    expect(sent).toHaveLength(1);
});

test("departure is unchanged when no recall exists", () => {
    expect(blockQueueRecallDeparture({} as TuiRuntime)).toBe(false);
});
