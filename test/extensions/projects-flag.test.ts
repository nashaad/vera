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

const DISABLED = ["vera.projects"];

test("@core host extension configs include vera.projects unless it is disabled", () => {
    const plugins = emptyPluginSnapshot();
    expect(ids(hostExtensionConfigs({ disabled_included_extensions: [], extensions: [] }, plugins))).toContain(PROJECTS);
    expect(ids(hostExtensionConfigs({ disabled_included_extensions: DISABLED, extensions: [] }, plugins))).not.toContain(PROJECTS);
});

test("@core an explicit config entry for the projects folder follows disabled_included_extensions", () => {
    const plugins = emptyPluginSnapshot();
    const explicit = [{ path: PROJECTS_FOLDER, enabled: true, config: {} }];
    expect(ids(hostExtensionConfigs({ disabled_included_extensions: [], extensions: explicit }, plugins))).toContain(PROJECTS);
    expect(ids(hostExtensionConfigs({ disabled_included_extensions: DISABLED, extensions: explicit }, plugins))).not.toContain(PROJECTS);
});

test("@core VERA_EXTENSIONS pointing at the projects folder follows disabled_included_extensions through loadVeraConfig", () => {
    const home = freshHome();
    const path = join(home, "config.json");
    process.env.VERA_EXTENSIONS = PROJECTS_FOLDER;
    const plugins = emptyPluginSnapshot();

    writeFileSync(path, JSON.stringify({ schema_version: 1, model: "anthropic/example-model" }));
    expect(ids(hostExtensionConfigs(loadVeraConfig({ path }), plugins))).toContain(PROJECTS);

    writeFileSync(path, JSON.stringify({
        schema_version: 1,
        model: "anthropic/example-model",
        disabled_included_extensions: DISABLED,
    }));
    expect(ids(hostExtensionConfigs(loadVeraConfig({ path }), plugins))).not.toContain(PROJECTS);
});

test("@core a registry with vera.projects disabled creates no Projects state, and otherwise loads the extension", async () => {
    const home = freshHome();
    const offRegistry = await startExtensionRegistry({
        extensions: includedExtensionConfigs({ disabled_included_extensions: DISABLED }),
    });
    try {
        expect(offRegistry.extensionIds()).not.toContain(PROJECTS);
    } finally {
        await offRegistry.close();
    }
    expect(existsSync(extensionDataDirectoryIn(home, PROJECTS))).toBe(false);
    expect(existsSync(join(veraRuntimeDirectoryIn(home), "project-context"))).toBe(false);

    const onRegistry = await startExtensionRegistry({ extensions: includedExtensionConfigs({}) });
    try {
        expect(onRegistry.extensionIds()).toContain(PROJECTS);
    } finally {
        await onRegistry.close();
    }
});
