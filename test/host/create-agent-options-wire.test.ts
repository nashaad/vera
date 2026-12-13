import { expect, test } from "bun:test";

import { parseHostRequest } from "../../src/host/protocol.ts";

test("@core create_agent carries agent, model, and effort through the parser", () => {
    expect(parseHostRequest(JSON.stringify({
        type: "create_agent",
        agent: "crow",
        model: "chosen",
        effort: "high",
    }))).toEqual({
        type: "create_agent",
        agent: "crow",
        model: "chosen",
        effort: "high",
    });
});

test("@core create_agent refuses empty or non-string create options", () => {
    for (const extra of [{ agent: "" }, { model: 3 }, { effort: "" }, { effort: null }]) {
        expect(parseHostRequest(JSON.stringify({ type: "create_agent", ...extra }))).toBeUndefined();
    }
});
