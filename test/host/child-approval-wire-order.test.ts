import { expect, test } from "bun:test";
import type { ToolApprovalUiRequestUpdate } from "../../src/engine/protocol.ts";
import type { SessionEndpoint } from "../../src/host/pool/session-endpoint.ts";
import { serveSessionEndpoint } from "../../src/host/pool/remote-endpoint.ts";

test("@core childApproval puts the transport signal last", async () => {
    let received: readonly unknown[] | undefined;
    const endpoint = {
        childApproval: async (...args: unknown[]) => {
            received = args;
            return "deny";
        },
    } as unknown as SessionEndpoint;
    const update = { requestId: "request", request: { toolCall: { name: "bash" } } } as unknown as ToolApprovalUiRequestUpdate;
    const signal = new AbortController().signal;
    await serveSessionEndpoint(endpoint, "childApproval", ["parent", update, "child", "task"], signal);
    expect(received).toEqual(["parent", update, "child", "task", signal]);
});
