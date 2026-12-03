import { expect, test } from "bun:test";
import { isArcArgument, parseArcReply } from "../../clients/desktop/src/arc-ipc.ts";
import { parseArcRequest } from "../../src/host/arc-wire.ts";

test("recent task session reaches the desktop and host request parsers", () => {
    expect(isArcArgument({ name: "get_recent_task_session", params: { ref: "mbp-1" } })).toBe(true);
    expect(parseArcRequest({ type: "arc_get_recent_task_session", request_id: "1", ref: "mbp-1" })).toBeDefined();
});

test("desktop validates the enriched recent session result", () => {
    for (const result of [null, { source: "task", sessionId: "s", lastAt: "now", workspace: null },
        { source: "project", sessionId: "s", lastAt: "now", workspace: "/work" }] as const) {
        expect(parseArcReply("get_recent_task_session", { ok: true, result })).toEqual({ ok: true, result });
    }
    for (const result of [{}, { source: "other", sessionId: "s", lastAt: "now", workspace: null },
        { source: "task", sessionId: "s", lastAt: "now" },
        { source: "task", sessionId: "s", lastAt: "now", workspace: 1 },
        { source: "task", sessionId: null, lastAt: "now", workspace: null },
        { source: "task", sessionId: "s", lastAt: null, workspace: null }]) {
        expect(parseArcReply("get_recent_task_session", { ok: true, result })).toMatchObject({ ok: false, code: "transport" });
    }
});
