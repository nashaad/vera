import { describe, expect, test } from "bun:test";
import { readyAttachments } from "../../clients/ui/src/composer/images.ts";
import { sendPrompt } from "../../clients/ui/src/composer/requests.ts";
import { enterAction } from "../../clients/ui/src/composer/rules.ts";

describe("images-only composer", () => {
    test("Enter sends content and releases or aborts an empty running composer", () => {
        expect(enterAction({ shift: false, composing: false, empty: false, running: true, queued: true })).toBe("send");
        expect(enterAction({ shift: false, composing: false, empty: true, running: true, queued: true })).toBe("release-all");
        expect(enterAction({ shift: false, composing: false, empty: true, running: true, queued: false })).toBe("abort");
    });

    test("waits for images and sends their ids with empty text", () => {
        const images = [{ requestId: "image-1", number: 1, name: "crow.png" }];
        expect(readyAttachments(images, [])).toEqual({ kind: "waiting" });
        expect(readyAttachments(images, [{ requestId: "image-1", outcome: "rejected", error: "failed" }])).toEqual({ kind: "waiting" });
        const ready = readyAttachments(images, [{ requestId: "image-1", outcome: "attached", attachmentId: "attachment-1" }]);
        expect(ready.kind).toBe("ready");
        if (ready.kind !== "ready") throw new Error("image was not ready");
        const lines: string[] = [];
        sendPrompt((line) => lines.push(line), "", ready.attachmentIds);
        expect(JSON.parse(lines[0]!)).toMatchObject({ type: "prompt", content: "", attachmentIds: ["attachment-1"] });
    });
});
