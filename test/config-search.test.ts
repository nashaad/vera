import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadVeraConfig, searchSkipFoldersInvalid, searchSkipFoldersOf, searchToolOptionsOf, updateVeraConfigDefaults } from "../src/config.ts";
import { defaultSearchSkipFolders, effectiveSearchSkipFolders } from "../src/search-config.ts";
import { searchFoldersFromOptions, waitForSearchSkips } from "../src/tools/search-folders.ts";

test("@core effective search folders agree between config and planner", async () => {
    const home = mkdtempSync(join(tmpdir(), "crow-effective-"));
    const previousHome = process.env.HOME;
    const previousProfile = process.env.USERPROFILE;
    try {
        process.env.HOME = home;
        process.env.USERPROFILE = home;
        mkdirSync(join(home, ".ssh"));
        mkdirSync(join(home, "pirate nest"));
        const configPath = join(home, "config.json");
        for (const folders of [undefined, ["~/pirate nest"], []]) {
            writeFileSync(configPath, JSON.stringify({ schema_version: 1, model: "crow", search: folders === undefined ? undefined : { skip_folders: folders } }));
            const config = loadVeraConfig({ path: configPath });
            const effective = searchSkipFoldersOf(config, home);
            expect(effective).toEqual(effectiveSearchSkipFolders(folders, process.platform, home));
            const result = await waitForSearchSkips(home, searchFoldersFromOptions(searchToolOptionsOf(config)), new AbortController().signal);
            expect(result.kind).toBe("resolved");
            if (result.kind === "resolved") {
                expect(result.skips.paths).toEqual(effective.filter((path) => path === join(home, ".ssh") || path === join(home, "pirate nest")));
            }
        }
    } finally {
        if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
        if (previousProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousProfile;
        rmSync(home, { recursive: true, force: true });
    }
});

test("search config replaces defaults and survives unrelated writes", () => {
    const home = mkdtempSync(join(tmpdir(), "crow-config-"));
    try {
        const path = join(home, "config.json");
        writeFileSync(path, JSON.stringify({ schema_version: 1, model: "crow", search: { skip_folders: ["~/crow nest"] } }));
        expect(searchSkipFoldersOf(loadVeraConfig({ path }), home)).toEqual([join(home, "crow nest")]);
        updateVeraConfigDefaults({ approval_mode: "ask" }, { path });
        expect(JSON.parse(readFileSync(path, "utf8")).search).toEqual({ skip_folders: ["~/crow nest"] });
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("invalid search settings fall back without discarding the written block", () => {
    const home = mkdtempSync(join(tmpdir(), "crow-config-"));
    try {
        const path = join(home, "config.json");
        const search = { skip_folders: ["relative/crow"], crow: "nest" };
        writeFileSync(path, JSON.stringify({ schema_version: 1, model: "crow", search }));
        const config = loadVeraConfig({ path });
        expect(searchSkipFoldersOf(config, home)).toEqual(defaultSearchSkipFolders(process.platform, home));
        expect(searchSkipFoldersInvalid(config)).toBe(true);
        updateVeraConfigDefaults({ approval_mode: "ask" }, { path });
        expect(JSON.parse(readFileSync(path, "utf8")).search).toEqual(search);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("empty search list replaces defaults", () => {
    const home = mkdtempSync(join(tmpdir(), "crow-config-"));
    try {
        const path = join(home, "config.json");
        writeFileSync(path, JSON.stringify({ schema_version: 1, model: "crow", search: { skip_folders: [] } }));
        expect(searchSkipFoldersOf(loadVeraConfig({ path }), home)).toEqual([]);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("search defaults cover each platform", () => {
    const home = join(tmpdir(), "crow-home");
    const common = [join(home, ".ssh"), join(home, ".gnupg")];
    expect(defaultSearchSkipFolders("darwin", home)).toEqual([
        ...common, join(home, "Library"), join(home, "Pictures", "Photos Library.photoslibrary"), join(home, "Music", "Music"),
    ]);
    expect(defaultSearchSkipFolders("linux", home)).toEqual([
        ...common, join(home, ".local", "share", "keyrings"), join(home, ".mozilla"),
        join(home, ".config", "google-chrome"), join(home, ".config", "chromium"),
    ]);
    expect(defaultSearchSkipFolders("win32", home)).toEqual([
        ...common, join(home, "AppData"), join(home, "iCloudDrive"),
    ]);
    expect(defaultSearchSkipFolders("freebsd", home)).toEqual(common);
});

test("absent search setting is distinct from invalid values", () => {
    const home = mkdtempSync(join(tmpdir(), "crow-config-"));
    const path = join(home, "config.json");
    try {
        for (const search of [undefined, {}]) {
            writeFileSync(path, JSON.stringify({ schema_version: 1, model: "crow", search }));
            expect(searchSkipFoldersInvalid(loadVeraConfig({ path }))).toBe(false);
            updateVeraConfigDefaults({ approval_mode: "ask" }, { path });
            expect(JSON.parse(readFileSync(path, "utf8")).search).toEqual(search);
        }
        for (const search of [null, "crow", { skip_folders: null }, { skip_folders: ["relative/crow"] }, { skip_folders: [42] }]) {
            writeFileSync(path, JSON.stringify({ schema_version: 1, model: "crow", search }));
            const config = loadVeraConfig({ path });
            expect(searchSkipFoldersInvalid(config)).toBe(true);
            expect(searchSkipFoldersOf(config, home)).toEqual(defaultSearchSkipFolders(process.platform, home));
            updateVeraConfigDefaults({ approval_mode: "ask" }, { path });
            expect(JSON.parse(readFileSync(path, "utf8")).search).toEqual(search);
        }
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
