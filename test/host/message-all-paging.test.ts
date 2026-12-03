import { expect, test } from "bun:test";

import { messageAllHint } from "../../clients/ui/src/session/messageAll.ts";
import { listMessageAllRecipients, sendMessageAllToOpen } from "../../clients/ui/src/session/messageAllList.ts";
import type { MessageSessionsOrigin } from "../../clients/ui/src/protocol/message-sessions.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry/support.ts";
import { messageSessions } from "../../src/host/message-sessions.ts";
import { pageSessionListing } from "../../src/host/session-listing.ts";

test("@core message all counts and sends to open conversations beyond the first session page", async () => {
    const makeAgent = (id: string, live: boolean): RegisteredAgentSummary => ({
        id, name: id, workspace: "/workspace", session_path: `/sessions/${id}.jsonl`,
        kind: "interactive", status: "idle", live,
        updated_at: live ? "2026-11-01T00:00:00Z" : "2026-11-29T00:00:00Z",
    });
    const agents = [
        ...Array.from({ length: 55 }, (_, index) => makeAgent(`parked-${index}`, false)),
        ...Array.from({ length: 51 }, (_, index) => makeAgent(`open-${String(index).padStart(2, "0")}`, true)),
        { ...makeAgent("archived", true), archived: true },
        { ...makeAgent("child", true), parent_id: "open-00" },
    ];
    expect(pageSessionListing(agents, { limit: 50, order: "recent" }).agents.some((agent) => agent.id === "open-50")).toBe(false);
    const requests: unknown[] = [];
    const listAgents = async (options = {}) => {
        requests.push(options);
        return pageSessionListing(agents, options);
    };
    const counted = await listMessageAllRecipients(listAgents);
    expect(counted).toHaveLength(51);
    expect(counted.some((item) => item.id === "open-50")).toBe(true);
    expect(messageAllHint(counted.length)).toBe("Message all: 51 sessions.");
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual({ limit: 50, order: "id", live: true });
    expect(requests[1]).toMatchObject({ limit: 50, order: "id", live: true });
    agents.push(makeAgent("opened-after-count", true));
    const delivered: string[] = [];
    const bridge = { messageSessions: async (ids: readonly string[], text: string, origin: MessageSessionsOrigin) => {
        const results = await messageSessions({ type: "message_sessions", request_id: "test", session_ids: ids, text, origin },
            agents, async (_key, entry) => {
                if (typeof entry.address !== "string") throw new Error("Delivery has no address");
                delivered.push(entry.address);
            });
        return { ok: true as const, results };
    } };
    expect(await sendMessageAllToOpen(listAgents, bridge, "Crow's map", { type: "work" })).toEqual({ sent: 52, failures: [] });
    expect(delivered).toHaveLength(52);
    expect(delivered).toContain("open-50");
    expect(delivered).toContain("opened-after-count");
    expect(requests).toHaveLength(4);
});
