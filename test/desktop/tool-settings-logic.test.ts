import { describe, expect, test } from "bun:test";

import type { ToolSettingsGroup, ToolSettingsTool, UnknownToolSetting } from "../../src/host/tool-settings.ts";
import {
    differentToolCount,
    filterGroup,
    groupMenuValue,
    groupNotes,
    groupResetPatch,
    omittedLine,
    partlyOffNote,
    sentTotals,
    summaryCountsLine,
    summaryTokensLine,
    toolButtonValue,
    toolPickPatch,
    unknownDescription,
    unknownRemovePatch,
} from "../../clients/ui/src/pages/settings/tools/tool-settings-logic.ts";

function tool(name: string, overrides: Partial<ToolSettingsTool> = {}): ToolSettingsTool {
    return { name, estimatedTokens: 100, state: "always", ...overrides };
}

function group(name: string, tools: ToolSettingsTool[], overrides: Partial<ToolSettingsGroup> = {}): ToolSettingsGroup {
    return { key: name.toLowerCase(), name, kind: "core", connected: true, tools, ...overrides };
}

describe("sentTotals", () => {
    test("counts only tools that are sent, and the groups that have one", () => {
        const groups = [
            group("Arc", [tool("a", { estimatedTokens: 120 }), tool("b", { estimatedTokens: 80 })]),
            group("Notes", [tool("c", { state: "off", reason: "ships_off" })]),
            group("Web", [tool("d", { estimatedTokens: 50 }), tool("e", { state: "off", reason: "turned_off" })]),
        ];
        expect(sentTotals(groups)).toEqual({ tools: 3, groups: 2, tokens: 250 });
    });

    test("an empty list has no tools and no groups", () => {
        expect(sentTotals([])).toEqual({ tools: 0, groups: 0, tokens: 0 });
    });
});

describe("summary lines", () => {
    test("reads the token total with a unit and the counts with plurals", () => {
        expect(summaryTokensLine(2_500)).toBe("About 2.5K tokens of tools sent with each request");
        expect(summaryCountsLine({ tools: 31, groups: 12, tokens: 0 })).toBe("31 tools in 12 groups");
        expect(summaryCountsLine({ tools: 1, groups: 1, tokens: 0 })).toBe("1 tool in 1 group");
    });
});

describe("groupMenuValue", () => {
    test("the group's own entry wins over its tools", () => {
        expect(groupMenuValue(group("Web", [tool("a", { state: "off", reason: "ships_off" })], { setting: "always" }))).toBe("always");
    });

    test("Always when every changeable tool is sent, Off when every one is off", () => {
        expect(groupMenuValue(group("Arc", [tool("a"), tool("b")]))).toBe("always");
        expect(groupMenuValue(group("Notes", [tool("a", { state: "off", reason: "ships_off" })]))).toBe("off");
    });

    test("Mixed when some changeable tools are sent and some are not", () => {
        expect(groupMenuValue(group("Web", [tool("a"), tool("b", { state: "off", reason: "turned_off" })]))).toBe("mixed");
    });

    test("a tool that belongs to another agent does not decide the value", () => {
        expect(groupMenuValue(group("Peers", [tool("a"), tool("b", { state: "off", reason: "agent_restriction" })]))).toBe("always");
    });

    test("a blocked tool does not decide the value", () => {
        expect(groupMenuValue(group("Web", [tool("a"), tool("b", { state: "off", reason: "denied_by_rule" })]))).toBe("always");
    });

    test("a server with no tools yet shows Always, or its own entry", () => {
        expect(groupMenuValue(group("Linear", [], { connected: false }))).toBe("always");
        expect(groupMenuValue(group("Linear", [], { connected: false, setting: "off" }))).toBe("off");
    });
});

describe("toolButtonValue", () => {
    test("a blocked tool shows Off, whatever its entry says", () => {
        expect(toolButtonValue(tool("a", { state: "off", reason: "denied_by_rule", setting: "always" }))).toBe("off");
    });

    test("a tool without its own entry shows Same as group", () => {
        expect(toolButtonValue(tool("a"))).toBe("group");
        expect(toolButtonValue(tool("a", { setting: "off", state: "off", reason: "turned_off" }))).toBe("off");
    });
});

