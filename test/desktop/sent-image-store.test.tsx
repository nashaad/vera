import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";

import { IMAGE_ATTACHMENT_LIMITS } from "../../src/attachments/image.ts";
import { ImageAttachmentService, sessionAttachmentName } from "../../src/attachments/service.ts";
import { EngineEventBus } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { createProtocolEncoder, projectTranscript } from "../../src/engine/protocol.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { emptyUsage, type ModelAdapter, type ModelRequest } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { SentImageCards } from "../../clients/ui/src/session/SentImageCards.tsx";
import { foldLive } from "../../clients/ui/src/session/live.ts";
import { entriesToBlocks } from "../../clients/ui/src/session/transcript.ts";
import { parseSessionLine } from "../../clients/ui/src/session/wire.ts";

test("@core image-only prompt reaches the model and survives a real store reopen", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-sent-image-"));
    const runtime = new ToolRuntime(root);
    try {
        const path = join(root, "session.jsonl");
        const store = await SessionStore.create(path, { sessionId: "image-only", cwd: root });
        const service = new ImageAttachmentService(store, IMAGE_ATTACHMENT_LIMITS);
        const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } }).png().toBuffer();
        const image = await service.attach(bytes, "crow.png");
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        const updates: unknown[] = [];
        events.subscribe(createProtocolEncoder({ send: (update) => updates.push(update) }, sessionAttachmentName(store)));
        const state: RunTurnState = {
            messages: [], store, events, toolRuntime: runtime,
            inbound: new InboundCommandRouter(channel.engine, events), hooks: new ToolHooks(),
            approvalMode: "auto", readImageContent: (id) => service.readContent(id),
        };
        let request: ModelRequest | undefined;
        const faux = new FauxAdapter([{
            role: "assistant", content: [{ type: "text", text: "Seen" }], stopReason: "stop",
            source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(),
        }]);
        const adapter: ModelAdapter = { stream: (next) => { request = next; return faux.stream(next); } };
        channel.client.send({ type: "prompt", content: "", attachmentIds: [image.id] });
        await runTurn(adapter, "test", state);
        expect(request?.messages[0]).toMatchObject({ role: "user", content: [{ type: "text", text: "" }, { type: "image", mediaType: "image/png" }] });

        const liveWire = updates.find((update) => (update as { type?: string }).type === "user_prompt");
        const live = parseSessionLine(JSON.stringify(liveWire));
        if (live?.type !== "user_prompt") throw new Error("missing live prompt");
        const liveBlock = foldLive([], live)[0];
        const reopened = await SessionStore.open(path);
        const entries = projectTranscript(reopened.messages(), sessionAttachmentName(reopened));
        const history = parseSessionLine(JSON.stringify({ type: "history", entries }));
        if (history?.type !== "history") throw new Error("missing reopened history");
        const storedBlock = entriesToBlocks(history.entries)[0];
        const expected = [{ id: image.id, name: "crow.png" }];
        expect(liveBlock?.kind === "user" && liveBlock.attachments).toEqual(expected);
        expect(storedBlock?.kind === "user" && storedBlock.attachments).toEqual(expected);
        if (storedBlock?.kind !== "user") throw new Error("missing stored prompt");
        expect(renderToStaticMarkup(createElement(SentImageCards, { attachments: storedBlock.attachments ?? [] }))).toContain(">Image 1</span>");
    } finally {
        await runtime.close();
        await rm(root, { recursive: true, force: true });
    }
});
