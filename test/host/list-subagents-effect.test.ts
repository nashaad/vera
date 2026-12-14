import { expect, test } from "bun:test";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { localListSubagents, subagentListLimit } from "../../src/host/agent-registry/list-subagents.ts";

const effect = { type: "list_subagents" as const };

function registry(stored: Array<{ id: string; kind: string; parent_id?: string; name?: string }>, agents = new Map()): AgentRegistry {
    return {
        agents,
        storedPeers: { list: async () => stored, withTarget: () => { throw new Error("must not load"); } },
    } as unknown as AgentRegistry;
}

function resident(id: string, parentId: string, kind = "background") {
    return { kind, parentId, identity: { name: `live-${id}` }, agent: { closed: false, failed: false, status: "idle" } };
}

test("@core child listing waits for indexed metadata and filters direct async children", async () => {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    const reg = registry([
        { id: "a", kind: "background", parent_id: "parent", name: "parked" },
        { id: "b", kind: "background", parent_id: "parent", name: "old" },
        { id: "c", kind: "interactive", parent_id: "parent" },
        { id: "d", kind: "background", parent_id: "other" },
    ], new Map([["b", resident("b", "parent")], ["e", resident("e", "parent")]]));
    reg.storedPeers!.list = async () => { await ready; return [
        { id: "a", kind: "background", parent_id: "parent", name: "parked" },
        { id: "b", kind: "background", parent_id: "parent", name: "old" },
        { id: "c", kind: "interactive", parent_id: "parent" },
        { id: "d", kind: "background", parent_id: "other" },
    ] as never; };
    let done = false;
    const pending = localListSubagents(reg, "parent", effect).then((page) => { done = true; return page; });
    await Promise.resolve();
    expect(done).toBe(false);
    release();
    expect(await pending).toEqual({ children: [
        { id: "a", name: "parked", live: false, status: "unavailable" }, { id: "b", name: "live-b", live: true, status: "idle", resident: true },
        { id: "e", name: "live-e", live: true, status: "idle", resident: true },
    ], nextCursor: null, total: 3 });
});

test("@core listing caps results, pages by ID, and observes live changes", async () => {
    const rows = Array.from({ length: 95 }, (_, i) => ({ id: String(94 - i).padStart(3, "0"), kind: "background", parent_id: "p" }));
    const reg = registry(rows);
    const first = await localListSubagents(reg, "p", { ...effect, limit: 500 });
    expect(first.children).toHaveLength(40);
    expect(first.nextCursor).toBe("039");
    expect(first.total).toBe(95);
    rows.push({ id: "005a", kind: "background", parent_id: "p" }, { id: "040a", kind: "background", parent_id: "p" });
    rows.splice(rows.findIndex((row) => row.id === "041"), 1);
    const second = await localListSubagents(reg, "p", { ...effect, cursor: first.nextCursor!, limit: 2 });
    expect(second.children.map((row) => row.id)).toEqual(["040", "040a"]);
    expect(new Set([...first.children, ...second.children].map((row) => row.id)).size).toBe(42);
    expect(second.nextCursor).toBe("040a");
    expect(second.total).toBe(96);
    expect(subagentListLimit({ ...effect, limit: 0 })).toBeUndefined();
    expect(subagentListLimit({ ...effect, cursor: "" })).toBeUndefined();
});

test("@core listing reports a child finishing or interrupting between pages", async () => {
    const agents = new Map([
        ["a", { ...resident("a", "p"), completed: false }],
        ["b", { ...resident("b", "p"), completed: false }],
        ["c", { ...resident("c", "p"), completed: false, interrupted: true }],
    ]);
    const reg = registry([], agents);
    const first = await localListSubagents(reg, "p", { ...effect, limit: 1 });
    agents.get("b")!.completed = true;
    const second = await localListSubagents(reg, "p", { ...effect, cursor: first.nextCursor!, limit: 1 });
    const third = await localListSubagents(reg, "p", { ...effect, cursor: second.nextCursor!, limit: 1 });
    expect(first.total).toBe(3);
    expect(second.total).toBe(3);
    expect(second.children[0]?.status).toBe("finished");
    expect(third.children[0]?.status).toBe("interrupted");
    expect(new Set([...first.children, ...second.children, ...third.children].map((row) => row.id)).size).toBe(3);
});
