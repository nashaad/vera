import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    ONE_WAY_MIGRATIONS,
    homeLayoutMigration,
    pluginStoreMigration,
} from "../../src/migration/index.ts";

const directories: string[] = [];

afterEach(() => {
    for (const directory of directories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function home(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-migration-index-"));
    directories.push(directory);
    return directory;
}

test("every tracked migration has a unique id, a summary and a known trigger", () => {
    const ids = ONE_WAY_MIGRATIONS.map((migration) => migration.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const migration of ONE_WAY_MIGRATIONS) {
        expect(migration.summary.length).toBeGreaterThan(0);
        expect(["command", "host-start", "desktop-start"]).toContain(migration.trigger);
    }
    expect(ids).toEqual(["home-layout", "plugin-store", "desktop-themes"]);
});

test("the index records the desktop theme move without running it", () => {
    const themes = ONE_WAY_MIGRATIONS.find((migration) => migration.id === "desktop-themes");

    expect(themes?.trigger).toBe("desktop-start");
    expect(themes !== undefined && "run" in themes).toBe(false);
});

test("the home lift reports a profiles home and clears after migration", async () => {
    const directory = home();
    mkdirSync(join(directory, "profiles", "default"), { recursive: true });
    writeFileSync(join(directory, "profiles", "default", "config.json"), "{}");

    expect(homeLayoutMigration.pending(directory)).toBe(true);

    const migrated = await homeLayoutMigration.run(directory);

    expect(migrated.status).toBe("migrated");
    expect(existsSync(join(directory, "config.json"))).toBe(true);
    expect(homeLayoutMigration.pending(directory)).toBe(false);

    const rolledBack = await homeLayoutMigration.rollback!(directory);

    expect(rolledBack.status).toBe("rolled_back");
    expect(existsSync(join(directory, "profiles", "default", "config.json"))).toBe(true);
});

test("the plugin store move reports the legacy store and leaves its marker", async () => {
    const directory = home();
    const legacy = join(directory, "extensions", "legacy");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "vera.extension.json"), JSON.stringify({
        id: "legacy",
        version: "1.0.0",
        sdk: "1",
        entrypoint: "extension.ts",
        capabilities: ["commands.register"],
    }));
    writeFileSync(join(legacy, "extension.ts"), "export function activate() {}\n");

    expect(pluginStoreMigration.pending(directory)).toBe(true);

    const outcome = await pluginStoreMigration.run(directory);

    expect(outcome.report.migrated).toEqual(["host legacy -> legacy"]);
    expect(pluginStoreMigration.pending(directory)).toBe(false);
    expect(existsSync(join(directory, "extensions.pre-plugins"))).toBe(true);
});
