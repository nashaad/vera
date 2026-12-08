import { expect, test } from "bun:test";
import { CATEGORIES, filterSources, sourceScope, sourceStatus, sourceWasLoaded } from "../../src/core-extensions/customize/model.ts";
import { sourceDocument } from "../../src/core-extensions/customize/view.ts";
import type { CustomizationSource } from "../../src/customize/types.ts";
import type { VeraClientContextSnapshot } from "../../src/sdk/context.ts";

const source: CustomizationSource = {
    id: "a", category: "agents", name: "notes-reader", description: "Find meeting notes",
    scope: "project", path: "/project/.vera/agents/notes-reader.md", content: "Read notes", editable: true,
    contextIds: ["agent:notes-reader"],
};
const measured: VeraClientContextSnapshot = {
    availability: "available", projection: {
        estimatedTokens: 20, components: [{
            id: "core.agent-instructions", kind: "prompt_contribution", owner: "core", source: "contextual",
            displayName: "Instructions", count: 1, estimatedTokens: 20,
            parts: [{ id: "agent:notes-reader", displayName: "notes-reader", scope: "agent", bytes: 10, estimatedTokens: 20 }],
        }],
    },
};

test("search matches separate terms across name, scope, and source path", () => {
    expect(sourceScope(source)).toBe("repo");
    expect(filterSources([source], "REPO meeting reader", "agents")).toEqual([source]);
    expect(filterSources([source], "PROJECT meeting reader", "agents")).toEqual([source]);
    expect(filterSources([source], "reader", "skills")).toEqual([]);
    expect(sourceDocument(source, "available")).toStartWith("Scope: repo\n");
});

test("search keeps raw scope searchable only for repo rows", () => {
    const userAgent: CustomizationSource = {
        ...source, id: "agents:lookout", scope: "user", plugin: "sea-chest",
        name: "lookout", description: "Watch the horizon",
        path: "/home/.vera/agents/lookout.md",
    };
    expect(sourceScope(userAgent)).toBe("plugin sea-chest");
    expect(filterSources([userAgent], "user", "agents")).toEqual([]);
    expect(filterSources([userAgent], "sea-chest", "agents")).toEqual([userAgent]);
});

test("catalog availability does not claim loading before a measurement", () => {
    expect(sourceWasLoaded(source, { availability: "unavailable" })).toBe(false);
    expect(sourceStatus(source, { availability: "unavailable" })).toContain("no measured request");
    expect(sourceWasLoaded(source, measured)).toBe(true);
    expect(sourceStatus(source, measured)).toBe("loaded in last measured request");
    expect(sourceStatus({ ...source, category: "skills", contextIds: [] }, measured)).toContain("individual loading not measured");
    expect(sourceStatus({ ...source, category: "skills", status: "disabled", contextIds: [] }, measured)).toBe("disabled by disabled_skills");
});


test("the TUI catalog has a Plugins section and reports plugin rows and labels", () => {
    expect(CATEGORIES).toContainEqual({ id: "plugins", name: "Plugins" });
    const plugin: CustomizationSource = {
        id: "plugins:sea-chest", category: "plugins", name: "sea-chest",
        description: "skills:1 agents:0 mcp:0", scope: "plugin",
        plugin: "sea-chest", content: "", editable: false, status: "enabled",
        contextIds: [],
    };
    expect(sourceStatus(plugin, { availability: "unavailable" })).toBe("enabled");
    expect(sourceStatus({ ...plugin, status: "disabled" }, { availability: "unavailable" }))
        .toBe("disabled");
    expect(filterSources([plugin], "sea-chest", "plugins")).toEqual([plugin]);

    const pluginSkill: CustomizationSource = {
        ...source, id: "skills:plunder", category: "skills", name: "plunder",
        scope: "plugin sea-chest", content: "Takes the cargo", editable: false,
        contextIds: [],
    };
    expect(filterSources([pluginSkill], "sea-chest", "skills")).toEqual([pluginSkill]);

    const pluginAgent: CustomizationSource = {
        ...source, id: "agents:lookout", category: "agents", name: "lookout",
        scope: "plugin", plugin: "sea-chest", content: "Watch the horizon",
        editable: false, contextIds: [],
    };
    expect(sourceScope(pluginAgent)).toBe("plugin sea-chest");
    expect(filterSources([pluginAgent], "sea-chest", "agents")).toEqual([pluginAgent]);
});

test("source previews keep the file out of the header and mark an empty file", () => {
    const header = sourceDocument({
        id: "instructions:/rules/crow.md", category: "instructions", name: "crow.md", description: "",
        scope: "user", path: "/rules/crow.md", editable: true, content: "Caw at dawn.\n", contextIds: [],
    }, "available");
    expect(header).toBe("Scope: user\n\nStatus: available\n\nSource: /rules/crow.md");
    expect(sourceDocument({
        id: "x", category: "instructions", name: "empty.md", description: "",
        scope: "user", path: "/rules/empty.md", editable: true, content: "", contextIds: [],
    }, "available")).toEndWith("(Empty file)");
});
