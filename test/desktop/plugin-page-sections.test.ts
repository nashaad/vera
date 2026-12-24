import { expect, test } from "bun:test";

import type { PluginListing } from "../../clients/ui/src/plugins/catalog.ts";
import {
    noMatchLine,
    pluginsTabSections,
    skillsTabSections,
    type PluginPageSection,
} from "../../clients/ui/src/plugins/sections.ts";
import type { PluginItem } from "../../clients/ui/src/plugins/items.ts";

const FOLDER = "/work";
const MISSING = "This folder no longer exists. Choose another one to see its skills.";
const NO_FOLDER_SKILLS = "No skills in this folder yet.";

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

function plugin(name: string, contents: { skills: string[]; agents: string[] }, description = "skills:0 agents:0 mcp:0"): PluginItem {
    return item({ kind: "plugins", name, description, pluginContents: contents, group: "Your home" });
}

function extension(name: string, scope: PluginItem["scope"] = "home"): PluginItem {
    return item({ kind: "extensions", name, description: `Adds ${name}.`, scope, group: scope === "builtin" ? "Built in" : "Your home" });
}

function skill(name: string, scope: PluginItem["scope"], description = `About ${name}`): PluginItem {
    return item({ kind: "skills", name, description, scope });
}

function listing(id: string, name: string, tagline: string): PluginListing {
    return {
        id, name, publisher: "Pub", tagline, description: "", category: "", version: "1", capabilities: [],
        app: { name: "", description: "" }, mcp: [], skills: [], prompts: [], links: {}, notice: "",
    };
}

function ids(section: PluginPageSection | undefined): string[] {
    return section?.rows.map((row) => row.name) ?? [];
}

function sectionIds(sections: readonly PluginPageSection[]): string[] {
    return sections.map((section) => section.id);
}

function find(sections: readonly PluginPageSection[], id: string): PluginPageSection | undefined {
    return sections.find((section) => section.id === id);
}

// Rule 1: the Plugins tab

test("@core the Plugins tab lists packages and installed extensions by shown name, ignoring case, and leaves out included extensions", () => {
    const items = [
        plugin("zeta", { skills: [], agents: [] }),
        extension("Beta"),
        extension("alpha"),
        extension("hidden", "builtin"),
        skill("nope", "home"),
    ];
    const sections = pluginsTabSections(items, [], "");

    expect(sectionIds(sections)).toEqual(["yours"]);
    expect(ids(find(sections, "yours"))).toEqual(["Alpha", "Beta", "Zeta"]);
    expect(find(sections, "yours")?.heading).toBeUndefined();
});

test("@core with catalog listings not yet installed, Yours is headed and Add to Vera holds the offers", () => {
    const items = [plugin("crow", { skills: ["sail"], agents: [] })];
    const listings = [listing("crow", "Crow", "Crow tagline"), listing("heron", "Heron", "Heron tagline")];
    const sections = pluginsTabSections(items, listings, "");

    expect(sectionIds(sections)).toEqual(["yours", "add"]);
    expect(find(sections, "yours")?.heading).toBe("Yours");
    expect(find(sections, "add")?.heading).toBe("Add to Vera");
    expect(ids(find(sections, "add"))).toEqual(["Heron"]);
});

test("the Add to Vera section and its heading go when every listing is installed, and the Yours heading goes with them", () => {
    const items = [plugin("crow", { skills: [], agents: [] })];
    const sections = pluginsTabSections(items, [listing("crow", "Crow", "t")], "");

    expect(sectionIds(sections)).toEqual(["yours"]);
    expect(find(sections, "yours")?.heading).toBeUndefined();
});

test("a Plugins tab with nothing in it returns no sections", () => {
    expect(pluginsTabSections([], [], "")).toEqual([]);
});

test("listing rows show the tagline as their description", () => {
    const sections = pluginsTabSections([], [listing("heron", "Heron", "Watches the marsh")], "");
    expect(find(sections, "add")?.rows[0]).toMatchObject({ type: "listing", description: "Watches the marsh" });
});

// Rule 2: the Skills tab

test("the Skills tab orders Yours, In folder, then Included with Vera, and leaves out empty Yours and Included", () => {
    const items = [
        skill("builtin-one", "builtin"),
        skill("folder-one", "folder"),
        skill("home-one", "home"),
    ];
    const sections = skillsTabSections(items, FOLDER, false, "");

    expect(sectionIds(sections)).toEqual(["yours", "folder", "included"]);
    expect(sections.map((section) => section.heading)).toEqual(["Yours", "In folder", "Included with Vera"]);
    expect(sections.every((section) => section.rows.length > 0)).toBe(true);

    const withoutHome = skillsTabSections(items.filter((entry) => entry.scope !== "home"), FOLDER, false, "");
    expect(sectionIds(withoutHome)).toEqual(["folder", "included"]);
    expect(sectionIds(skillsTabSections([skill("a", "folder")], FOLDER, false, ""))).toEqual(["folder"]);
});

test("In folder is returned empty with its line when a folder is chosen", () => {
    const sections = skillsTabSections([skill("home-one", "home")], FOLDER, false, "");
    const folder = find(sections, "folder");

    expect(folder?.rows).toEqual([]);
    expect(folder?.emptyLine).toBe(NO_FOLDER_SKILLS);
    expect(folder?.heading).toBe("In folder");
});

test("In folder is not returned when no folder is chosen and it is empty", () => {
    expect(sectionIds(skillsTabSections([skill("home-one", "home")], undefined, false, ""))).toEqual(["yours"]);
});

