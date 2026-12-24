import { expect, test } from "bun:test";

import {
    pluginEditorPath,
    pluginExtensionOff,
    pluginFacts,
    pluginOff,
    pluginItems,
    pluginScope,
    pluginSheetMeta,
    seeMoreLabel,
    type PluginItem,
} from "../../clients/ui/src/plugins/items.ts";
import type { FolderCustomizationsAnswer } from "../../clients/ui/src/protocol/bridge.ts";
import type { DesktopExtensionEntry } from "../../clients/ui/src/protocol/extensions.ts";
import type { PluginInstallPreview } from "../../clients/ui/src/protocol/plugin-install.ts";
import { pluginRestartNotes } from "../../clients/ui/src/plugins/PluginInstallPreview.tsx";

test("plugin install preview names the restarts each part needs", () => {
    const preview: PluginInstallPreview = {
        name: "crow", source_path: "/work/crow", replaces: null,
        skills: ["sail"], agents: ["captain"],
        mcp: { servers: [], skipped: [], notes: [] }, mcp_enabled: true,
        host_extension_id: null, desktop_extension_id: null,
        needs_host_restart: false, needs_desktop_restart: false,
        ignored: [], warnings: [],
    };
    expect(pluginRestartNotes(preview)).toEqual([]);
    expect(pluginRestartNotes({ ...preview, needs_host_restart: true })).toEqual([
        "Vera reconnects once running chats finish.",
    ]);
    expect(pluginRestartNotes({ ...preview, needs_desktop_restart: true })).toEqual([
        "Reload desktop extensions or restart the app to load its desktop extension.",
    ]);
    expect(pluginRestartNotes({ ...preview, needs_host_restart: true, needs_desktop_restart: true })).toHaveLength(2);
});

const FOLDER = "/work";
const HOME = "/Users/nash";

const DEPLOY_SOURCE = {
    id: "skills:deploy",
    category: "skills" as const,
    name: "deploy",
    description: "Ship the service",
    scope: "project",
    path: `${FOLDER}/.vera/skills/deploy/SKILL.md`,
    content: "# Deploy",
    editable: true,
};

const READING: Pick<FolderCustomizationsAnswer, "skills" | "startsOn" | "agents" | "sources"> = {
    skills: [{ name: "deploy", description: "Ship the service", manualOnly: false }],
    startsOn: "vera",
    agents: [],
    sources: [
        DEPLOY_SOURCE,
        {
            id: "extensions:local-pack",
            category: "extensions",
            name: "local-pack",
            description: "An installed extension",
            scope: "user",
            path: `${HOME}/extensions/local-pack/vera.extension.json`,
            content: "",
            editable: false,
        },
    ],
};

function extension(
    id: string,
    overrides: Partial<DesktopExtensionEntry> = {},
): DesktopExtensionEntry {
    return {
        id,
        version: "1.0.0",
        themes: [],
        hasMain: false,
        hasCommands: false,
        hasUnavailableContributions: false,
        commands: [],
        menus: { appearance: [], theme: [], browser: [] },
        included: false,
        enabled: true,
        ...overrides,
    };
}

function item(overrides: Partial<PluginItem>): PluginItem {
    return {
        key: "skills:test",
        kind: "skills",
        name: "test",
        description: "",
        group: "Your home",
        failed: false,
        current: false,
        scope: "home",
        ...overrides,
    };
}

test("the three scopes take the host groups that have names on the page", () => {
    expect(pluginScope("This folder")).toBe("folder");
    expect(pluginScope("Your home")).toBe("home");
    expect(pluginScope("Extensions")).toBe("builtin");
    expect(pluginScope("Built in")).toBe("builtin");
    expect(pluginScope("Other")).toBe("builtin");
});

test("desktop extensions replace the host's extension rows and included ones stay out", () => {
    const items = pluginItems(READING, [], [
        extension("local-pack", { enabled: false, themes: ["Night"] }),
        extension("included.theme", { included: true }),
    ]);

    expect(items.map((entry) => entry.name)).toEqual(["deploy", "local-pack"]);
    const local = items.find((entry) => entry.name === "local-pack");
    expect(local?.scope).toBe("home");
    expect(local?.description).toBe("Adds the theme Night.");
    expect(local?.source?.path).toBe(`${HOME}/extensions/local-pack/vera.extension.json`);
    expect(local === undefined ? undefined : pluginExtensionOff(local)).toBe(true);
});

