import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { includedExtensionConfigs } from "../../src/extensions/included.ts";
import { hostExtensionConfigs } from "../../src/extensions/host-set.ts";
import { loadExtensionManifest } from "../../src/extensions/manifest.ts";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";
import { loadVeraConfig } from "../../src/config.ts";
import { emptyPluginSnapshot } from "../../src/plugins/catalog.ts";
import { extensionDataDirectoryIn, veraRuntimeDirectoryIn } from "../../src/profile-paths.ts";

const PROJECTS = "vera.projects";
const PROJECTS_FOLDER = fileURLToPath(new URL("../../extensions/projects", import.meta.url));
const homes: string[] = [];
const previousHome = process.env.VERA_HOME;
const previousExtensions = process.env.VERA_EXTENSIONS;

function ids(entries: readonly { readonly path: string }[]): string[] {
    return entries.map((entry) => loadExtensionManifest(entry.path).manifest.id);
}

function freshHome(): string {
    const home = mkdtempSync(join(tmpdir(), "projects-flag-"));
    homes.push(home);
    process.env.VERA_HOME = home;
    return home;
}

afterEach(() => {
    if (previousHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = previousHome;
    if (previousExtensions === undefined) delete process.env.VERA_EXTENSIONS;
    else process.env.VERA_EXTENSIONS = previousExtensions;
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

test("@core host extension configs leave vera.projects out unless experimental.projects is true", () => {
    const plugins = emptyPluginSnapshot();
    expect(ids(hostExtensionConfigs({ disabled_included_extensions: [], extensions: [] }, plugins))).not.toContain(PROJECTS);
    expect(ids(hostExtensionConfigs({ disabled_included_extensions: [], extensions: [], experimental: { projects: false } }, plugins))).not.toContain(PROJECTS);
    expect(ids(hostExtensionConfigs({ disabled_included_extensions: [], extensions: [], experimental: { projects: true } }, plugins))).toContain(PROJECTS);
});

test("@core an explicit config entry for the projects folder follows the Projects flag", () => {
    const plugins = emptyPluginSnapshot();
    const explicit = [{ path: PROJECTS_FOLDER, enabled: true, config: {} }];
    expect(ids(hostExtensionConfigs({ disabled_included_extensions: [], extensions: explicit }, plugins))).not.toContain(PROJECTS);
    expect(ids(hostExtensionConfigs({
        disabled_included_extensions: [],
        extensions: explicit,
        experimental: { projects: true },
    }, plugins))).toContain(PROJECTS);
});

test("@core VERA_EXTENSIONS pointing at the projects folder follows the Projects flag through loadVeraConfig", () => {
    const home = freshHome();
    const path = join(home, "config.json");
    process.env.VERA_EXTENSIONS = PROJECTS_FOLDER;
    const plugins = emptyPluginSnapshot();

    writeFileSync(path, JSON.stringify({ schema_version: 1, model: "anthropic/example-model" }));
    const off = loadVeraConfig({ path });
    expect(ids(hostExtensionConfigs(off, plugins))).not.toContain(PROJECTS);

    writeFileSync(path, JSON.stringify({
        schema_version: 1,
        model: "anthropic/example-model",
        experimental: { projects: true },
    }));
    const on = loadVeraConfig({ path });
    expect(ids(hostExtensionConfigs(on, plugins))).toContain(PROJECTS);
});

test("@core a registry started with the Projects flag off creates no Projects state, and with it on loads the extension", async () => {
    const home = freshHome();
    const offRegistry = await startExtensionRegistry({ extensions: includedExtensionConfigs({}) });
    try {
        expect(offRegistry.extensionIds()).not.toContain(PROJECTS);
    } finally {
        await offRegistry.close();
    }
    expect(existsSync(extensionDataDirectoryIn(home, PROJECTS))).toBe(false);
    expect(existsSync(join(veraRuntimeDirectoryIn(home), "project-context"))).toBe(false);

    const onRegistry = await startExtensionRegistry({
        extensions: includedExtensionConfigs({ experimental: { projects: true } }),
    });
    try {
        expect(onRegistry.extensionIds()).toContain(PROJECTS);
    } finally {
        await onRegistry.close();
    }
});
