import { expect, test } from "bun:test";
import { arcOperationNames as exportedNames } from "../../packages/arc/src/index.ts";
import { arcOperationNames } from "../../packages/arc/src/operation-names.ts";
import { parseClientCommand } from "../../src/engine/protocol.ts";
import { INVALID_ARC_ENVELOPE, parseAttachedClientMessage, parseHostRequest, parseHostRequestFrame } from "../../src/host/protocol.ts";

test("@core Arc uses host-only envelopes, not attached stdio commands", () => {
    for (const request of [
        { type: "arc_status", request_id: "status" },
        { type: "arc_list_tasks", request_id: "list", options: { limit: 50 } },
        { type: "arc_list_ready", request_id: "ready", options: { limit: 50, cursor: null } },
        { type: "arc_list_task_details", request_id: "details", options: { state: "finished", since: "2026-01-01T00:00:00.000Z", limit: 50 } },
        { type: "arc_create_task", request_id: "create", input: { title: "Crow" } },
        { type: "arc_update_project", request_id: "update", ref: "123", patch: { brief: "Sea" } },
        { type: "arc_record_session", request_id: "session", ref: "mbp-1", session_id: "session-1" },
        { type: "arc_status", request_id: "extra", params: {} },
        { type: "arc_create_task", request_id: "missing" },
        { type: "arc_update_task", request_id: "future", ref: "mbp-1", patch: {}, reason: "needed" },
        { type: "arc_update_task", request_id: "guard", ref: "mbp-1", patch: {}, options: { expectedPriority: 2 } },
        { type: "arc_add_dependency", request_id: "edge", ref: "mbp-1", dependency: "mbp-2" },
        { type: "arc_count_tasks", request_id: "invalid-group", options: "not an object", groupBy: "unknown" },
    ] as const) {
        const line = JSON.stringify(request);
        expect(parseHostRequest(line)).toEqual(request);
        expect(parseAttachedClientMessage(line)).toBeUndefined();
        expect(parseClientCommand(request)).toBeUndefined();
    }
    for (const request of [
        { type: "arc_status" },
        { type: "arc_status", request_id: "" },
        { type: "arc_status", request_id: "x".repeat(257) },
        { type: "arc_status", request_id: "bad\0id" },
        { type: "arc_future_operation", request_id: "unknown" },
    ]) {
        const line = JSON.stringify(request);
        expect(parseHostRequest(line)).toBeUndefined();
        expect(parseHostRequestFrame(line)).toBe(INVALID_ARC_ENVELOPE);
    }
    expect(parseHostRequestFrame("not JSON")).toBeUndefined();
    expect(parseHostRequestFrame('{"type":"not_a_request"}')).toBeUndefined();
});

test("@core every shared Arc operation has a host wire envelope", () => {
    expect(exportedNames).toBe(arcOperationNames);
    for (const name of arcOperationNames) {
        let params: Record<string, unknown>;
        if (name.startsWith("list_") || name === "status") params = {};
        else if (name.startsWith("create_")) params = { input: {} };
        else if (name.startsWith("update_")) params = { ref: "one-1", patch: {} };
        else if (name === "record_session") params = { ref: "one-1", session_id: "session" };
        else if (name === "import") params = { source_path: "/source.db" };
        else if (name === "set_place") params = { place: "one" };
        else if (name === "get_health") params = {};
        else if (name === "save_health_report") params = { report: {} };
        else if (name === "set_health_mark") params = { input: {} };
        else if (name === "clear_health_mark") params = { kind: "warning", key: "one" };
        else if (name === "ask_health") params = { evidence: "text" };
        else params = { ref: "one-1" };
        const request = { type: `arc_${name}` as const, request_id: name, ...params };
        expect(parseHostRequest(JSON.stringify(request))).toEqual(request);
    }
});
