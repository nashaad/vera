import { expect, test } from "bun:test";

import { parseSessionLine } from "../../clients/ui/src/session/wire.ts";

test("ui_request_closed carries a known deny cause and drops an unknown one", () => {
    expect(parseSessionLine(JSON.stringify({ type: "ui_request_closed", requestId: "r1", cause: "timeout" })))
        .toEqual({ type: "ui_request_closed", requestId: "r1", cause: "timeout" });
    expect(parseSessionLine(JSON.stringify({ type: "ui_request_closed", requestId: "r1", cause: "other" })))
        .toEqual({ type: "ui_request_closed", requestId: "r1" });
});
