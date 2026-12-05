import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadRecentModels } from "../../clients/ui/src/models/recent.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry/support.ts";
import { pageSessionListing } from "../../src/host/session-listing.ts";
import type { ModelMessage } from "../../src/model/types.ts";
import { readSessionFacts } from "../../src/store/session-facts.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("recent models use model facts from one page of stored sessions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-recent-models-"));
    try {
        const agents: RegisteredAgentSummary[] = [];
        for (let index = 0; index < 12; index += 1) {
            const store = await SessionStore.create(join(dir, `session-${index}.jsonl`), {
                sessionId: `session-${index}`, cwd: "/work/vera",
            });
            await store.appendMessage({
                role: "assistant", content: [{ type: "text", text: "done" }],
                source: { provider: "stored", api: "scripted", model: `model-${index}` },
                usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 2 },
                durationMs: 1, stopReason: "stop",
            } as ModelMessage);
            agents.push({
                id: `session-${index}`, name: `Session ${index}`, workspace: "/work/vera",
                kind: "interactive", status: "idle", live: false,
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
                session_path: store.path,
            });
        }
        let filesRead = 0;
        const recent = await loadRecentModels(async (options) => {
            expect(options).toEqual({ limit: 10, order: "recent", include: ["model"] });
            const page = pageSessionListing(agents, { limit: 10, order: "recent" });
            return { agents: await Promise.all(page.agents.map(async (agent) => {
                filesRead += 1;
                return { facts: await readSessionFacts(agent.session_path, { include: ["model"] }) };
            })) };
        });
        expect(filesRead).toBe(10);
        expect(recent.map((choice) => choice.model)).toEqual([
            "model-11", "model-10", "model-9", "model-8", "model-7",
            "model-6", "model-5", "model-4", "model-3", "model-2",
        ]);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