test("an extension held by a plugin shows once, as the plugin", () => {
    const held = extension("crow.pack", { themes: ["Crow Night"], plugin: "crow.pack" });
    const row = {
        id: "plugins:crow.pack", category: "plugins" as const, name: "crow.pack", description: "", about: "",
        scope: "plugin", path: `${HOME}/plugins/crow.pack`, content: "", editable: false,
    };
    const reading = { ...READING, skills: [], sources: [row] };
    const names = (items: readonly PluginItem[]) => items.map((item) => [item.kind, item.name, item.source?.about]);

    expect(names(pluginItems(reading, [], [held]))).toEqual([["plugins", "crow.pack", "Adds the theme Crow Night."]]);
    expect(names(pluginItems(reading, [], []))).toEqual([["plugins", "crow.pack", "An extension for Vera."]]);
    const described = { ...reading, sources: [{ ...row, about: "Crow themes." }] };
    expect(names(pluginItems(described, [], [held]))).toEqual([["plugins", "crow.pack", "Crow themes."]]);
    // Until the plugin's row is read, the extension keeps its own.
    expect(names(pluginItems({ ...reading, sources: [] }, [], [held]))).toEqual([["extensions", "crow.pack", undefined]]);
});

test("a configured host extension with no desktop entry keeps its own home row", () => {
    const items = pluginItems(READING, [], []);
    const hostRows = items.filter((entry) => entry.kind === "extensions");

    expect(hostRows.map((entry) => entry.name)).toEqual(["local-pack"]);
    const host = hostRows[0]!;
    expect(host.scope).toBe("home");
    expect(host.description).toBe("An installed extension");
    expect(host.source?.path).toBe(`${HOME}/extensions/local-pack/vera.extension.json`);
    expect(host.extension).toBeUndefined();
    expect(pluginOff(host)).toBe(false);
    expect(pluginSheetMeta(host)).toEqual(["On"]);
    expect(pluginFacts(host, "work")[0]).toEqual({
        label: "Location",
        value: `${HOME}/extensions/local-pack/vera.extension.json`,
        code: true,
        breaksAtSlash: true,
    });
});

test("a configured host extension the home turns off shows Off", () => {
    const disabled = {
        ...READING,
        sources: [{ ...READING.sources[1]!, status: "disabled" }],
    };
    const host = pluginItems(disabled, [], []).find((entry) => entry.kind === "extensions")!;

    expect(pluginOff(host)).toBe(true);
});

test("a skill from a configured host extension moves to Your home", () => {
    const reading = {
        ...READING,
        skills: [{ name: "packed", description: "Packed skill", manualOnly: false }],
        sources: [READING.sources[1]!, {
            id: "skills:packed",
            category: "skills" as const,
            name: "packed",
            description: "Packed skill",
            scope: "extension local-pack",
            path: `${HOME}/extensions/local-pack/skills/packed/SKILL.md`,
            content: "# Packed",
            editable: false,
        }],
    };
    const skill = pluginItems(reading, [], []).find((entry) => entry.name === "packed")!;

    expect(skill.scope).toBe("home");
    expect(skill.extensionId).toBe("local-pack");
});

test("a skill from an installed extension moves to Your home and names the extension", () => {
    const reading = {
        ...READING,
        skills: [{ name: "packed", description: "Packed skill", manualOnly: false }],
        sources: [{
            id: "skills:packed",
            category: "skills" as const,
            name: "packed",
            description: "Packed skill",
            scope: "extension local-pack",
            path: `${HOME}/extensions/local-pack/skills/packed/SKILL.md`,
            content: "# Packed",
            editable: false,
        }],
    };
    const items = pluginItems(reading, [], [extension("local-pack")]);
    const skill = items.find((entry) => entry.name === "packed")!;

    expect(skill.scope).toBe("home");
    expect(skill.extensionId).toBe("local-pack");
    expect(pluginSheetMeta(skill)).toEqual(["From local-pack"]);
    expect(pluginFacts(skill, "work")).toEqual([
        { label: "Location", value: `${HOME}/extensions/local-pack/skills/packed/SKILL.md`, code: true, breaksAtSlash: true },
        { label: "Scope", value: "Your home", code: false },
        { label: "Loads in", value: "Every folder", code: false },
        { label: "Command", value: "/packed", code: true },
        { label: "Files", value: "1", code: false },
    ]);
});

