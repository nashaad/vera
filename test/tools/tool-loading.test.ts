import { expect, test } from "bun:test";

import type { PermissionRule } from "../../src/engine/permissions.ts";
import {
    toolOffReason,
    unavailableTools,
    type ToolOfferConditions,
} from "../../src/tools/availability.ts";
import { executeToolHandler } from "../../src/tools/execute.ts";
import {
    NO_TOOL_LOADING,
    toolLoadingGroup,
    turnedOffByLoading,
    type ToolLoadingEntries,
} from "../../src/tools/tool-loading.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { ToolCallContent } from "../../src/model/types.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import { probeTool } from "../support/tool-offer-session.ts";

function entries(
    tools: Record<string, "always" | "off"> = {},
    groups: Record<string, "always" | "off"> = {},
): ToolLoadingEntries {
    return { tools, groups };
}

function denyRule(tool: string): PermissionRule {
    return { name: `deny-${tool}`, when: { tool }, then: "deny" };
}

const OPEN: ToolOfferConditions = {
    enabledEffects: new Set(),
    userCanAnswer: false,
    invocation: "top_level",
    agentName: undefined,
    agentTools: undefined,
    unavailable: undefined,
};

// Each tool is registered by the vera.notes extension, so a group entry can name it.
function offeredAfter(
    registered: RegisteredTool,
    toolLoading: ToolLoadingEntries,
    permissionRules: readonly PermissionRule[] = [],
): boolean {
    const tool: RegisteredTool = { ...registered, extensionId: "vera.notes" };
    const unavailable = unavailableTools([tool], toolLoading, permissionRules);
    return toolOffReason(tool, { ...OPEN, unavailable, toolLoading, permissionRules }) === undefined;
}

test("@core a tool's own entry beats its group's entry", () => {
    const tool = probeTool("note_find", { enabledByDefault: false });
    expect(offeredAfter(tool, entries({ note_find: "always" }, { "vera.notes": "off" }))).toBe(true);
    expect(offeredAfter(probeTool("note_find"), entries({ note_find: "off" }, { "vera.notes": "always" }))).toBe(false);
});

test("@core a group's off turns off its tools, and its always keeps each tool's default", () => {
    const shipsOn = probeTool("note_read");
    const shipsOff = probeTool("note_find", { enabledByDefault: false });
    const groupOff = entries({}, { "vera.notes": "off" });
    const groupOn = entries({}, { "vera.notes": "always" });

    expect(offeredAfter(shipsOn, groupOff)).toBe(false);
    expect(offeredAfter(shipsOff, groupOn)).toBe(false);
    expect(offeredAfter(shipsOn, groupOn)).toBe(true);
});

test("@core a deny rule wins over an always entry", () => {
    const tool = probeTool("note_find", { enabledByDefault: false });
    expect(offeredAfter(tool, entries({ note_find: "always" }), [denyRule("note_find")])).toBe(false);
    const reason = toolOffReason(tool, {
        ...OPEN,
        unavailable: unavailableTools([tool], entries({ note_find: "always" }), [denyRule("note_find")]),
        toolLoading: entries({ note_find: "always" }),
        permissionRules: [denyRule("note_find")],
    });
    expect(reason).toBe("denied_by_rule");
});

test("@core an always entry never adds a tool the agent list excludes", () => {
    const tool = probeTool("note_find", { enabledByDefault: false });
    const reason = toolOffReason(tool, {
        ...OPEN,
        unavailable: unavailableTools([tool], entries({ note_find: "always" }), undefined),
        toolLoading: entries({ note_find: "always" }),
        agentName: "reader",
        agentTools: ["read"],
    });
    expect(reason).toBe("not_in_agent_list");
});

test("@core a tool turned off by the setting reads as turned_off", () => {
    const tool = probeTool("note_read");
    const toolLoading = entries({ note_read: "off" });
    const unavailable = unavailableTools([tool], toolLoading, undefined);
    expect(toolOffReason(tool, { ...OPEN, unavailable, toolLoading })).toBe("turned_off");
});

