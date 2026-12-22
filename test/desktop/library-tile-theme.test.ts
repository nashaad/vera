import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { applyTheme } from "../../clients/ui/src/theme/apply.ts";
import type { ThemeRoot } from "../../clients/ui/src/theme/apply.ts";
import { parseImportedSummary } from "../../clients/ui/src/theme/imported.ts";
import libraryTilePalette from "../../clients/ui/src/theme/library-tile-palette.json";

function fakeRoot(): { root: ThemeRoot; values: Map<string, string> } {
    const values = new Map<string, string>();
    const root: ThemeRoot = {
        setAttribute(): void {},
        style: { setProperty: (name: string, value: string): void => void values.set(name, value) },
    };
    return { root, values };
}

test("@core a built-in theme gets the tile palette of its color scheme", () => {
    const dark = fakeRoot();
    applyTheme("dark", dark.root);
    expect(dark.values.get("--vera-library-tile-0")).toBe(libraryTilePalette.dark.fill[0]!);
    expect(dark.values.get("--vera-library-tile-ink-5")).toBe(libraryTilePalette.dark.ink[5]!);
    const light = fakeRoot();
    applyTheme("light", light.root);
    expect(light.values.get("--vera-library-tile-0")).toBe(libraryTilePalette.light.fill[0]!);
});

test("@core a published theme file with no tile colors still loads", () => {
    const file = join(import.meta.dir, "..", "..", "catalog", "extensions", "vera.onyx", "themes", "onyx.json");
    const parsed = parseImportedSummary(JSON.parse(readFileSync(file, "utf8")));
    expect(parsed?.slug).toBe("onyx");
    expect(Object.keys(parsed?.colors ?? {}).some((token) => token.startsWith("library-tile"))).toBe(false);
});