test("Skills from the user's plugins and extensions count as Yours", () => {
    const packed = item({ kind: "skills", name: "packed", scope: "home", extensionId: "local-pack" });
    const sections = skillsTabSections([packed], FOLDER, false, "");
    expect(ids(find(sections, "yours"))).toEqual(["Packed"]);
});

// Folder missing

test("a folder that no longer exists shows its line and no rows", () => {
    const sections = skillsTabSections([skill("home-one", "home")], FOLDER, true, "");
    const folder = find(sections, "folder");

    expect(folder?.rows).toEqual([]);
    expect(folder?.emptyLine).toBe(MISSING);
    expect(ids(find(sections, "yours"))).toEqual(["Home One"]);
});

test("a folder that no longer exists is left out while searching", () => {
    const sections = skillsTabSections([skill("home-one", "home")], FOLDER, true, "home");
    expect(sectionIds(sections)).toEqual(["yours"]);
});

test("a chosen folder that exists and holds no skills shows the empty line, not the missing one", () => {
    const folder = find(skillsTabSections([], FOLDER, false, ""), "folder");
    expect(folder?.emptyLine).toBe(NO_FOLDER_SKILLS);
});

test("no folder chosen never reports a missing folder", () => {
    expect(sectionIds(skillsTabSections([], undefined, false, ""))).toEqual([]);
});

// Rule 3: search

test("a search matches shown name and description, ignoring case", () => {
    const items = [skill("Deploy", "home", "Ship it"), skill("notes", "home", "Write DEPLOY notes")];
    const sections = skillsTabSections(items, undefined, false, "  deploy  ");

    expect(ids(find(sections, "yours"))).toEqual(["Deploy", "Notes"]);
});

test("spaces only is no search", () => {
    const items = [skill("a", "home"), skill("b", "home")];
    expect(ids(find(skillsTabSections(items, undefined, false, "   "), "yours"))).toEqual(["A", "B"]);
});

test("while searching, sections with no match are left out, In folder included", () => {
    const items = [skill("alpha", "home"), skill("beta", "builtin")];
    const sections = skillsTabSections(items, FOLDER, false, "alpha");

    expect(sectionIds(sections)).toEqual(["yours"]);
});

test("while searching, the Plugins tab keeps only the matching sections", () => {
    const sections = pluginsTabSections([plugin("crow", { skills: [], agents: [] })], [listing("heron", "Heron", "marsh")], "crow");
    expect(sectionIds(sections)).toEqual(["yours"]);
    expect(ids(find(sections, "yours"))).toEqual(["Crow"]);
});

test("a search with no match gives no sections and the no-match line", () => {
    const sections = skillsTabSections([skill("alpha", "home")], FOLDER, false, "  zzz ");

    expect(sections).toEqual([]);
    expect(noMatchLine("  zzz ", sections)).toBe("Nothing matches “zzz”.");
});

test("the no-match line is absent without a search or when something matches", () => {
    const sections = skillsTabSections([skill("alpha", "home")], FOLDER, false, "");
    expect(noMatchLine("", sections)).toBeUndefined();
    expect(noMatchLine("alp", skillsTabSections([skill("alpha", "home")], FOLDER, false, "alp"))).toBeUndefined();
});

// Rule 4: six rows

test("a section shows six rows and says it can expand when it holds more", () => {
    const items = Array.from({ length: 7 }, (_, index) => skill(`s${index}`, "home"));
    const section = find(skillsTabSections(items, undefined, false, ""), "yours");

    expect(section?.rows).toHaveLength(6);
    expect(section?.canExpand).toBe(true);
});

test("six rows or fewer do not expand", () => {
    const items = Array.from({ length: 6 }, (_, index) => skill(`s${index}`, "home"));
    const section = find(skillsTabSections(items, undefined, false, ""), "yours");

    expect(section?.rows).toHaveLength(6);
    expect(section?.canExpand).toBe(false);
});

test("an opened section shows every row", () => {
    const items = Array.from({ length: 8 }, (_, index) => skill(`s${index}`, "home"));
    const section = find(skillsTabSections(items, undefined, false, "", new Set(["yours"])), "yours");

    expect(section?.rows).toHaveLength(8);
});

test("while searching, every match shows and nothing expands", () => {
    const items = Array.from({ length: 8 }, (_, index) => skill(`match-${index}`, "home"));
    const section = find(skillsTabSections(items, undefined, false, "match"), "yours");

    expect(section?.rows).toHaveLength(8);
    expect(section?.canExpand).toBe(false);
});

test("the Plugins tab limits its sections the same way", () => {
    const listings = Array.from({ length: 7 }, (_, index) => listing(`l${index}`, `Offer ${index}`, "t"));
    const add = find(pluginsTabSections([], listings, ""), "add");

    expect(add?.rows).toHaveLength(6);
    expect(add?.canExpand).toBe(true);
});

// Rule 5: row text

test("a plugin row shows what the plugin says about itself, never the summary counts", () => {
    const crow = plugin("crow", { skills: ["sail"], agents: [] }, "skills:1 agents:0 mcp:0");
    const source = { id: "plugins:crow", category: "plugins", name: "crow", description: crow.description, about: "Sails the ship.", scope: "plugin", content: "", editable: false } as const;

    expect(find(pluginsTabSections([{ ...crow, source }], [], ""), "yours")?.rows[0]?.description).toBe("Sails the ship.");
    expect(find(pluginsTabSections([crow], [], ""), "yours")?.rows[0]?.description).toBe("");
});

test("a skill row shows its own description", () => {
    const row = find(skillsTabSections([skill("deploy", "home", "Ship the service")], undefined, false, ""), "yours")?.rows[0];
    expect(row).toMatchObject({ name: "Deploy", description: "Ship the service" });
});