test("a skill from an extension included with Vera stays Built in", () => {
    const reading = {
        ...READING,
        skills: [{ name: "bundled-pack", description: "Bundled skill", manualOnly: false }],
        sources: [{
            id: "skills:bundled-pack",
            category: "skills" as const,
            name: "bundled-pack",
            description: "Bundled skill",
            scope: "extension included.pack",
            path: "/vera/skills/bundled-pack/SKILL.md",
            content: "# Bundled",
            editable: false,
        }],
    };
    const items = pluginItems(reading, [], [extension("included.pack", { included: true })]);
    const skill = items.find((entry) => entry.name === "bundled-pack")!;

    expect(skill.scope).toBe("builtin");
    expect(skill.extensionId).toBeUndefined();
    expect(pluginSheetMeta(skill)).toEqual(["Included with Vera"]);
    expect(pluginFacts(skill, "work").slice(1, 3)).toEqual([
        { label: "Scope", value: "Built in", code: false },
        { label: "Loads in", value: "Every folder", code: false },
    ]);
});

test("a bare extension scope and a skill with no source stay Built in", () => {
    const agents = pluginItems({
        ...READING,
        skills: [],
        agents: [{ name: "plan", description: "Plan the work", scope: "extension", writable: false }],
        sources: [],
    }, [], [extension("local-pack")]);
    const plan = agents.find((entry) => entry.name === "plan")!;

    expect(plan.scope).toBe("builtin");
    expect(pluginSheetMeta(plan)).toEqual(["Included with Vera"]);

    const orphans = pluginItems({
        ...READING,
        skills: [{ name: "orphan", description: "No source matched", manualOnly: false }],
        agents: [],
        sources: [],
    }, [], []);
    const orphan = orphans.find((entry) => entry.name === "orphan")!;

    expect(orphan.group).toBe("Other");
    expect(orphan.scope).toBe("builtin");
    expect(pluginSheetMeta(orphan)).toEqual(["Included with Vera"]);
});

test("plugin packages and their skills and agents stay visible and read-only", () => {
    const pluginPath = `${HOME}/plugins/crow`;
    const items = pluginItems({
        ...READING,
        skills: [{ name: "sail", description: "Sail", manualOnly: false, plugin: "crow" }],
        agents: [{ name: "captain", description: "Captain", scope: "plugin", writable: false, plugin: "crow" }],
        sources: [
            { id: "plugins:crow", category: "plugins", name: "crow", description: "1 skill, 1 agent", scope: "plugin", plugin: "crow", path: pluginPath, status: "enabled", content: "", editable: false },
            { id: "plugins:off", category: "plugins", name: "off", description: "1 skill", scope: "plugin", plugin: "off", path: `${HOME}/plugins/off`, status: "disabled", content: "", editable: false },
            { id: "skills:sail", category: "skills", name: "sail", description: "Sail", scope: "plugin crow", plugin: "crow", path: `${pluginPath}/SKILL.md`, content: "", editable: false },
            { id: "agents:captain", category: "agents", name: "captain", description: "Captain", scope: "plugin", plugin: "crow", path: `${pluginPath}/captain.md`, content: "", editable: false },
        ],
    }, [], []);

    for (const [name, kind] of [["crow", "plugins"], ["sail", "skills"], ["captain", "agents"]] as const) {
        const entry = items.find((candidate) => candidate.name === name)!;
        expect(entry.scope).toBe("home");
        expect(pluginEditorPath(entry)).toBeUndefined();
    }
    const plugin = items.find((entry) => entry.name === "crow")!;
    expect(plugin.pluginContents).toEqual({ skills: ["sail"], agents: ["captain"] });
    expect(pluginSheetMeta(plugin)).toEqual(["On"]);
    expect(pluginFacts(plugin, "work")).toEqual([
        { label: "Location", value: pluginPath, code: true, breaksAtSlash: true },
    ]);
    const off = items.find((entry) => entry.name === "off")!;
    expect(pluginOff(off)).toBe(true);
    expect(pluginSheetMeta(off)).toEqual(["Off"]);
    expect(off.pluginContents).toEqual({ skills: [], agents: [] });
    const skill = items.find((entry) => entry.name === "sail")!;
    const agent = items.find((entry) => entry.name === "captain")!;
    expect(pluginSheetMeta(skill)).toEqual(["From crow"]);
    expect(pluginEditorPath(pluginItems(READING, [], [])[0]!)).toBe(DEPLOY_SOURCE.path);
});

