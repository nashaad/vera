import { expect, test } from "bun:test";
import type { ExtensionRegistry } from "../../src/extensions/registry.ts";
import { serveWorkerExtensionRequest } from "../../src/host/pool/extension-catalog.ts";

test("@core Arc refuses an unowned child with a recovery action", async () => {
    const registry = {
        toolsByExtension: () => [{ extensionId: "vera.arc", tool: { definition: { name: "arc_task_comment" } } }],
    } as unknown as ExtensionRegistry;
    const signal = new AbortController().signal;
    const context = { workspace: "/workspace", isSubagent: true, sessionId: "child" };
    const result = await serveWorkerExtensionRequest(
        registry, "extension.executeTool", ["arc_task_comment", {}, context], signal, () => false,
    ) as { kind: string; output: string; isError: boolean };
    expect(result.kind).toBe("output");
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.output)).toEqual({
        error: "unavailable",
        message: "Arc tool session is not active or assigned to this worker. Return this result to your parent session, or retry from an active session.",
    });
});
