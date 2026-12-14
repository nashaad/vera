import { describe, expect, test } from "bun:test";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { ChildQuestionRouting } from "../../src/host/agent-registry/child-question-routing.ts";

function setup() {
    const live = () => ({ closed: false, failed: false });
    const agents = new Map<string, any>([
        ["parent", { agent: live(), kind: "interactive" }],
        ["other", { agent: live(), kind: "interactive" }],
        ["crow", { agent: live(), kind: "background", parentId: "parent" }],
        ["rook", { agent: live(), kind: "background", parentId: "parent" }],
        ["blocking", { agent: live(), kind: "subagent", parentId: "parent" }],
    ]);
    const routing = new ChildQuestionRouting({ agents } as Pick<AgentRegistry, "agents">);
    return { agents, routing };
}

describe("child question ownership", () => {
    test("@core returns exact live text only to the direct parent and answers the matching request once", async () => {
        const { routing } = setup();
        const first = routing.start("crow", "  Where?\nExactly?  ")!;
        const second = routing.start("rook", "Which mast?")!;
        expect(routing.get("parent", "crow")).toEqual(first.request);
        expect(routing.get("other", "crow")).toBeUndefined();
        expect(routing.answer("other", "crow", first.request.requestId, "wrong")).toBe(false);
        expect(routing.answer("parent", "crow", second.request.requestId, "wrong")).toBe(false);
        expect(routing.answer("parent", "crow", first.request.requestId, "port")).toBe(true);
        expect(routing.answer("parent", "crow", first.request.requestId, "again")).toBe(false);
        expect(await first.outcome).toEqual({ kind: "answer", answer: "port" });
        expect(routing.get("parent", "crow")).toBeUndefined();
        expect(routing.answer("parent", "rook", second.request.requestId, "aft")).toBe(true);
        expect(await second.outcome).toEqual({ kind: "answer", answer: "aft" });
    });

    test("@core rejects non-async or unavailable children and follows the child signal", async () => {
        const { agents, routing } = setup();
        expect(routing.start("blocking", "question")).toBeUndefined();
        agents.delete("parent");
        const remote = routing.start("crow", "question")!;
        expect(routing.get("parent", "crow")).toEqual(remote.request);
        expect(routing.answer("other", "crow", remote.request.requestId, "wrong")).toBe(false);
        expect(routing.answer("parent", "crow", remote.request.requestId, "port")).toBe(true);
        expect(await remote.outcome).toEqual({ kind: "answer", answer: "port" });
        const controller = new AbortController();
        const wait = routing.start("crow", "question", controller.signal)!;
        controller.abort();
        expect(await wait.outcome).toEqual({ kind: "terminated" });
        expect(routing.get("parent", "crow")).toBeUndefined();
    });
});
