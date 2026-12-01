import { expect, test } from "bun:test";
import { RGBA, SyntaxStyle, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import type { AgentUpdate, TranscriptEntry } from "../../src/engine/protocol.ts";
import { createTuiEntryNode } from "../../clients/tui/main/sidebar-pane.ts";
import { updateTranscriptEntryNode } from "../../clients/tui/main/transcript-nodes.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { tuiGutterContent } from "../../clients/tui/gutter.ts";
import { applyAgentUpdate, createTuiState, TUI_TEXT } from "../../clients/tui/state.ts";

test("@core message all renders literal text and spacing in live and history", async () => {
    const setup = await createTestRenderer({ width: 72, height: 14 });
    const style = SyntaxStyle.fromStyles({});
    const facts = { type: "message_all", origin: "session", from: "Crow", session_id: "peer" } as const;
    const content = "  First line\n\n**literal**\n";
    const update = {
        type: "task_notification", deliveryId: "all", sourceAgentId: "peer", kind: "peer",
        content, facts, seq: 1,
    } as AgentUpdate;
    const live = applyAgentUpdate({ ...createTuiState(), sessionId: "self" }, update).entries[0]!;
    const stored = {
        kind: "delivery", id: "row", deliveryId: "all", sourceAgentId: "peer",
        deliveryKind: "peer", content, facts,
    } as TranscriptEntry;
    const replay = applyAgentUpdate({ ...createTuiState(), sessionId: "self" }, {
        type: "history", entries: [stored], seq: 1,
    }).entries[0]!;
    const runtime = {
        renderer: setup.renderer, markdownStyle: style,
        appearance: { activityIndent: 2 }, theme: { element: "#333333" },
    } as unknown as TuiRuntime;
    try {
        setup.renderer.root.add(new TextRenderable(setup.renderer, { id: "previous", content: "Previous", width: "100%" }));
        const node = createTuiEntryNode(runtime, "broadcast", live, 1, false);
        setup.renderer.root.add(node);
        setup.renderer.root.add(new TextRenderable(setup.renderer, { id: "next", content: "Next", width: "100%", marginTop: 1 }));
        const text = tuiGutterContent(node);
        expect(text).toBeInstanceOf(TextRenderable);
        if (!(text instanceof TextRenderable)) throw new Error("Expected plain text delivery");
        expect(text.plainText).toBe("From Crow, sent to all\n  First line\n\n**literal**\n");
        expect(text.chunks[0]?.fg?.equals(RGBA.fromHex(TUI_TEXT))).toBe(true);
        await setup.renderOnce();
        expect(setup.captureCharFrame().split("\n").slice(0, 9).map((line) => line.trimEnd())).toEqual([
            "Previous", "", "  From Crow, sent to all", "    First line", "", "  **literal**", "", "", "Next",
        ]);
        updateTranscriptEntryNode(runtime, node, replay);
        await setup.renderOnce();
        expect(text.plainText).toBe(live.text);
        expect(setup.captureCharFrame().split("\n").slice(0, 9).map((line) => line.trimEnd())).toEqual([
            "Previous", "", "  From Crow, sent to all", "    First line", "", "  **literal**", "", "", "Next",
        ]);
    } finally {
        setup.renderer.destroy();
        style.destroy();
    }
});

test("invalid and unknown delivery facts preserve live and replay deliveries", () => {
    for (const facts of [
        null, {}, { type: "other", origin: "work", from: "Work" },
        { type: "message_all", origin: "session", from: "Crow" },
        { type: "message_all", origin: "session", from: "Crow", session_id: "" },
        { type: "message_all", origin: "work", from: "Work", session_id: "peer" },
        { type: "message_all", origin: "new_chat", from: "" },
    ]) {
        const common = { deliveryId: "all", sourceAgentId: "peer", content: "map", facts };
        const live = applyAgentUpdate(createTuiState(), {
            type: "task_notification", kind: "peer", seq: 1, ...common,
        } as AgentUpdate).entries[0];
        const replay = applyAgentUpdate(createTuiState(), {
            type: "history", seq: 1, entries: [{ kind: "delivery", deliveryKind: "peer", ...common } as TranscriptEntry],
        }).entries[0];
        expect(live).toEqual(replay);
        expect(live).toMatchObject({ kind: "notification", text: "Message from peer", delivery: { id: "all", late: false } });
        expect(live?.kind !== "diff" && live?.delivery?.messageAll).toBeUndefined();
    }
});
