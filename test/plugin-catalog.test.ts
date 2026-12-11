import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { catalogPluginFolder } from "../clients/desktop/src/plugin-catalog.ts";

function withRoot(run: (root: string) => void): void {
    const root = mkdtempSync(join(tmpdir(), "vera-plugin-catalog-"));
    try {
        run(root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

test("the built package wins over a checkout", () => {
    withRoot((root) => {
        const built = join(root, "plugins", "slack");
        const checkout = join(root, "examples", "plugins", "slack");
        for (const folder of [built, checkout]) {
            mkdirSync(folder, { recursive: true });
            writeFileSync(join(folder, "plugin.json"), "{}");
        }
        const roots = [join(root, "plugins"), join(root, "examples", "plugins")];
        expect(catalogPluginFolder("slack", roots)).toBe(built);

        rmSync(join(built, "plugin.json"));
        expect(catalogPluginFolder("slack", roots)).toBe(checkout);
    });
});

test("an unknown catalog id and an empty root list find nothing", () => {
    withRoot((root) => {
        const checkout = join(root, "examples", "plugins", "slack");
        mkdirSync(checkout, { recursive: true });
        writeFileSync(join(checkout, "plugin.json"), "{}");
        expect(catalogPluginFolder("github", [join(root, "examples", "plugins")]))
            .toBeUndefined();
        expect(catalogPluginFolder("slack", [])).toBeUndefined();
    });
});

test("a folder without a plugin manifest is not a catalog entry", () => {
    withRoot((root) => {
        mkdirSync(join(root, "plugins", "slack"), { recursive: true });
        expect(catalogPluginFolder("slack", [join(root, "plugins")]))
            .toBeUndefined();
    });
});
