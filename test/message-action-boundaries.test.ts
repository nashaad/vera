import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { messageBoundaryId } from "../clients/ui/src/session/message-action-rules.ts";
import { entriesToBlocks } from "../clients/ui/src/session/transcript.ts";
import { parseSessionLine } from "../clients/ui/src/session/wire.ts";
import { createProtocolEncoder, type TimelineReplyUpdate } from "../src/engine/protocol.ts";
import { TimelineController } from "../src/engine/timeline-control.ts";
import { SessionStore } from "../src/store/session-store.ts";

test("stored first, middle and last prompt boundaries rewind and reopen exactly", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-message-boundaries-"));
    try {
        for (let selected = 0; selected < 3; selected += 1) {
            const path = join(directory, `session-${selected}.jsonl`);
            const store = await SessionStore.create(path, { sessionId: `session-${selected}`, cwd: directory });
            const ids: string[] = [];
            for (const text of ["first crow", "middle crow", "last crow"]) {
                const entry = await store.appendMessage({ role: "user", content: [{ type: "text", text }] });
                ids.push(entry.id);
            }
            const state = { store, messages: [...store.messages()] };
            const replies: TimelineReplyUpdate[] = [];
            const controller = new TimelineController({
                state,
                protocol: createProtocolEncoder({ send() {} }),
                isBlocked: () => false,
                sendReply(_owner, reply) { replies.push(reply); },
            });
            const history = parseSessionLine(JSON.stringify({ type: "history", entries: ids.map((id, index) => ({ kind: "user", id: `${id}#0`, text: ["first crow", "middle crow", "last crow"][index] })) }));
            if (history?.type !== "history") throw new Error("History did not parse");
            const block = entriesToBlocks(history.entries)[selected];
            if (block?.kind !== "user") throw new Error("Prompt missing from history");
            const boundaryId = messageBoundaryId(block.entryId);
            if (boundaryId === undefined) throw new Error("Prompt boundary missing");
            const selectedId = ids[selected];
            if (selectedId === undefined) throw new Error("Selected prompt ID missing");
            expect(boundaryId).toBe(selectedId);
            await controller.handle("desktop", { type: "preview_timeline_action", requestId: "preview", boundaryId, action: "rewind_conversation" });
            const preview = replies.shift();
            if (preview?.type !== "timeline_action_preview") throw new Error(`Preview failed: ${JSON.stringify(preview)}`);
            expect(preview.plan.keptMessageCount).toBe(selected);
            expect(preview.plan.setAsideMessageCount).toBe(3 - selected);
            await controller.handle("desktop", { type: "apply_timeline_action", requestId: "apply", planId: preview.plan.planId });
            expect(replies.shift()?.type).toBe("timeline_action_applied");
            const reopened = await SessionStore.open(path);
            expect([...reopened.messages()].map((message) => message.content)).toEqual(
                ["first crow", "middle crow", "last crow"].slice(0, selected).map((text) => [{ type: "text", text }]),
            );
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
