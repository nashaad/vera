import { existsSync } from "node:fs";
import { join } from "node:path";

// The plugin packages this build carries, by catalog id, each as its folder
// name under `official`. Each one is bundled by the desktop build and listed
// in the app. A catalog id never becomes an arbitrary path, so a malformed id
// cannot reach the filesystem.
export const PLUGIN_CATALOG: Readonly<Record<string, string>> = {};

/**
 * The folder holding a catalog plugin, from the first root that carries it.
 * A packaged app ships the plugin beside the build; a checkout has it under
 * `official`.
 */
export function catalogPluginFolder(
    id: string,
    roots: readonly string[],
    catalog: Readonly<Record<string, string>> = PLUGIN_CATALOG,
): string | undefined {
    const name = catalog[id];
    if (name === undefined) return undefined;
    for (const root of roots) {
        const folder = join(root, name);
        if (existsSync(join(folder, "plugin.json"))) return folder;
    }
    return undefined;
}
