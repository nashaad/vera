import { expect, test } from "bun:test";

import {
    CLIENT_CAPABILITIES,
    HOST_CAPABILITIES,
    HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT,
    HOST_CAPABILITY_AGENT_HISTORY_PAGING,
    HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
    HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED,
    HOST_CAPABILITY_SESSION_MOVE,
    HOST_CAPABILITY_SESSION_ROUTING,
    negotiateHostCapabilities,
    parseHostCapabilities,
} from "../../src/host/capabilities.ts";
import { HOST_MIN_COMPATIBLE_PROTOCOL_VERSION, HOST_PROTOCOL_VERSION } from "../../src/host/protocol.ts";

test("@core pages-only attach uses protocol 37", () => {
    expect(HOST_PROTOCOL_VERSION).toBe(37);
    expect(HOST_MIN_COMPATIBLE_PROTOCOL_VERSION).toBe(37);
});

test("host capabilities are bounded versioned names", () => {
    expect(parseHostCapabilities([
        "agent.branch-options.v1",
        "session.inspect.v2",
    ])).toEqual([
        "agent.branch-options.v1",
        "session.inspect.v2",
    ]);
    expect(parseHostCapabilities(["agent.branch-options.v1", "agent.branch-options.v1"]))
        .toBeUndefined();
    expect(parseHostCapabilities(["branch-options"])).toBeUndefined();
});

test("every client requests the background command count", () => {
    expect(HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT).toBe("agent.background-command-count.v1");
    expect(HOST_CAPABILITIES).toContain(HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT);
    expect(CLIENT_CAPABILITIES).toContain(HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT);
    expect(negotiateHostCapabilities(
        [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
        HOST_CAPABILITIES,
    )).toEqual([HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT]);
});

test("@core correlated prompt recall is negotiated with the worker", () => {
    expect(HOST_CAPABILITIES).toContain(HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED);
    expect(CLIENT_CAPABILITIES).toContain(HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED);
    expect(parseHostCapabilities([HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED]))
        .toEqual([HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED]);
    expect(negotiateHostCapabilities([HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED], []))
        .toEqual([]);
});

test("negotiation preserves request order and returns only shared capabilities", () => {
    expect(negotiateHostCapabilities(
        ["agent.future.v1", "agent.branch-options.v1"],
        ["agent.branch-options.v1"],
    )).toEqual(["agent.branch-options.v1"]);
});

test("@core every client requests history paging", () => {
    expect(HOST_CAPABILITIES).toContain(HOST_CAPABILITY_AGENT_HISTORY_PAGING);
    expect(CLIENT_CAPABILITIES).toContain(HOST_CAPABILITY_AGENT_HISTORY_PAGING);
    expect(negotiateHostCapabilities(
        ["agent.attach-resume.v1"],
        HOST_CAPABILITIES,
    )).toEqual(["agent.attach-resume.v1"]);
    expect(negotiateHostCapabilities(
        [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
        HOST_CAPABILITIES,
    )).toEqual([HOST_CAPABILITY_AGENT_HISTORY_PAGING]);
});

test("session routing is a host capability every client requests", () => {
    expect(HOST_CAPABILITY_SESSION_ROUTING).toBe("host.session-routing.v1");
    expect(HOST_CAPABILITIES).toContain(HOST_CAPABILITY_SESSION_ROUTING);
    expect(CLIENT_CAPABILITIES).toContain(HOST_CAPABILITY_SESSION_ROUTING);
    expect(parseHostCapabilities([HOST_CAPABILITY_SESSION_ROUTING]))
        .toEqual([HOST_CAPABILITY_SESSION_ROUTING]);
    expect(negotiateHostCapabilities(
        [HOST_CAPABILITY_SESSION_ROUTING],
        HOST_CAPABILITIES,
    )).toEqual([HOST_CAPABILITY_SESSION_ROUTING]);
});

test("@core reasoning progress is offered by the host and requested only by name", () => {
    expect(HOST_CAPABILITY_AGENT_REASONING_PROGRESS).toBe("agent.reasoning-progress.v1");
    expect(HOST_CAPABILITIES).toContain(HOST_CAPABILITY_AGENT_REASONING_PROGRESS);
    expect(CLIENT_CAPABILITIES).not.toContain(HOST_CAPABILITY_AGENT_REASONING_PROGRESS);
    expect(parseHostCapabilities([HOST_CAPABILITY_AGENT_REASONING_PROGRESS]))
        .toEqual([HOST_CAPABILITY_AGENT_REASONING_PROGRESS]);
    expect(negotiateHostCapabilities(
        [HOST_CAPABILITY_AGENT_REASONING_PROGRESS],
        HOST_CAPABILITIES,
    )).toEqual([HOST_CAPABILITY_AGENT_REASONING_PROGRESS]);
    expect(negotiateHostCapabilities(
        [HOST_CAPABILITY_AGENT_REASONING_PROGRESS],
        CLIENT_CAPABILITIES,
    )).toEqual([]);
});

test("moving a session is a host capability every client requests, with no protocol bump", () => {
    expect(HOST_CAPABILITY_SESSION_MOVE).toBe("session.move.v1");
    expect(HOST_CAPABILITIES).toContain(HOST_CAPABILITY_SESSION_MOVE);
    expect(CLIENT_CAPABILITIES).toContain(HOST_CAPABILITY_SESSION_MOVE);
    expect(parseHostCapabilities([HOST_CAPABILITY_SESSION_MOVE]))
        .toEqual([HOST_CAPABILITY_SESSION_MOVE]);
    expect(negotiateHostCapabilities(
        [HOST_CAPABILITY_SESSION_MOVE],
        HOST_CAPABILITIES,
    )).toEqual([HOST_CAPABILITY_SESSION_MOVE]);
});
