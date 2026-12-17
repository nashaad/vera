import { expect, test } from "bun:test";

import { resolveAgentIdentifier } from "../../clients/cli/agent-id.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";

function agent(id: string, fields: Partial<RegisteredAgentSummary> = {}): RegisteredAgentSummary {
    return {
        id,
        workspace: "/work/voyage",
        session_path: `/sessions/${id}.jsonl`,
        kind: "interactive",
        status: "idle",
        live: true,
        ...fields,
    };
}

test("a title resolves to its agent, labelled by the id when there is no handle", () => {
    const agents = [agent("uuid-aaaa-1111", { title: "Release notes" }), agent("uuid-bbbb-2222")];

    expect(resolveAgentIdentifier("Release notes", agents)).toEqual({
        status: "resolved",
        id: "uuid-aaaa-1111",
        label: "uuid-aaaa-1111",
    });
});

test("a title resolves to the handle as its label when the agent has one", () => {
    const agents = [agent("uuid-aaaa-1111", { name: "quiet-reef:7e3d", title: "Release notes" })];

    expect(resolveAgentIdentifier("Release notes", agents)).toEqual({
        status: "resolved",
        id: "uuid-aaaa-1111",
        label: "quiet-reef:7e3d",
    });
});

test("two agents sharing a title are ambiguous, with title and id candidates", () => {
    const agents = [
        agent("uuid-aaaa-1111", { title: "Release notes" }),
        agent("uuid-bbbb-2222", { name: "slate-heron:9c0e", title: "Release notes" }),
    ];

    expect(resolveAgentIdentifier("Release notes", agents)).toEqual({
        status: "ambiguous",
        candidates: ["Release notes (uuid-aaaa-1111)", "Release notes (uuid-bbbb-2222)"],
    });
});

test("an exact id beats a title equal to it", () => {
    const agents = [
        agent("uuid-aaaa-1111"),
        agent("uuid-bbbb-2222", { title: "uuid-aaaa-1111" }),
    ];

    expect(resolveAgentIdentifier("uuid-aaaa-1111", agents)).toEqual({
        status: "resolved",
        id: "uuid-aaaa-1111",
        label: "uuid-aaaa-1111",
    });
});

test("a handle beats a title equal to it", () => {
    const agents = [
        agent("uuid-aaaa-1111", { name: "quiet-reef:7e3d" }),
        agent("uuid-bbbb-2222", { title: "quiet-reef:7e3d" }),
    ];

    expect(resolveAgentIdentifier("quiet-reef:7e3d", agents)).toEqual({
        status: "resolved",
        id: "uuid-aaaa-1111",
        label: "quiet-reef:7e3d",
    });
});

test("a unique id prefix beats a title equal to it", () => {
    const agents = [
        agent("uuid-aaaa-1111"),
        agent("uuid-bbbb-2222", { title: "uuid-a" }),
    ];

    expect(resolveAgentIdentifier("uuid-a", agents)).toEqual({
        status: "resolved",
        id: "uuid-aaaa-1111",
        label: "uuid-aaaa-1111",
    });
});

test("ambiguous id prefixes stay ambiguous even when a title matches", () => {
    const agents = [
        agent("uuid-aaaa-1111"),
        agent("uuid-aaaa-2222"),
        agent("uuid-bbbb-3333", { title: "uuid-a" }),
    ];

    expect(resolveAgentIdentifier("uuid-a", agents)).toEqual({
        status: "ambiguous",
        candidates: ["uuid-aaaa-1111", "uuid-aaaa-2222"],
    });
});

test("an input nothing matches resolves to itself", () => {
    expect(resolveAgentIdentifier("ghost", [agent("uuid-aaaa-1111")])).toEqual({
        status: "resolved",
        id: "ghost",
        label: "ghost",
    });
});

test("a long title resolves by the start that lists show", () => {
    const long = `${"tide ".repeat(16)}and the rest`;
    expect(resolveAgentIdentifier(long, [agent("agent-tide", { title: long.slice(0, 80) })])).toMatchObject({ status: "resolved", id: "agent-tide" });
});

test("an empty input names no agent, even when only one is live", () => {
    const agents = [agent("uuid-aaaa-1111", { name: "quiet-reef:uuid" })];

    expect(resolveAgentIdentifier("", agents)).toEqual({ status: "resolved", id: "", label: "" });
});

test("a title that is also the start of a live id resolves as the id prefix", () => {
    const agents = [agent("add1-aaaa", { name: "quiet-reef:add1" }), agent("ffff-bbbb", { title: "add" })];

    expect(resolveAgentIdentifier("add", agents)).toEqual({
        status: "resolved",
        id: "add1-aaaa",
        label: "quiet-reef:add1",
    });
});
