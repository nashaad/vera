import { expect, test } from "bun:test";
import type { TuiAgentClient } from "../../clients/tui/agent-client.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import {
    blockQueueRecallDeparture,
    flushDeferredQueueRecall,
    markPendingQueueRecallsUnknown,
    recallNewestQueuedPrompt,
    settleQueueRecall,
} from "../../clients/tui/main/queue-recall.ts";
import type { ClientCommand } from "../../src/engine/protocol.ts";

test("a deferred withdrawal does not block another conversation", () => {
    const sent: ClientCommand[] = [];
    const source = {
        send: async (command: ClientCommand) => { sent.push(command); },
        supportsHostCapability: () => true,
        sendIfCapable: async (command: ClientCommand) => { sent.push(command); return true; },
    } as unknown as TuiAgentClient;
    const other = { send: async (command: ClientCommand) => { sent.push(command); }, supportsHostCapability: () => true } as unknown as TuiAgentClient;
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
    expect(recallNewestQueuedPrompt(rt)).toBe(true);
    flushDeferredQueueRecall(rt, other);
    expect(recallNewestQueuedPrompt(rt)).toBe(false);
    expect(sent).toHaveLength(2);
});

test("departure is unchanged when no recall exists", () => {
    expect(blockQueueRecallDeparture({} as TuiRuntime)).toBe(false);
});

test("an unknown withdrawal no longer blocks departure", () => {
    const sent: ClientCommand[] = [];
    const client = {
        send: async (command: ClientCommand) => { sent.push(command); },
        supportsHostCapability: () => true,
        sendIfCapable: async (command: ClientCommand) => { sent.push(command); return true; },
    } as unknown as TuiAgentClient;
    const rt = {
        client,
        composer: { plainText: "", cursorOffset: 0, focused: false, blur() {}, focus() {}, setComposerText() {}, insertComposerText() {}, attachImageChip() {} },
        pendingImages: [],
        sidebar: { isFocused: () => false },
        state: { queuedPrompts: [{ state: "held" }] },
        experimentalTuiHost: { hasModal: () => false },
    } as unknown as TuiRuntime;
    expect(recallNewestQueuedPrompt(rt)).toBe(true);
    markPendingQueueRecallsUnknown(rt);
    expect(blockQueueRecallDeparture(rt)).toBe(false);
});

test("a correlated refusal after host loss settles the unknown request", () => {
    const sent: ClientCommand[] = [];
    const client = {
        send: async (command: ClientCommand) => { sent.push(command); },
        supportsHostCapability: () => true,
        sendIfCapable: async (command: ClientCommand) => { sent.push(command); return true; },
    } as unknown as TuiAgentClient;
    const rt = {
        client,
        composer: { plainText: "", cursorOffset: 0, focused: false, blur() {}, focus() {}, setComposerText() {}, insertComposerText() {}, attachImageChip() {} },
        pendingImages: [],
        sidebar: { isFocused: () => false },
        state: { queuedPrompts: [{ state: "held" }] },
        experimentalTuiHost: { hasModal: () => false },
    } as unknown as TuiRuntime;
    expect(recallNewestQueuedPrompt(rt)).toBe(true);
    const request = sent[0];
    if (request?.type !== "withdraw_queued_prompt") throw new Error("withdrawal not sent");
    markPendingQueueRecallsUnknown(rt);
    settleQueueRecall(rt, {
        type: "notice",
        key: "queue_withdraw_failed",
        count: 1,
        requestId: request.requestId,
        seq: 2,
    }, client);
    expect(blockQueueRecallDeparture(rt)).toBe(false);
    expect(recallNewestQueuedPrompt(rt)).toBe(true);
    expect(sent).toHaveLength(2);
});

test("a recall sends through the attachment that will receive it", async () => {
    let direct = 0;
    let atomic = 0;
    const client = {
        send: async () => { direct += 1; },
        supportsHostCapability: () => true,
        sendIfCapable: async () => { atomic += 1; return true; },
    } as unknown as TuiAgentClient;
    const rt = {
        client,
        composer: { plainText: "", cursorOffset: 0, focused: false, blur() {}, focus() {}, setComposerText() {}, insertComposerText() {}, attachImageChip() {} },
        pendingImages: [],
        sidebar: { isFocused: () => false },
        state: { queuedPrompts: [{ state: "held" }] },
        experimentalTuiHost: { hasModal: () => false },
    } as unknown as TuiRuntime;
    expect(recallNewestQueuedPrompt(rt)).toBe(true);
    await Bun.sleep(0);
    expect(atomic).toBe(1);
    expect(direct).toBe(0);
});
