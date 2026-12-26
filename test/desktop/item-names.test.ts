import { describe, expect, test } from "bun:test";

import { itemName } from "../../clients/ui/src/plugins/itemNames.ts";
import { pluginName, type PluginItem } from "../../clients/ui/src/plugins/items.ts";
import { skillsTabSections } from "../../clients/ui/src/plugins/sections.ts";

function item(overrides: Partial<PluginItem>): PluginItem {
    return {
        key: `${overrides.kind ?? "skills"}:${overrides.name ?? "x"}`,
        kind: "skills",
        name: "x",
        description: "",
        group: "Your home",
        failed: false,
        current: false,
        scope: "home",
        ...overrides,
    };
}

describe("itemName", () => {
    test("an id becomes capitalised words", () => {
        expect(itemName("release-notes")).toBe("Release Notes");
        expect(itemName("word_count")).toBe("Word Count");
        expect(itemName("weekly.review")).toBe("Weekly Review");
    });

    test("a leading vera. is dropped", () => {
        expect(itemName("vera.arc-health")).toBe("Arc Health");
    });

    test("words capitals cannot derive keep their known spelling", () => {
        expect(itemName("deepwiki")).toBe("DeepWiki");
        expect(itemName("github-sync")).toBe("GitHub Sync");
        expect(itemName("vscode-theme")).toBe("VS Code Theme");
        expect(itemName("mcp-bridge")).toBe("MCP Bridge");
        expect(itemName("html-preview")).toBe("HTML Preview");
        expect(itemName("btw")).toBe("BTW");
        expect(itemName("api-keys")).toBe("API Keys");
        expect(itemName("ui-kit")).toBe("UI Kit");
    });

    test("a name that is not id-shaped comes back unchanged", () => {
        expect(itemName("Release Notes")).toBe("Release Notes");
        expect(itemName("Google Drive")).toBe("Google Drive");
        expect(itemName("Acme_Sync")).toBe("Acme_Sync");
    });
});

describe("pluginName", () => {
    test("an instruction file keeps its file name", () => {
        expect(pluginName(item({ kind: "instructions", name: "/work/notes/AGENTS.md" }))).toBe("AGENTS.md");
        expect(pluginName(item({ kind: "instructions", name: "/work/notes/house-style.md" }))).toBe("house-style.md");
    });

    test("other items show their readable name", () => {
        expect(pluginName(item({ kind: "skills", name: "release-notes" }))).toBe("Release Notes");
    });
});

describe("skill rows", () => {
    const names = (query: string, items: PluginItem[]): string[] =>
        skillsTabSections(items, undefined, false, query).flatMap((section) => section.rows.map((row) => row.name));

    test("rows sort by the name they show", () => {
        const items = [
            item({ name: "zeta-report" }),
            item({ name: "alpha-notes" }),
            item({ name: "mid-cycle" }),
        ];
        expect(names("", items)).toEqual(["Alpha Notes", "Mid Cycle", "Zeta Report"]);
    });

    test("a search finds the shown name, the raw id and the description", () => {
        const items = [
            item({ name: "release-notes" }),
            item({ name: "standup", description: "Daily notes" }),
        ];
        expect(names("Release", items)).toEqual(["Release Notes"]);
        expect(names("release-notes", items)).toEqual(["Release Notes"]);
        expect(names("daily", items)).toEqual(["Standup"]);
    });
});
