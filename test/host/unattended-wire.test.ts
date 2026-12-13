import { expect, test } from "bun:test";

import { parseAgentUpdate } from "../../src/host/agent-update-wire.ts";
import { CLIENT_CAPABILITIES, HOST_CAPABILITIES, HOST_CAPABILITY_SESSION_UNATTENDED, STDIO_CAPABILITIES } from "../../src/host/capabilities.ts";
import { parseHostRequest } from "../../src/host/protocol.ts";
import { MAX_UNATTENDED_ANSWER_TIMEOUT_MS } from "../../src/store/session-unattended.ts";

function createAgent(unattended: unknown): unknown {
    return parseHostRequest(JSON.stringify({ type: "create_agent", workspace: "/work/project", unattended }));
}

test("@core create_agent accepts an unattended wait in milliseconds and an empty unattended object", () => {
    expect(createAgent({ answer_timeout_ms: 15_000 })).toMatchObject({
        type: "create_agent",
        unattended: { answer_timeout_ms: 15_000 },
    });
    expect(createAgent({})).toMatchObject({ type: "create_agent", unattended: {} });
});

test("@core create_agent refuses a wait above the bound, a fraction, zero and unknown keys", () => {
    for (const unattended of [
        { answer_timeout_ms: MAX_UNATTENDED_ANSWER_TIMEOUT_MS + 1 },
        { answer_timeout_ms: 0 },
        { answer_timeout_ms: 1.5 },
        { answer_timeout_ms: "15000" },
        { answer_timeout_ms: 1_000, answer_timeout_seconds: 1 },
        "yes",
        null,
    ]) {
        expect(createAgent(unattended)).toBeUndefined();
    }
});

test("@core the unattended capability is advertised, stdio asks for it, and clients do not", () => {
    expect(HOST_CAPABILITIES).toContain(HOST_CAPABILITY_SESSION_UNATTENDED);
    expect(STDIO_CAPABILITIES).toContain(HOST_CAPABILITY_SESSION_UNATTENDED);
    expect(CLIENT_CAPABILITIES).not.toContain(HOST_CAPABILITY_SESSION_UNATTENDED);
});

test("@core a ui_request keeps an optional timeoutMs and refuses a negative or fractional one", () => {
    const request = {
        type: "user_question",
        question: "Which map?",
        choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
    };
    const update = (extra: Record<string, unknown>) => ({
        type: "ui_request",
        requestId: "q-1",
        request,
        seq: 1,
        ...extra,
    });
    expect(parseAgentUpdate(update({ timeoutMs: 0 }))).toMatchObject({ timeoutMs: 0 });
    expect(parseAgentUpdate(update({ timeoutMs: 30_000 }))).toMatchObject({ timeoutMs: 30_000 });
    expect(parseAgentUpdate(update({}))).toBeDefined();
    expect(parseAgentUpdate(update({ timeoutMs: -1 }))).toBeUndefined();
    expect(parseAgentUpdate(update({ timeoutMs: 1.5 }))).toBeUndefined();
    expect(parseAgentUpdate(update({ unknownField: true }))).toBeUndefined();
});