describe("group notes", () => {
    test("counts tools set differently from a group with its own entry", () => {
        const web = group("Web", [tool("a", { setting: "off", state: "off", reason: "turned_off" }), tool("b", { setting: "always" }), tool("c")], { setting: "always" });
        expect(differentToolCount(web)).toBe(1);
        expect(groupNotes(web)).toContain("1 tool set differently");
    });

    test("counts a tool with its own entry in a group without one", () => {
        const web = group("Web", [tool("a", { setting: "off", state: "off", reason: "turned_off" }), tool("b")]);
        expect(differentToolCount(web)).toBe(1);
    });

    test("names the off tools of the reason with the most tools, first on a tie", () => {
        const notes = group("Notes", [
            tool("a", { state: "off", reason: "ships_off" }),
            tool("b", { state: "off", reason: "ships_off" }),
            tool("c", { state: "off", reason: "ships_off" }),
            tool("d", { state: "off", reason: "denied_by_rule" }),
        ]);
        expect(partlyOffNote(notes)).toBe("3 Notes tools are off by default");
        expect(partlyOffNote({ ...notes, tools: [...notes.tools, tool("e")] })).toBe("3 other Notes tools are off by default");
        const tie = group("Web", [
            tool("a", { state: "off", reason: "denied_by_rule" }),
            tool("b", { state: "off", reason: "turned_off" }),
        ]);
        expect(partlyOffNote(tie)).toBe("1 Web tool is blocked by a permission rule");
    });

    test("a reason with no row wording names nothing", () => {
        expect(partlyOffNote(group("Web", [tool("a", { state: "off", reason: "not_in_agent_list" })]))).toBeUndefined();
    });

    test("a group with no tools set differently has no note", () => {
        expect(groupNotes(group("Arc", [tool("a")]))).toEqual([]);
    });
});

describe("filterGroup", () => {
    const web = group("Web", [tool("web_fetch"), tool("web_search")]);

    test("a blank query keeps everything, and a group name match keeps every tool", () => {
        expect(filterGroup(web, "  ")).toEqual({ visible: true, toolsMatch: false, tools: web.tools });
        expect(filterGroup(web, "WEB").tools).toEqual(web.tools);
    });

    test("a tool name match keeps only the matching tools and opens the group", () => {
        const found = filterGroup(web, "fetch");
        expect(found.visible).toBe(true);
        expect(found.toolsMatch).toBe(true);
        expect(found.tools.map((item) => item.name)).toEqual(["web_fetch"]);
    });

    test("a group with no match is hidden", () => {
        expect(filterGroup(web, "zzz")).toEqual({ visible: false, toolsMatch: false, tools: [] });
    });
});

describe("messages", () => {
    test("omitted tools line appears only above zero", () => {
        expect(omittedLine(0)).toBeUndefined();
        expect(omittedLine(1)).toBe("1 more tool is not shown.");
        expect(omittedLine(9)).toBe("9 more tools are not shown.");
    });

    test("an unknown entry names its value in config.json", () => {
        const entry: UnknownToolSetting = { kind: "tool", name: "jira", setting: "always" };
        expect(unknownDescription(entry)).toBe("Set to Always in config.json. No installed tool or connected server has a tool by this name.");
        expect(unknownDescription({ ...entry, kind: "group" })).toBe("Set to Always in config.json. No installed tool group or connected server has this name.");
        expect(unknownDescription({ ...entry, setting: "off" })).toBe("Set to Off in config.json. No installed tool or connected server has a tool by this name.");
    });
});

describe("patches", () => {
    test("reset clears the group and only the tools that have an entry, in one patch", () => {
        const web = group("Web", [tool("a", { setting: "off", state: "off", reason: "turned_off" }), tool("b")], { setting: "always" });
        expect(groupResetPatch(web)).toEqual({ groups: { web: null }, tools: { a: null } });
    });

    test("same as group and reset both clear the tool's entry", () => {
        expect(toolPickPatch(tool("a"), "group")).toEqual({ tools: { a: null } });
        expect(toolPickPatch(tool("a"), "off")).toEqual({ tools: { a: "off" } });
    });

    test("removing an unknown entry clears it under its own kind", () => {
        expect(unknownRemovePatch({ kind: "group", name: "old", setting: "off" })).toEqual({ groups: { old: null } });
        expect(unknownRemovePatch({ kind: "tool", name: "jira", setting: "always" })).toEqual({ tools: { jira: null } });
    });
});