test("@core the setting survives a JSON round trip to a worker", () => {
    const tool = probeTool("note_find", { enabledByDefault: false, extensionId: "vera.notes" });
    const loading = entries({ note_find: "always" }, { "vera.notes": "off" });
    const sent: ToolLoadingEntries = JSON.parse(JSON.stringify(loading));
    expect(offeredAfter(tool, sent)).toBe(true);
    expect(unavailableTools([tool], sent, undefined).size).toBe(0);
});

test("@core an inherited name such as constructor matches no entry", () => {
    const tool = probeTool("constructor", { extensionId: "toString" });
    expect(turnedOffByLoading(tool, toolLoadingGroup(tool), NO_TOOL_LOADING)).toBe(false);
    expect(turnedOffByLoading(tool, toolLoadingGroup(tool), entries({}, {}))).toBe(false);
    expect(turnedOffByLoading(tool, toolLoadingGroup(tool), entries({}, { toString: "off" as const }))).toBe(true);
});

test("@core a tool that only ships off reads as ships_off while the setting leaves it alone", () => {
    const tool = probeTool("off_probe", { enabledByDefault: false });
    const toolLoading = entries({ note_read: "off" });
    const unavailable = unavailableTools([tool], toolLoading, undefined);
    expect(toolOffReason(tool, { ...OPEN, unavailable, toolLoading })).toBe("ships_off");
});

test("@core a tool turned off by the setting cannot be called", async () => {
    const tool = probeTool("note_read");
    const unavailable = unavailableTools([tool], entries({ note_read: "off" }), undefined);
    const call: ToolCallContent = { type: "tool_call", id: "call-1", name: "note_read", input: {} };

    const result = await executeToolHandler(
        call,
        new ToolRuntime("/tmp"),
        new AbortController().signal,
        [tool],
        unavailable,
    );
    expect(result.kind === "output" && result.isError && result.output.includes("not available in this session")).toBe(true);
});

test("with no setting the offered set is what the defaults give", () => {
    expect([...unavailableTools([probeTool("a", { enabledByDefault: false }), probeTool("b")], undefined, undefined)])
        .toEqual(["a"]);
    expect([...unavailableTools([probeTool("a", { enabledByDefault: false })], NO_TOOL_LOADING, undefined)])
        .toEqual(["a"]);
});

test("the group of an MCP tool is mcp:<server>, and a resource reader stays with its extension", () => {
    const search = probeTool("mcp_linear_search", { permissionOperation: "mcp.linear", extensionId: "vera.mcp" });
    const resource = probeTool("mcp_resource", { permissionOperation: "mcp.resource", extensionId: "vera.mcp" });
    expect(toolLoadingGroup(search)).toBe("mcp:linear");
    expect(toolLoadingGroup(resource)).toBe("vera.mcp");
});

test("lookups stay cheap with 300 tools and 300 entries", () => {
    const tools = Array.from({ length: 300 }, (_, index) => probeTool(`tool_${index}`, { extensionId: `vera.ext${index}` }));
    // Each tool's own entry overrides its group's "off", so only the 100 "off" tools stay unavailable.
    const toolEntries = Object.fromEntries(tools.map((tool, index) => [tool.definition.name, index % 3 === 0 ? "off" : "always"]));
    const groupEntries = Object.fromEntries(tools.map((_, index) => [`vera.ext${index}`, "off"]));
    const loading = entries(toolEntries as Record<string, "always" | "off">, groupEntries as Record<string, "always" | "off">);

    const started = performance.now();
    const unavailable = unavailableTools(tools, loading, undefined);
    const elapsed = performance.now() - started;

    expect(unavailable.size).toBe(100);
    expect(elapsed).toBeLessThan(50);
});

test("@core turning off mcp:slack turns off its read and write tools and leaves other servers alone", () => {
    const read = probeTool("mcp_slack_search", { permissionOperation: "mcp.slack", extensionId: "vera.mcp" });
    const write = probeTool("mcp_slack_post", { permissionOperation: "mcp.slack.write", extensionId: "vera.mcp" });
    const other = probeTool("mcp_linear_search", { permissionOperation: "mcp.linear", extensionId: "vera.mcp" });
    const toolLoading = entries({}, { "mcp:slack": "off" });

    expect(toolLoadingGroup(write)).toBe("mcp:slack");
    expect([...unavailableTools([read, write, other], toolLoading, undefined)].sort())
        .toEqual(["mcp_slack_post", "mcp_slack_search"]);
});
