import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { cloneFactory } from "../../dev/load/factory.ts";
import { liftCloneHome } from "../../scripts/dev-tui.ts";
import { cloneVeraHome } from "../../src/host/home-clone.ts";
import { veraArcDatabasePathIn } from "../../src/profile-paths.ts";

const copyTree = (source: string, destination: string) => cp(source, destination, { recursive: true, verbatimSymlinks: true, errorOnExist: true });

function seed(home: string): void {
    const database = veraArcDatabasePathIn(home);
    mkdirSync(dirname(database), { recursive: true });
    for (const suffix of ["", "-wal", "-shm", "-journal", ".other"]) {
        writeFileSync(`${database}${suffix}`, "database");
    }
}

function expectScrubbed(home: string): void {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        expect(existsSync(`${veraArcDatabasePathIn(home)}${suffix}`)).toBe(false);
    }
    expect(readFileSync(`${veraArcDatabasePathIn(home)}.other`, "utf8")).toBe("database");
}

test("clone scrubs the Arc database and preserves the source", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-clone-safety-"));
    try {
        const source = join(root, "source");
        const target = join(root, "target");
        seed(source);
        await cloneVeraHome({ sourceHome: source, destinationHome: target, copyTree });
        expectScrubbed(target);
        expect(readFileSync(veraArcDatabasePathIn(source), "utf8")).toBe("database");
        writeFileSync(veraArcDatabasePathIn(target), "database");
        await expect(cloneVeraHome({ sourceHome: source, destinationHome: target, copyTree })).rejects.toThrow("already exists");
        expect(readFileSync(veraArcDatabasePathIn(target), "utf8")).toBe("database");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("legacy lift retains only scrubbed backups", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-clone-legacy-"));
    try {
        const source = join(root, "source");
        const target = join(root, "target");
        seed(join(source, "profiles", "default"));
        seed(join(source, "profiles", "other"));
        await cloneVeraHome({ sourceHome: source, destinationHome: target, copyTree });
        expectScrubbed(join(target, "profiles", "default"));
        seed(join(target, "profiles", "default"));
        seed(join(target, "profiles", "other"));
        expect(liftCloneHome(target)).toBe(true);
        expectScrubbed(target);
        const backup = join(root, readdirSync(root).filter((name) => name.startsWith("target.bak-"))[0]!);
        expectScrubbed(join(backup, "profiles", "default"));
        expectScrubbed(join(backup, "profiles", "other"));
        expect(readFileSync(veraArcDatabasePathIn(join(source, "profiles", "default")), "utf8")).toBe("database");
        writeFileSync(veraArcDatabasePathIn(target), "database");
        expect(liftCloneHome(target)).toBe(false);
        expect(readFileSync(veraArcDatabasePathIn(target), "utf8")).toBe("database");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("factory home clone scrubs the Arc database", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-factory-clone-"));
    try {
        const factory = join(root, "factory");
        const run = join(root, "run");
        seed(join(factory, "home"));
        mkdirSync(join(factory, "workspace"), { recursive: true });
        mkdirSync(run);
        await cloneFactory(factory, run, copyTree);
        expectScrubbed(join(run, "home"));
        expect(readFileSync(veraArcDatabasePathIn(join(factory, "home")), "utf8")).toBe("database");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
