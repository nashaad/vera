import { expect, test } from "bun:test";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { localListSubagents } from "../../src/host/agent-registry/list-subagents.ts";
import { HostRouter, type SessionEndpoint } from "../../src/host/pool/router.ts";
import { remoteRouter, serveRoutedMethod } from "../../src/host/pool/remote-routing.ts";
import type { ControlChannel } from "../../src/host/pool/control.ts";

function endpoint(rows: Array<{ id: string; kind: string; parent_id: string; name?: string }>, agents = new Map()): SessionEndpoint {
    const registry = { agents, storedPeers: { list: async () => rows } } as unknown as AgentRegistry;
    return { listSubagents: (parentId, effect) => localListSubagents(registry, parentId, effect) } as SessionEndpoint;
}

test("@core worker-routed child listing merges the host index with resident children", async () => {
    const rows = Array.from({ length: 85 }, (_, i) => ({ id: String(i).padStart(3, "0"), kind: "background", parent_id: "p" }));
    const host = endpoint(rows);
    const worker = endpoint([], new Map([["045", {
        kind: "background", parentId: "p", identity: { name: "resident" }, agent: { closed: true, failed: false },
    }], ["090", {
        kind: "background", parentId: "p", identity: { name: "new" }, agent: { closed: false, failed: false, status: "idle" },
    }]]));
    const router = new HostRouter({ host, worker, hostSocket: "/host", workerSocket: "/worker", buildId: "test" });
    const channel = { request: async (method: string, args: readonly unknown[]) => {
        expect(method).toBe("router.listSubagents");
        return JSON.parse(JSON.stringify(await serveRoutedMethod(router, "router", "listSubagents", args, new AbortController().signal)));
    } } as unknown as ControlChannel;
    const first = await remoteRouter(channel).listSubagents("p", { type: "list_subagents", limit: 40 });
    expect(first.total).toBe(86);
    expect(first.nextCursor).toBe("039");
    const second = await router.listSubagents("p", { type: "list_subagents", cursor: first.nextCursor!, limit: 40 });
    expect(second.total).toBe(86);
    expect(second.children.find((row) => row.id === "045")).toEqual({ id: "045", name: "resident", live: false, status: "unavailable", resident: true });
    expect(second.nextCursor).toBe("079");
});
