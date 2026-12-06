import { expect, test } from "bun:test";

import { switchSessionModelCommand } from "../../clients/ui/src/models/commands.ts";

test("Discover model switches use the session-only command", () => {
    expect(JSON.parse(switchSessionModelCommand("request", "provider", "model"))).toEqual({
        type: "update_session_model_settings",
        requestId: "request",
        patch: { provider: "provider", model: "model" },
    });
    expect(JSON.parse(switchSessionModelCommand("undo", "provider", "old", null))).toEqual({
        type: "update_session_model_settings",
        requestId: "undo",
        patch: { provider: "provider", model: "old", reasoningEffort: null },
    });
});
