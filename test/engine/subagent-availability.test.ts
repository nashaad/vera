import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSubagentEffectApplier } from "../../src/engine/subagent.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelRequest,
} from "../../src/model/types.ts";
import type { PermissionRule } from "../../src/engine/permissions.ts";

function textResponse(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function capturingAdapter(requests: ModelRequest[]): ModelAdapter {
    return {
        stream(request) {
            requests.push(request);
            const stream = new ModelEventStream();
            stream.push({ type: "start" });
            stream.push({ type: "done", message: textResponse("done") });
            return stream;
        },
    };
}

function offeredTools(request: ModelRequest): string[] {
    return (request.tools ?? []).map((tool) => tool.name);
}

test("@core a child is not offered a tool its open parent lacks", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-subagent-unavailable-"));
    const requests: ModelRequest[] = [];
    const apply = createSubagentEffectApplier({
        adapter: capturingAdapter(requests),
        workspace: root,
        readPolicy: () => ({ assigned: [], allowSelf: true }),
    });
    try {
        await apply(
            { type: "spawn_subagent", description: "child" },
            new AbortController().signal,
            { approvalMode: "auto", model: "test", unavailableTools: ["write"] },
        );

        expect(requests).toHaveLength(1);
        expect(offeredTools(requests[0]!)).toContain("read");
        expect(offeredTools(requests[0]!)).not.toContain("write");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core a child sees a whole-tool deny added after the parent session started", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-subagent-deny-"));
    const requests: ModelRequest[] = [];
    let rules: PermissionRule[] = [];
    const apply = createSubagentEffectApplier({
        adapter: capturingAdapter(requests),
        workspace: root,
        permissionRules: [],
        readPermissionRules: () => rules,
        readPolicy: () => ({ assigned: [], allowSelf: true }),
    });
    try {
        rules = [{ name: "deny-write", when: { tool: "write" }, then: "deny" }];
        await apply(
            { type: "spawn_subagent", description: "child" },
            new AbortController().signal,
            { approvalMode: "auto", model: "test" },
        );

        expect(requests).toHaveLength(1);
        expect(offeredTools(requests[0]!)).toContain("read");
        expect(offeredTools(requests[0]!)).not.toContain("write");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
