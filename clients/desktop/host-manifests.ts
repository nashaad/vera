import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

export function copyHostManifests(source: string, destination: string): void {
    let count = 0;
    for (const entry of readdirSync(source, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const manifest = join(source, entry.name, "vera.extension.json");
        if (!existsSync(manifest)) continue;
        const folder = join(destination, entry.name);
        mkdirSync(folder, { recursive: true });
        copyFileSync(manifest, join(folder, "vera.extension.json"));
        count++;
    }
    if (count === 0) throw new Error(`Desktop build found no extension manifests in ${source}`);
}
