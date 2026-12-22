import { describe, expect, test } from "bun:test";

import type { ToolSettings, ToolSettingsGroup, ToolSettingsTool, UnknownToolSetting } from "../../src/host/tool-settings.ts";
import {
    differentToolCount,
    filterGroup,
    groupMenuValue,
    groupNotes,
    groupResetPatch,
    inShownOrder,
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
import { barParts, BAR_BLOCK_CAP, partLabel, shadeDepth, showsName } from "../../clients/ui/src/pages/settings/tools/tool-share.ts";

function tool(name: string, overrides: Partial<ToolSettingsTool> = {}): ToolSettingsTool {
    return { name, estimatedTokens: 100, state: "always", ...overrides };
}

function group(name: string, tools: ToolSettingsTool[], overrides: Partial<ToolSettingsGroup> = {}): ToolSettingsGroup {
    return { key: name.toLowerCase(), name, kind: "core", connected: true, canBeOnDemand: false, tools, ...overrides };
}

describe("sentTotals", () => {
    test("counts only tools that are sent, and the groups that have one", () => {
        const groups = [
            group("Arc", [tool("a", { estimatedTokens: 120 }), tool("b", { estimatedTokens: 80 })]),
            group("Notes", [tool("c", { state: "off", reason: "ships_off" })]),
            group("Web", [tool("d", { estimatedTokens: 50 }), tool("e", { state: "off", reason: "turned_off" })]),
        ];
        expect(sentTotals(groups)).toEqual({ tools: 3, groups: 2, tokens: 250, onDemand: 0, heldTokens: 0 });
    });

    test("an empty list has no tools and no groups", () => {
        expect(sentTotals([])).toEqual({ tools: 0, groups: 0, tokens: 0, onDemand: 0, heldTokens: 0 });
    });
});

describe("summary lines", () => {
    test("reads the token total with a unit and the counts with plurals", () => {
        expect(summaryTokensLine(2_500)).toBe("About 2.5K tokens of tools sent with each request");
        expect(summaryCountsLine({ tools: 31, groups: 12, tokens: 0, onDemand: 0, heldTokens: 0 })).toBe("31 tools in 12 groups");
        expect(summaryCountsLine({ tools: 1, groups: 1, tokens: 0, onDemand: 0, heldTokens: 0 })).toBe("1 tool in 1 group");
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

const onDemand = (name: string, estimatedTokens: number): ToolSettingsTool => tool(name, { estimatedTokens, state: "on_demand" });

describe("on-demand totals and notes", () => {
    const loading = [
        group("Arc", [tool("a", { estimatedTokens: 120 }), tool("b", { estimatedTokens: 80 })]),
        group("Browser", [tool("c", { estimatedTokens: 200 }), onDemand("d", 300), onDemand("e", 150)], { canBeOnDemand: true }),
    ];

    test("loaders add 2 tools and their tokens; on-demand tools are counted and held back", () => {
        expect(sentTotals(loading, 90)).toEqual({ tools: 5, groups: 2, tokens: 490, onDemand: 2, heldTokens: 450 });
    });

    test("without loaders the sent totals are unchanged", () => {
        expect(sentTotals(loading)).toEqual({ tools: 3, groups: 2, tokens: 400, onDemand: 2, heldTokens: 450 });
    });

    test("the counts line names the tools on demand when there are any", () => {
        const totals = sentTotals(loading, 90);
        expect(summaryCountsLine(totals)).toBe("5 tools, 2 more on demand");
        expect(summaryCountsLine(sentTotals(loading.slice(0, 1)))).toBe("2 tools in 1 group");
    });

    test("a group with all tools on demand says so, and a mixed group says how many", () => {
        const allWaiting = group("Docs", [onDemand("x", 400)], { canBeOnDemand: true });
        expect(groupNotes(allWaiting)).toEqual(["Loaded when needed, about 400 tokens"]);
        expect(groupNotes(loading[1]!)).toEqual(["2 tools loaded when needed, about 450 tokens"]);
    });

    test("the partly-off note counts on-demand tools as other tools", () => {
        const web = group("Web", [onDemand("a", 100), tool("b", { state: "off", reason: "turned_off" })]);
        expect(partlyOffNote(web)).toBe("1 other Web tool is turned off in settings");
    });

    test("a group on demand reads as on demand, and a mixed group reads as mixed", () => {
        expect(groupMenuValue(group("Docs", [onDemand("x", 1)], { canBeOnDemand: true }))).toBe("on_demand");
        expect(groupMenuValue(group("Docs", [tool("x"), onDemand("y", 1)], { canBeOnDemand: true }))).toBe("mixed");
    });
});

describe("barParts", () => {
    test("sent blocks largest first with the loaders among them, then the on-demand blocks", () => {
        const groups = [
            group("Arc", [tool("a", { estimatedTokens: 100 })]),
            group("Browser", [tool("b", { estimatedTokens: 200 }), onDemand("c", 300)], { canBeOnDemand: true }),
        ];
        const parts = barParts(groups, 150);
        expect(parts.map((part) => part.key)).toEqual(["sent:browser", "loading", "sent:arc", "waiting:browser"]);
        expect(parts.at(-1)).toMatchObject({ waiting: true, tokens: 300, groupKey: "browser" });
    });

    test("a group with both kinds has two blocks, and zero-token parts draw nothing", () => {
        const groups = [
            group("Mixed", [tool("a", { estimatedTokens: 0 }), onDemand("b", 40)], { canBeOnDemand: true }),
            group("Empty", [tool("c", { state: "off", reason: "ships_off" })]),
        ];
        expect(barParts(groups).map((part) => part.key)).toEqual(["waiting:mixed"]);
    });

    test("more than the cap per kind folds the rest into one block with no row", () => {
        const groups = Array.from({ length: BAR_BLOCK_CAP + 6 }, (_, index) => group(`G${index}`, [tool(`t${index}`, { estimatedTokens: 1000 - index })]));
        const parts = barParts(groups);
        expect(parts).toHaveLength(BAR_BLOCK_CAP);
        expect(parts.at(-1)).toMatchObject({ name: "7 more groups", tools: 7 });
        expect(parts.at(-1)?.groupKey).toBeUndefined();
    });

    test("labels say when loaded for on-demand blocks, and names show above a tenth of the bar", () => {
        const [sent, waiting] = barParts([group("Browser", [tool("a", { estimatedTokens: 200 }), onDemand("b", 300)], { canBeOnDemand: true })]);
        expect(partLabel(sent!)).toBe("Browser, 1 tool, about 200 tokens");
        expect(partLabel(waiting!)).toBe("Browser, 1 tool, about 300 tokens when loaded");
        expect(showsName(sent!, 500)).toBe(true);
        expect(showsName(sent!, 5_000)).toBe(false);
    });

    test("the shade fades by position and never goes below 38 percent", () => {
        expect(shadeDepth(0)).toBe(100);
        expect(shadeDepth(3)).toBe(73);
        expect(shadeDepth(60)).toBe(38);
    });
});

describe("first-load order", () => {
    const host = (groups: ToolSettingsGroup[]): ToolSettings => ({ groups, unknown: [], toolsOmitted: 0 });

    test("a group with tools on demand comes before an off group, largest first; groups with neither keep the host's order", () => {
        const off = group("Notes", [tool("n", { state: "off", reason: "ships_off" })]);
        const waiting = group("Browser", [onDemand("b", 300)], { canBeOnDemand: true });
        const sent = group("Arc", [tool("a", { estimatedTokens: 120 })]);
        const idle = group("Idle", []);
        const shown = inShownOrder(host([off, waiting, idle, sent]), undefined);
        expect(shown.groups.map((item) => item.key)).toEqual(["browser", "arc", "notes", "idle"]);
    });

    test("later lists keep the rows where they were", () => {
        const shown = host([group("Arc", [tool("a")]), group("Web", [tool("b")])]);
        const next = host([group("Web", [tool("b")]), group("Arc", [tool("a")])]);
        expect(inShownOrder(next, shown).groups.map((item) => item.key)).toEqual(["arc", "web"]);
    });
});
