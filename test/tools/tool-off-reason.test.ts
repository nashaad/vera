import { expect, test } from "bun:test";

import {
    agentToolList,
    toolOffReason,
    type ToolOfferConditions,
    type ToolOffReason,
} from "../../src/tools/availability.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import { probeTool } from "../support/tool-offer-session.ts";

const OPEN: ToolOfferConditions = {
    enabledEffects: new Set(),
    userCanAnswer: false,
    invocation: "top_level",
    agentName: undefined,
    agentTools: undefined,
    unavailable: undefined,
};

const CASES: readonly [ToolOffReason, RegisteredTool, Partial<ToolOfferConditions>][] = [
    ["ships_off", probeTool("probe", { enabledByDefault: false }), { unavailable: new Set(["probe"]) }],
    ["turned_off", probeTool("probe"), {
        unavailable: new Set(["probe"]),
        toolLoading: { groups: {}, tools: { probe: "off" } },
    }],
    ["denied_by_rule", probeTool("probe"), { unavailable: new Set(["probe"]) }],
    ["denied_by_rule", probeTool("probe", { enabledByDefault: false }), {
        unavailable: new Set(["probe"]),
        permissionRules: [{ name: "no-probe", when: { tool: "probe" }, then: "deny" }],
    }],
    ["effect_not_enabled", probeTool("probe", { effectType: "spawn_subagent" }), {}],
    ["no_responder", probeTool("probe", { requiresUserInteraction: true }), {}],
    ["top_level_only", probeTool("probe", { invocation: "top_level" }), { invocation: "subagent" }],
    ["agent_restriction", probeTool("probe", { agents: ["coordinator"] }), {}],
    ["not_in_agent_list", probeTool("probe"), { agentName: "reader", agentTools: ["read"] }],
    ["missing_required_tool", probeTool("probe", { requiresTools: ["subagent"] }), { agentTools: ["probe"] }],
];

test("each tool that is off names what filtered it", () => {
    for (const [reason, tool, conditions] of CASES) {
        expect(toolOffReason(tool, { ...OPEN, ...conditions })).toBe(reason);
    }
});

test("a tool nothing filters has no reason", () => {
    expect(toolOffReason(probeTool("probe"), OPEN)).toBeUndefined();
});

test("an agent that lists bash also gets process", () => {
    expect(agentToolList({ tools: ["bash"] })).toEqual(["bash", "process"]);
    expect(agentToolList({ tools: ["read"] })).toEqual(["read"]);
    expect(agentToolList({})).toBeUndefined();
});
