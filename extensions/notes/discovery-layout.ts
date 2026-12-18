import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_DISCOVERY_LAYOUT, parseDiscoveryLayout, type DiscoveryLayout } from "./discovery-layout-values.ts";

export { DEFAULT_DISCOVERY_LAYOUT, parseDiscoveryLayout, type DiscoveryLayout } from "./discovery-layout-values.ts";

const FILE = "discovery-layout.json";
const MAX_BYTES = 1024;

// A missing, unreadable or invalid file means the defaults.
export function readDiscoveryLayout(profilePath: string): DiscoveryLayout {
    const path = join(profilePath, FILE);
    try {
        if (statSync(path).size > MAX_BYTES) throw new Error("Discovery layout file is too large");
        return parseDiscoveryLayout(JSON.parse(readFileSync(path, "utf8")));
    } catch {
        return { ...DEFAULT_DISCOVERY_LAYOUT };
    }
}

export function writeDiscoveryLayout(profilePath: string, layout: DiscoveryLayout): void {
    const content = JSON.stringify(parseDiscoveryLayout(layout));
    const path = join(profilePath, FILE);
    writeFileSync(`${path}.tmp`, content, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
}
