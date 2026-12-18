import { existsSync } from "node:fs";
import { join } from "node:path";

// The packages this build can install. A catalog id never becomes an
// arbitrary path, so a malformed id cannot reach the filesystem.
export const PLUGIN_CATALOG: Readonly<Record<string, string>> = {
    slack: "slack",
    deepwiki: "deepwiki",
};

/**
 * The folder holding a catalog plugin, from the first root that carries it.
 * A packaged app ships the plugin beside the build; a checkout has it under
 * `examples/plugins`.
 */
export function catalogPluginFolder(
    id: string,
    roots: readonly string[],
): string | undefined {
    const name = PLUGIN_CATALOG[id];
    if (name === undefined) return undefined;
    for (const root of roots) {
        const folder = join(root, name);
        if (existsSync(join(folder, "plugin.json"))) return folder;
    }
    return undefined;
}
