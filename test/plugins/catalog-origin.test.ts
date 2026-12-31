import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pluginRecordState } from "../../clients/desktop/src/plugin-install/state-record.ts";
import { installPlugin, listPlugins, pluginStorePaths, setPluginEnabled } from "../../src/plugins/manager.ts";
import { AGENT_PLUGIN_SCHEMA } from "../../src/plugins/naming.ts";
import { readPluginRegistry } from "../../src/plugins/registry.ts";

let roots: string[] = [];

afterEach(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
    roots = [];
});

function setup(): { home: string; root: string } {
    const root = mkdtempSync(join(tmpdir(), "vera-plugin-origin-"));
    roots.push(root);
    const home = join(root, "home");
    mkdirSync(join(home, "machine"), { recursive: true });
    return { home, root };
}

function pluginFolder(parent: string): string {
    const folder = join(parent, "sea-chest");
    mkdirSync(join(folder, "skills", "plunder"), { recursive: true });
    writeFileSync(join(folder, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "sea-chest", version: "1.0.0" }));
    writeFileSync(join(folder, "skills", "plunder", "SKILL.md"), "---\nname: plunder\ndescription: >\n  Sail with it\n---\nSail.\n");
    return folder;
}

function stateOf(home: string) {
    const entry = listPlugins({ home }).plugins.find((plugin) => plugin.record.name === "sea-chest");
    if (entry === undefined) throw new Error("sea-chest is not installed");
    return { entry, state: pluginRecordState(entry, []) };
}

test("a catalog install keeps its origin across reload, disable and enable", () => {
    const { home, root } = setup();
    const bundle = pluginFolder(join(root, "bundle"));
    installPlugin(bundle, { home, catalog: "sea-chest" });

    expect(stateOf(home).entry.record.source.catalog).toBe("sea-chest");
    expect(stateOf(home).state.from_catalog).toBe(true);

    setPluginEnabled("sea-chest", false, { home });
    expect(stateOf(home).entry.record.enabled).toBe(false);
    expect(stateOf(home).state.from_catalog).toBe(true);

    setPluginEnabled("sea-chest", true, { home });
    expect(stateOf(home).entry.record.source.catalog).toBe("sea-chest");
    expect(stateOf(home).state.from_catalog).toBe(true);
});

test("a catalog install stays from_catalog after the bundled source folder is gone", () => {
    const { home, root } = setup();
    const bundle = pluginFolder(join(root, "Vera-old", "plugins"));
    installPlugin(bundle, { home, catalog: "sea-chest" });
    rmSync(join(root, "Vera-old"), { recursive: true, force: true });

    expect(stateOf(home).state.from_catalog).toBe(true);
});

test("a folder install of the same name is not from_catalog", () => {
    const { home, root } = setup();
    const folder = pluginFolder(join(root, "downloads"));
    installPlugin(folder, { home });

    expect(stateOf(home).entry.record.source.catalog).toBeUndefined();
    expect(stateOf(home).state.from_catalog).toBe(false);
});

test("a folder reinstall over a catalog install clears the catalog origin", () => {
    const { home, root } = setup();
    const folder = pluginFolder(join(root, "downloads"));
    installPlugin(folder, { home, catalog: "sea-chest" });
    expect(stateOf(home).state.from_catalog).toBe(true);

    installPlugin(folder, { home });

    expect(stateOf(home).entry.record.source.catalog).toBeUndefined();
    expect(stateOf(home).state.from_catalog).toBe(false);
});

test("the registry refuses an empty catalog id and keeps a valid one", () => {
    const { home, root } = setup();
    installPlugin(pluginFolder(join(root, "bundle")), { home, catalog: "sea-chest" });
    const registryPath = pluginStorePaths({ home }).registry_path;
    expect(readPluginRegistry(registryPath).plugins[0]?.source.catalog).toBe("sea-chest");

    const document = JSON.parse(readFileSync(registryPath, "utf8"));
    document.plugins[0].source.catalog = "";
    writeFileSync(registryPath, JSON.stringify(document));
    expect(() => readPluginRegistry(registryPath)).toThrow("source.catalog must be a non-empty string");
});
