import { existsSync } from "node:fs";
import { join } from "node:path";

import type { HomeMigrationResult } from "../home-migration.ts";
import { hasLegacyExtensionStores } from "../plugins/migrate-startup.ts";
import type { PluginMigrationOutcome } from "../plugins/migrate.ts";

/** An older stored layout that Vera moves off on its own. */
export interface TrackedMigration {
    readonly id: string;
    readonly summary: string;
    /** Where Vera runs it without a person naming it. */
    readonly trigger: "command" | "host-start" | "desktop-start";
}

/** A move the index can run. `pending` is true while the older layout is on disk. */
export interface OneWayMigration<Result> extends TrackedMigration {
    readonly trigger: "command" | "host-start";
    readonly pending: (home: string) => boolean;
    readonly run: (home: string) => Promise<Result>;
    /** Present when the move can be undone from its receipt or backup. */
    readonly rollback?: (home: string) => Promise<Result>;
}

export const homeLayoutMigration: OneWayMigration<HomeMigrationResult> = {
    id: "home-layout",
    summary:
        "Lifts profiles/default into the home root, keeping the other profiles"
        + " and unknown entries in the backup.",
    trigger: "command",
    pending: (home) => existsSync(join(home, "profiles")),
    run: async (home) => (await import("../home-migration.ts")).migrateHome(home),
    rollback: rollbackHomeLayout,
};

export const pluginStoreMigration: OneWayMigration<PluginMigrationOutcome> = {
    id: "plugin-store",
    summary:
        "Copies legacy host and desktop extensions into plugin packages and"
        + " renames the old stores with a .pre-plugins suffix.",
    trigger: "host-start",
    pending: hasLegacyExtensionStores,
    run: async (home) => (await import("../plugins/migrate.ts")).migratePluginsIn(home),
};

// The desktop runs this at window start with its own extension store, so the
// index records the move and leaves the runner in clients/desktop.
export const desktopThemeMigration: TrackedMigration = {
    id: "desktop-themes",
    summary: "Installs themes saved under machine/desktop/themes as imported.<slug> extensions.",
    trigger: "desktop-start",
};

export const ONE_WAY_MIGRATIONS: readonly TrackedMigration[] = [
    homeLayoutMigration,
    pluginStoreMigration,
    desktopThemeMigration,
];

/** Undoes the home lift from its receipt and backup. */
export async function rollbackHomeLayout(home: string): Promise<HomeMigrationResult> {
    return (await import("../home-migration.ts")).rollbackHomeMigration(home);
}