test("a skill the host marks disabled is off rather than loaded", () => {
    const reading = {
        ...READING,
        skills: [],
        sources: [{ ...DEPLOY_SOURCE, status: "disabled" }],
    };
    const items = pluginItems(reading, [], []);
    const skill = items.find((entry) => entry.name === "deploy")!;

    expect(pluginOff(skill)).toBe(true);
});

test("a failed extension that the window did not list becomes an Off home row", () => {
    const items = pluginItems(READING, [
        { extensionId: "broken-pack", message: "The manifest did not load." },
    ], [extension("local-pack")]);

    const broken = items.find((entry) => entry.name === "broken-pack");
    expect(broken?.scope).toBe("home");
    expect(broken?.failed).toBe(true);
    expect(broken?.description).toBe("The manifest did not load.");
});

test("the see-more line names one, two, or the rest", () => {
    expect(seeMoreLabel([])).toBeUndefined();
    expect(seeMoreLabel(["Night"])).toBe("See Night");
    expect(seeMoreLabel(["Night", "Dusk"])).toBe("See Night and Dusk");
    expect(seeMoreLabel(["Night", "Dusk", "Dawn", "Noon"])).toBe(
        "See Night, Dusk, and 2 more",
    );
});

test("the sheet facts follow the item's scope and the one file the host returned", () => {
    const items = pluginItems(READING, [], []);
    const skill = items.find((entry) => entry.name === "deploy")!;

    expect(pluginFacts(skill, "work")).toEqual([
        { label: "Location", value: `${FOLDER}/.vera/skills/deploy/SKILL.md`, code: true, breaksAtSlash: true },
        { label: "Scope", value: "work", code: false },
        { label: "Loads in", value: "work only", code: false },
        { label: "Command", value: "/deploy", code: true },
        { label: "Files", value: "1", code: false },
    ]);
    expect(pluginSheetMeta(skill)).toEqual(["By you"]);
});

test("a built-in row says so in its facts and sheet meta", () => {
    const builtin = item({
        key: "skills:bundled",
        name: "bundled",
        description: "Ships with Vera",
        group: "Built in",
        scope: "builtin",
    });

    expect(pluginFacts(builtin, "work")[0]).toEqual({
        label: "Location",
        value: "Included with Vera",
        code: false,
    });
    expect(pluginFacts(builtin, "work")[3]?.value).toBe("/bundled");
    expect(pluginSheetMeta(builtin)).toEqual(["Included with Vera"]);
});

test("a plugin's facts show its contents when it has any, and no state or parts", () => {
    const plugin = item({
        kind: "plugins",
        key: "plugins:tern-pack",
        name: "tern-pack",
        description: "skills:1 agents:0 mcp:1",
        source: {
            id: "plugins:tern-pack",
            category: "plugins",
            name: "tern-pack",
            description: "skills:1 agents:0 mcp:1",
            scope: "plugin",
            path: "/plugins/tern-pack",
            content: "",
            editable: false,
            contents: "1 skill, 1 connection",
        },
    });
    expect(pluginFacts(plugin, "work")).toEqual([
        { label: "Location", value: "/plugins/tern-pack", code: true, breaksAtSlash: true },
        { label: "Includes", value: "1 skill, 1 connection", code: false },
    ]);
    const bare = item({ ...plugin, source: { ...plugin.source!, contents: undefined } });
    expect(pluginFacts(bare, "work").map((fact) => fact.label)).toEqual(["Location"]);
});
