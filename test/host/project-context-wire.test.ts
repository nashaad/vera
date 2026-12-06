import { expect, test } from "bun:test";

import { serveSessionEndpoint } from "../../src/host/pool/remote-endpoint.ts";
import type { SessionEndpoint } from "../../src/host/pool/session-endpoint.ts";

test("@core project context wire requests carry only a validated project block", async () => {
    const calls: unknown[] = [];
    const endpoint = {
        branchSyncDelta: async (id: string, cursor: string | null, request: unknown) => {
            calls.push([id, cursor, request]);
            return { status: "unchanged" };
        },
        applyBranchSync: async (id: string, delta: unknown, request: unknown) => {
            calls.push([id, delta, request]);
            return { status: "unchanged", turns: 0 };
        },
    } as unknown as SessionEndpoint;
    const signal = AbortSignal.timeout(1_000);
    const request = {
        project: { title: "Thread", firstSight: true, afterTimestamp: "2026-01-01T00:00:00.000Z" },
    };
    await serveSessionEndpoint(endpoint, "branchSyncDelta", ["thread", null, request], signal);
    expect(calls[0]).toEqual(["thread", null, request]);

    const delta = {
        status: "ready", cursor: null, nextCursor: "next", turns: 0, messages: [], attachments: [],
        project: { title: "Thread" },
    };
    await serveSessionEndpoint(endpoint, "applyBranchSync", ["coordinator", delta, { project: { title: "Thread" } }], signal);
    expect(calls[1]).toEqual(["coordinator", delta, { project: { title: "Thread" } }]);

    await expect(serveSessionEndpoint(
        endpoint, "branchSyncDelta", ["thread", null, { project: { title: "Thread", firstSight: false } }], signal,
    )).rejects.toThrow("Invalid project context request");
    await expect(serveSessionEndpoint(
        endpoint, "branchSyncDelta", ["thread", null, { project: { title: "Thread", afterTimestamp: 5 } }], signal,
    )).rejects.toThrow("Invalid project context request");
    await expect(serveSessionEndpoint(
        endpoint, "branchSyncDelta", ["thread", null, { project: "Thread" }], signal,
    )).rejects.toThrow("Invalid project context request");
});
