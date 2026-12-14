import { expect, test } from "bun:test";

import { parseAgentUpdate } from "../../src/host/agent-update-wire.ts";

test("ui_request_closed accepts only known deny causes", () => {
    for (const cause of ["timeout", "cancelled", "no_client"] as const) {
        expect(parseAgentUpdate({ type: "ui_request_closed", requestId: "r1", cause, seq: 1 }))
            .toEqual({ type: "ui_request_closed", requestId: "r1", cause, seq: 1 });
    }
    expect(parseAgentUpdate({ type: "ui_request_closed", requestId: "r1", seq: 1 }))
        .toEqual({ type: "ui_request_closed", requestId: "r1", seq: 1 });
    expect(parseAgentUpdate({ type: "ui_request_closed", requestId: "r1", cause: "other", seq: 1 }))
        .toBeUndefined();
});
