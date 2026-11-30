import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { builtInTuiThemesPath, loadBuiltInTuiThemes } from "../../clients/tui/theme.ts";
import { startClientExtensionRegistry } from "../../src/extensions/client-registry.ts";

test("@core an invalid Windows bundle URL resolves the release catalog or falls back in a checkout", () => {
    const release = mkdtempSync(join(tmpdir(), "vera-theme-release-"));
    try {
        mkdirSync(join(release, "config"));
        copyFileSync(resolve(import.meta.dir, "../../config/tui-themes.json"), join(release, "config", "tui-themes.json"));
        const url = new URL("file:///config/tui-themes.json");
        const windowsPath = (value: URL) => fileURLToPath(value, { windows: true });
        const releasePath = builtInTuiThemesPath(url, windowsPath, (source, relative) => {
            expect(source).toBe("");
            expect(relative).toBe("config/tui-themes.json");
            return join(release, relative);
        });
        const shipped = loadBuiltInTuiThemes(releasePath);
        expect(shipped.problems).toEqual([]);
        expect(shipped.entries.map((entry) => entry.name)).toEqual(loadBuiltInTuiThemes().entries.map((entry) => entry.name));
        const checkoutPath = builtInTuiThemesPath(url, windowsPath, (source) => source);
        const checkout = loadBuiltInTuiThemes(checkoutPath);
        expect(checkout.entries.map((entry) => entry.name)).toEqual(["orng"]);
        expect(checkout.problems).toHaveLength(1);
    } finally {
        rmSync(release, { recursive: true, force: true });
    }
});

test("@core bundled diff extension loads through the client registry", async () => {
    const failures: string[] = [];
    const registry = await startClientExtensionRegistry({
        extensions: [{ path: resolve(import.meta.dir, "../../extensions/diff"), enabled: true, config: null }],
        preferences: { async get() { return undefined; }, async set() {}, async delete() {} },
        modelSettings: { current() { return undefined; }, async update() { return { status: "rejected", reason: "invalid" }; }, subscribe() { return () => {}; } },
        picker: { async request() { return { outcome: "cancelled" }; } },
        notice: { post() {} },
        onFailure(failure) { failures.push(failure.message); },
    });
    try {
        expect(failures).toEqual([]);
        expect(registry.loadedExtensionIds()).toContain("vera.diff");
    } finally {
        await registry.close();
    }
});
