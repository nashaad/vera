import { describe, expect, test } from "bun:test";
import type { ContextPageItem, ContextToolGroup } from "../../../../src/core-extensions/context/context-data.ts";
import {
    alwaysSentLine, limitingAgent, offGroupReason, offGroupsHaveAgentReason, partlyOffNote, readGroupItems,
    reasonLabel, smallerGroupsLabel, smallerGroupsNote, splitToolGroups, toolsSent, tokensSent,
} from "./context-tools.ts";

function group(overrides: Partial<ContextToolGroup> & Pick<ContextToolGroup, "key" | "name">): ContextToolGroup {
    return { kind: "core", start: 0, always: 1, estimatedTokens: 100, off: [], ...overrides };
}

describe("tool group sections", () => {
    const sent = [1, 2, 3, 4, 5, 6, 7].map((index) => group({ key: `g${index}`, name: `Group ${index}`, always: 8 - index, estimatedTokens: 1000 - index }));
    const off = group({ key: "web", name: "Web", always: 0, estimatedTokens: 0, off: [{ reason: "not_in_agent_list", count: 3, agents: ["reviewer"] }] });

    test("shows the five largest sent groups, then the rest as smaller groups", () => {
        const sections = splitToolGroups([...sent, off], 2);
        expect(sections.largest.map((item) => item.key)).toEqual(["g1", "g2", "g3", "g4", "g5"]);
        expect(sections.smaller.map((item) => item.key)).toEqual(["g6", "g7"]);
        expect(sections.off.map((item) => item.key)).toEqual(["web"]);
    });

    test("lists a group with every tool on demand apart from the groups that are off", () => {
        const onDemand = group({ key: "vera.arc", name: "Arc", always: 0, estimatedTokens: 0, onDemand: 4 });
        const sections = splitToolGroups([...sent, onDemand, off], 0);
        expect(sections.onDemand.map((item) => item.key)).toEqual(["vera.arc"]);
        expect(sections.off.map((item) => item.key)).toEqual(["web"]);
    });

    test("counts omitted groups in the smaller row", () => {
        expect(smallerGroupsLabel(splitToolGroups(sent, 0))).toBe("2 smaller groups");
        expect(smallerGroupsLabel(splitToolGroups(sent, 1))).toBe("3 smaller groups");
        expect(smallerGroupsLabel(splitToolGroups(sent.slice(0, 6), 0))).toBe("1 smaller group");
    });

    test("totals only tools that are sent", () => {
        expect(toolsSent([...sent, off])).toBe(28);
        expect(tokensSent([...sent, off])).toBe(7000 - 28);
        expect(alwaysSentLine(sent)).toBe("28 tools, about 7.0K tokens");
    });
});

describe("reason wording", () => {
    test("names each reason in one plain line", () => {
        expect(reasonLabel("denied_by_rule")).toBe("Blocked by a permission rule");
        expect(reasonLabel("turned_off")).toBe("Turned off in settings");
        expect(reasonLabel("ships_off")).toBe("Off by default");
        expect(reasonLabel("effect_not_enabled")).toBe("Not available in this session");
        expect(reasonLabel("no_responder")).toBe("Nobody can answer in this session");
        expect(reasonLabel("top_level_only")).toBe("Only in main sessions");
        expect(reasonLabel("missing_required_tool")).toBe("Needs a tool this agent does not have");
    });
    test("names the agents that restrict a tool", () => {
        expect(reasonLabel("agent_restriction", ["help"])).toBe("Only for the help agent");
        expect(reasonLabel("agent_restriction", ["coordinator", "thread"])).toBe("Only for the coordinator and thread agents");
        expect(reasonLabel("not_in_agent_list", ["reviewer"])).toBe("Not allowed for reviewer");
    });
});

