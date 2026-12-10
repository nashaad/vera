/**
 * A session saved before the empty text block was dropped has to resend cleanly
 * on its next prompt with no edit to the stored file.
 */

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hydrateImageAttachments } from "../../src/attachments/service.ts";
import { buildModelRequest } from "../../src/engine/model-request.ts";
import type { ImageContent } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("@core a stored image-only turn is resent without its empty text block", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-stored-image-"));
    try {
        const path = join(root, "session.jsonl");
        const store = await SessionStore.create(path, {
            sessionId: "image-only",
            cwd: root,
        });
        const sha256 = "ab".repeat(32);
        await store.appendAttachment({
            id: `${sha256}.png`,
            name: "crow.png",
            mediaType: "image/png",
            bytes: 10,
            width: 1,
            height: 1,
            sha256,
        });
        await store.appendMessage({
            role: "user",
            content: [
                { type: "text", text: "" },
                { type: "image_attachment", attachmentId: `${sha256}.png` },
            ],
        });
        await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "" }],
        });

        const reopened = await SessionStore.open(path);
        const request = buildModelRequest({
            model: "test-model",
            maxTokens: 4096,
            messages: reopened.messages(),
            tools: [],
            workspace: root,
            date: new Date(2026, 7, 6),
            repoInstructions: { files: [], warnings: [] },
            signal: new AbortController().signal,
        });

        expect(request.messages).toEqual([{
            role: "user",
            content: [{ type: "image_attachment", attachmentId: `${sha256}.png` }],
        }]);
        expect(reopened.messages()).toHaveLength(2);

        const image: ImageContent = {
            type: "image",
            mediaType: "image/png",
            data: Uint8Array.from([1, 2, 3]),
        };
        const hydrated = await hydrateImageAttachments(
            request.messages,
            async () => image,
        );
        expect(hydrated).toEqual([{
            role: "user",
            content: [{ type: "image", mediaType: "image/png", data: Uint8Array.from([1, 2, 3]) }],
        }]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
