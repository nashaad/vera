import { expect, test } from "bun:test";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { RegisteredAgentKind } from "../../src/host/agent-registry/support.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

test("@core only background children may ask their parent and interactive sessions cannot answer child approvals", () => {
    const registry = new AgentRegistry({
        model: "faux/test",
        provider: "faux",
        approvalMode: "ask",
        createAdapter: () => new FauxAdapter([]),
    });
    const interactive = registry.toolEffectsFor("interactive");
    expect(interactive).not.toContain("answer_subagent_approval");
    expect(interactive).toContain("answer_subagent");
    const background = registry.toolEffectsFor("background");
    expect(background).toContain("ask_parent");
    const other = registry.toolEffectsFor("blocked" as RegisteredAgentKind);
    expect(other).toContain("notify_parent");
    expect(other).toContain("agent_roster");
    expect(other).not.toContain("ask_parent");
});