describe("partly off rows", () => {
    test("names a shipped-off or denied group and skips the other reasons", () => {
        const notes = group({ key: "notes", name: "Notes", off: [
            { reason: "ships_off", count: 3 },
            { reason: "not_in_agent_list", count: 5, agents: ["reviewer"] },
        ] });
        expect(partlyOffNote(notes)).toBe("3 other Notes tools are off by default");
    });
    test("uses the largest of the row reasons", () => {
        const browser = group({ key: "browser", name: "Browser", off: [
            { reason: "ships_off", count: 1 },
            { reason: "denied_by_rule", count: 2 },
        ] });
        expect(partlyOffNote(browser)).toBe("2 other Browser tools are blocked by a permission rule");
    });
    test("names tools turned off in settings", () => {
        const web = group({ key: "web", name: "Web", off: [{ reason: "turned_off", count: 1 }] });
        expect(partlyOffNote(web)).toBe("1 other Web tool is turned off in settings");
    });
    test("shows no row note when only other reasons apply", () => {
        expect(partlyOffNote(group({ key: "web", name: "Web", off: [{ reason: "top_level_only", count: 2 }] }))).toBeUndefined();
    });
    test("singular count reads as one tool", () => {
        expect(partlyOffNote(group({ key: "notes", name: "Notes", off: [{ reason: "ships_off", count: 1 }] })))
            .toBe("1 other Notes tool is off by default");
    });
});

describe("fully off groups", () => {
    test("takes the reason with the largest count", () => {
        const web = group({ key: "web", name: "Web", always: 0, off: [
            { reason: "ships_off", count: 1 },
            { reason: "not_in_agent_list", count: 2, agents: ["reviewer"] },
        ] });
        expect(offGroupReason(web)).toEqual({ reason: "not_in_agent_list", count: 2, agents: ["reviewer"] });
        expect(offGroupsHaveAgentReason([web])).toBe(true);
        expect(offGroupsHaveAgentReason([group({ key: "x", name: "X", off: [{ reason: "ships_off", count: 1 }] })])).toBe(false);
    });
    test("reads the limiting agent from the agent reason", () => {
        const web = group({ key: "web", name: "Web", always: 0, off: [{ reason: "not_in_agent_list", count: 2, agents: ["reviewer"] }] });
        expect(limitingAgent([web])).toBe("reviewer");
        expect(limitingAgent([group({ key: "a", name: "A" })])).toBeUndefined();
    });
});

describe("readGroupItems", () => {
    function item(name: string, key: string, kind = "core"): ContextPageItem {
        return { name, estimatedTokens: 10, group: key, groupName: key, groupKind: kind as "core", state: "always" };
    }

    test("takes the leading run of one group and reports where it ends", () => {
        const read = readGroupItems([item("a", "arc"), item("b", "arc"), item("c", "notes")], "arc", "core");
        expect(read.tools.map((tool) => tool.name)).toEqual(["a", "b"]);
        expect(read.ended).toBe(true);
        expect(read.matched).toBe(true);
    });
    test("a page that is all one group is not ended", () => {
        const read = readGroupItems([item("a", "arc")], "arc", "core");
        expect(read.ended).toBe(false);
    });
    test("the same key in another kind is a different group", () => {
        const read = readGroupItems([item("a", "arc", "mcp")], "arc", "core");
        expect(read.matched).toBe(false);
        expect(read.tools).toEqual([]);
    });
});

describe("smaller groups note", () => {
    const shipsOff = (name: string, count: number) => group({ key: name.toLowerCase(), name, off: [{ reason: "ships_off", count }] });

    test("uses the smaller group with the most partly-off tools", () => {
        const groups = [shipsOff("Notes", 3), shipsOff("Feedback", 5), group({ key: "plain", name: "Plain" })];
        expect(smallerGroupsNote(groups)).toBe("5 other Feedback tools are off by default");
    });

    test("takes the first group in list order on a tie", () => {
        expect(smallerGroupsNote([shipsOff("Notes", 2), shipsOff("Feedback", 2)])).toBe("2 other Notes tools are off by default");
    });

    test("shows nothing when no smaller group is partly off", () => {
        expect(smallerGroupsNote([group({ key: "plain", name: "Plain" })])).toBeUndefined();
    });
});
