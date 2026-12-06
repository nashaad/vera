import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { overviewFromStore } from "../../src/host/history-page.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("a rewound source is absent from the resident agent's overview", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-overview-agent-"));
    try {
        const store = await SessionStore.create(join(directory, "session.jsonl"), {
            sessionId: "overview-agent",
            cwd: directory,
        });
        const sha256 = "e".repeat(64);
        const attachmentId = `${sha256}.png`;
        await store.appendAttachment({ id: attachmentId, name: "gone.png", mediaType: "image/png", bytes: 10, width: 1, height: 1, sha256 });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "start" }] });
        const image = await store.appendMessage({
            role: "user",
            content: [{ type: "text", text: "look" }, { type: "image_attachment", attachmentId }],
        });
        const agent = new ResidentAgent("agent-1", directory, {
            overviewSource: (request) => overviewFromStore(store, request),
        });
        try {
            const before = await agent.sessionOverview({ sourceOffset: 0, sourceLimit: 8, editLimit: 10 });
            expect(before?.sources.map((source) => source.name)).toEqual(["gone.png"]);
            expect(before?.sourceTotal).toBe(1);
            await store.rewindBefore(image.id);
            const after = await agent.sessionOverview({ sourceOffset: 0, sourceLimit: 8, editLimit: 10 });
            expect(after?.sources).toEqual([]);
            expect(after?.sourceTotal).toBe(0);
        } finally {
            agent.close();
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
