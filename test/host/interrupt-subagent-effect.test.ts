import { expect, test } from "bun:test";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";
import { localInterruptSubagent } from "../../src/host/agent-registry/interrupt-subagent.ts";
import { localReadSubagent } from "../../src/host/agent-registry/read-subagent.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("interrupt permits only loaded direct background children", async () => {
    let calls = 0;
    const entry = (kind: "interactive" | "background", parentId: string, status: "idle" | "working") => ({
        kind, parentId,
        agent: { status, closed: false, failed: false, abort: () => { calls += 1; } },
    }) as unknown as RegisteredAgentEntry;
    const agents = new Map<string, RegisteredAgentEntry>([
        ["child", entry("background", "parent", "working")],
        ["idle", entry("background", "parent", "idle")],
        ["other", entry("background", "someone", "working")],
        ["interactive", entry("interactive", "parent", "working")],
        ["grandchild", entry("background", "child", "working")],
    ]);
    const reg = { agents } as AgentRegistry;
    const invoke = async (subagentId: string) => JSON.parse((await localInterruptSubagent(reg, "parent", {
        type: "interrupt_subagent", subagentId,
    })).output);
    expect(await invoke("child")).toEqual({ status: "interrupted" });
    expect(await invoke("idle")).toEqual({ status: "not_running" });
    for (const id of ["other", "interactive", "grandchild", "missing"]) {
        expect(await invoke(id)).toEqual({ status: "not_found" });
    }
    expect(calls).toBe(1);
});

test("live interrupted outcome is visible and can be cleared for the next turn", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-interrupt-read-"));
    try {
        const store = await SessionStore.create(join(home, "child.jsonl"), { sessionId: "child", cwd: home });
        const agent = new ResidentAgent("child", home);
        const child = { kind: "background", parentId: "parent", agent, store, modelSettings: {}, interrupted: true, completed: true };
        const reg = { agents: new Map([["child", child]]) } as unknown as AgentRegistry;
        const effect = { type: "read_subagent" as const, subagentId: "child" };
        expect(JSON.parse((await localReadSubagent(reg, "parent", effect)).output).status).toBe("interrupted");
        child.interrupted = false;
        expect(JSON.parse((await localReadSubagent(reg, "parent", effect)).output).status).toBe("finished");
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});
