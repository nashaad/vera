import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { includedExtensions } from "../src/extensions/included.ts";
import { EXTENSION_MANIFEST_FILENAME } from "../src/extensions/manifest.ts";

interface PageFiles {
    readonly server?: string;
    readonly browser?: string;
}

// Missing pieces that would leave a dev desktop trial without pages or a window; each names its fix.
export function trialPreflight(root: string, electronBinary: string | undefined): string[] {
    const problems: string[] = [];
    if (!existsSync(join(root, "dist", "release", "annex", "index.html"))) {
        problems.push("The annex page is not built, so no extension page opens. Run: bun run pack:web");
    }
    if (electronBinary === undefined || !existsSync(electronBinary)) {
        problems.push("The Electron binary is missing. Run: bun install --cwd clients/desktop, then node clients/desktop/node_modules/electron/install.js");
    }
    for (const extension of includedExtensions()) {
        for (const page of pagesOf(extension.path)) {
            for (const file of [page.server, page.browser]) {
                if (file !== undefined && !existsSync(join(extension.path, file))) {
                    problems.push(`${extension.id ?? extension.path} names ${file}, which does not exist.`);
                }
            }
        }
    }
    return problems;
}

function pagesOf(directory: string): readonly PageFiles[] {
    try {
        const manifest = JSON.parse(readFileSync(join(directory, EXTENSION_MANIFEST_FILENAME), "utf8"));
        return Array.isArray(manifest?.contributes?.pages) ? manifest.contributes.pages : [];
    } catch {
        return [];
    }
}
