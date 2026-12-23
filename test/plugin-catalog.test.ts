import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PLUGIN_CATALOG, catalogPluginFolder } from "../clients/desktop/src/plugin-catalog.ts";
import { pluginListings, type PluginListing } from "../clients/ui/src/plugins/catalog.ts";
import gullListing from "./fixtures/gull-plugin/listing.json";
import { loadPluginPackage } from "../src/plugins/manifest.ts";

const OFFICIAL = join(import.meta.dir, "../official");
const FIXTURES = join(import.meta.dir, "fixtures");
const CARRIED = { gull: "gull" };
const TRANSPORT_LABELS: Record<string, string> = { "streamable-http": "Streamable HTTP" };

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
        const built = join(root, "plugins", "gull");
        const checkout = join(root, "official", "gull");
        for (const folder of [built, checkout]) {
            mkdirSync(folder, { recursive: true });
            writeFileSync(join(folder, "plugin.json"), "{}");
        }
        const roots = [join(root, "plugins"), join(root, "official")];
        expect(catalogPluginFolder("gull", roots, CARRIED)).toBe(built);

        rmSync(join(built, "plugin.json"));
        expect(catalogPluginFolder("gull", roots, CARRIED)).toBe(checkout);
    });
});

test("an unknown catalog id and an empty root list find nothing", () => {
    withRoot((root) => {
        const checkout = join(root, "official", "gull");
        mkdirSync(checkout, { recursive: true });
        writeFileSync(join(checkout, "plugin.json"), "{}");
        expect(catalogPluginFolder("tern", [join(root, "official")], CARRIED))
            .toBeUndefined();
        expect(catalogPluginFolder("gull", [], CARRIED)).toBeUndefined();
    });
});

test("a folder without a plugin manifest is not a catalog entry", () => {
    withRoot((root) => {
        mkdirSync(join(root, "plugins", "gull"), { recursive: true });
        expect(catalogPluginFolder("gull", [join(root, "plugins")], CARRIED))
            .toBeUndefined();
    });
});

function expectListingMatchesPackage(listing: PluginListing, folder: string): void {
    const read = (file: string) => JSON.parse(readFileSync(join(folder, file), "utf8"));
    const manifest = read("plugin.json");
    const servers: Record<string, { type: string; auth?: string }> = read("mcp.json").mcpServers;

    expect(loadPluginPackage(folder).install_name).toBe(listing.id);
    expect(listing.version).toBe(manifest.version);
    expect(listing.mcp).toEqual(Object.entries(servers).map(([name, server]) => (
        { name, transport: TRANSPORT_LABELS[server.type]!, signIn: server.auth === "oauth" }
    )));
    expect(listing.skills.map((skill) => skill.name).sort()).toEqual(readdirSync(join(folder, "skills")).sort());
}

test("every listed plugin has a bundled folder that agrees with its listing", () => {
    const bundled = Object.keys(PLUGIN_CATALOG).sort();
    const listed = pluginListings().map((listing) => listing.id).sort();
    expect(listed).toEqual(bundled);

    for (const listing of pluginListings()) {
        expectListingMatchesPackage(listing, join(OFFICIAL, PLUGIN_CATALOG[listing.id] ?? ""));
    }
});

test("this build lists and bundles no plugin", () => {
    expect(pluginListings()).toEqual([]);
    expect(PLUGIN_CATALOG).toEqual({});
    expect(catalogPluginFolder("gull-plugin", [FIXTURES])).toBeUndefined();
});

test("the Slack package is valid, unlisted and not bundled", () => {
    const folder = join(OFFICIAL, "slack");
    const listing = JSON.parse(readFileSync(join(folder, "listing.json"), "utf8")) as PluginListing;
    expectListingMatchesPackage(listing, folder);
    expect(pluginListings().map((listed) => listed.id)).not.toContain("slack");
    expect(Object.values(PLUGIN_CATALOG)).not.toContain("slack");
});

test("the fixture listing agrees with its package", () => {
    expectListingMatchesPackage(gullListing as PluginListing, join(FIXTURES, "gull-plugin"));
});
